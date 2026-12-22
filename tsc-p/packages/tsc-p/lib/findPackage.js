import fs from "node:fs";
import pathUtils from "node:path";
import { fileURLToPath } from "node:url";

// Locates tsc-p's companion packages (the per-platform binary packages and the
// optional WASI fallback) without trusting install locations that another
// user can write to. The rules follow the upstream `typescript` launcher's
// own resolver (microsoft/TypeScript's packages/typescript/lib/getExePath.js),
// so a tsc-p install is no easier to subvert than the upstream `tsc` it
// replaces:
//
// - The lookup walks the node_modules directories above the launcher instead
//   of using Node's module resolution. Yarn Plug'n'Play is the exception,
//   because it has no node_modules to walk.
// - On Windows, a node_modules directly under a drive or share root (such as
//   C:\node_modules) is never consulted unless the launcher is itself
//   installed inside it. Any authenticated user can create that directory by
//   default, which would let them plant a package every project on the
//   machine resolves.
// - On POSIX, the file to be executed or imported must be owned by root, by
//   the owner of the launcher's package.json, or by the current user. See
//   verifyOwnership below.

/**
 * @typedef {object} Host
 * @property {typeof import("node:fs")} fs synchronous fs API
 * @property {typeof import("node:path")} path
 * @property {NodeJS.Platform} platform
 * @property {boolean} pnp whether Yarn Plug'n'Play is active
 * @property {(specifier: string) => string} resolve Plug'n'Play resolution, returning a path
 * @property {number | undefined} euid
 */

/**
 * Finds `<name>/package.json` the way Node's module resolution would from the
 * directory containing `fromPackageJsonPath`, by checking the `node_modules`
 * of that directory and of each of its ancestors. It differs from Node's
 * resolution in the Windows root rule above. Both the real path and the
 * path as given are searched, so a package linked into place (pnpm, npm
 * workspaces) is found from either.
 *
 * @param {string} name package name
 * @param {string} fromPackageJsonPath the launcher's own package.json
 * @param {Host} host
 * @returns {string | undefined} the package.json path, or undefined if not installed
 */
export function findPackageJson(name, fromPackageJsonPath, host) {
    const { fs, path, platform } = host;
    if (host.pnp) {
        try {
            return host.resolve(`${name}/package.json`);
        }
        catch {
            return undefined;
        }
    }

    const isWin32 = platform === "win32";
    const normalizeWinPath = p => p.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");

    const fromDir = path.dirname(fromPackageJsonPath);
    let realFromDir = fromDir;
    try {
        realFromDir = fs.realpathSync(fromDir);
    }
    catch {
        // Keep the path as given.
    }
    const searchDirs = realFromDir !== fromDir ? [realFromDir, fromDir] : [fromDir];

    for (const startDir of searchDirs) {
        const normalizedStartDir = isWin32 ? normalizeWinPath(startDir) : startDir;
        for (let dir = startDir, prev; dir !== prev; prev = dir, dir = path.dirname(dir)) {
            // Like Node, never look for node_modules/node_modules.
            if (path.basename(dir).toLowerCase() === "node_modules") continue;
            let isRoot = false;
            if (isWin32) {
                const normalizedDir = normalizeWinPath(dir);
                if (path.dirname(normalizedDir) === normalizedDir) {
                    isRoot = true;
                    const rel = path.relative(path.join(normalizedDir, "node_modules"), normalizedStartDir);
                    if (rel.startsWith("..") || path.isAbsolute(rel)) break;
                }
            }
            const candidate = path.join(dir, "node_modules", name, "package.json");
            if (fs.existsSync(candidate)) return candidate;
            if (isRoot) break;
        }
    }
    return undefined;
}

/**
 * Before a file found by findPackageJson is executed or imported, checks on
 * POSIX that it belongs to a user this process already trusts: root, the
 * owner of the launcher's package.json, or the current effective user. Every
 * path component strictly below the common ancestor with the launcher's
 * directory is checked, on both the real path and the path as found, so a
 * planted directory or a symlink pointing at a trusted file is refused too.
 * Unprivileged users cannot give files away to another user, so ownership
 * alone identifies a planted file, including in world-writable directories
 * such as /tmp, without inspecting permission bits.
 *
 * Windows has no equivalent check; findPackageJson's root rule covers its
 * shared-location risk instead.
 *
 * @param {string} targetPath file inside the package
 * @param {string} anchorPackageJsonPath the launcher's own package.json
 * @param {string} packageName for the error message
 * @param {Host} host
 * @returns {string} the path to use: the real path on POSIX, `targetPath` on Windows
 */
export function verifyOwnership(targetPath, anchorPackageJsonPath, packageName, host) {
    const { fs, path } = host;
    if (host.platform === "win32") return targetPath;

    const anchorUid = fs.statSync(anchorPackageJsonPath).uid;
    const isTrustedUid = uid => uid === 0 || uid === anchorUid || uid === host.euid;
    const realAnchorDir = fs.realpathSync(path.dirname(anchorPackageJsonPath));

    const checkBelowCommonAncestor = candidate => {
        let common = realAnchorDir;
        while (true) {
            const rel = path.relative(common, candidate);
            if (!rel.startsWith("..") && !path.isAbsolute(rel)) break;
            const parent = path.dirname(common);
            if (parent === common) break;
            common = parent;
        }
        for (let current = candidate; current !== common; current = path.dirname(current)) {
            if (!isTrustedUid(fs.lstatSync(current).uid)) {
                throw new Error(`Refusing to load ${packageName} owned by a different user: ${current}`);
            }
            if (path.dirname(current) === current) break;
        }
    };

    const realTarget = fs.realpathSync(targetPath);
    checkBelowCommonAncestor(realTarget);
    if (targetPath !== realTarget) {
        checkBelowCommonAncestor(targetPath);
    }
    return realTarget;
}

/**
 * The production host, with test overrides applied on top.
 *
 * @param {Partial<Host>} [overrides]
 * @returns {Host}
 */
export function createHost(overrides = {}) {
    return {
        fs: overrides.fs ?? fs,
        path: overrides.path ?? pathUtils,
        platform: overrides.platform ?? process.platform,
        pnp: overrides.pnp ?? Boolean(process.versions.pnp),
        resolve: overrides.resolve ?? (specifier => fileURLToPath(import.meta.resolve(specifier))),
        euid: overrides.euid ?? process.geteuid?.(),
    };
}
