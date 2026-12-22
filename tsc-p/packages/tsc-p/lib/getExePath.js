import pathUtils from "node:path";
import { fileURLToPath } from "node:url";
import { createHost, findPackageJson, verifyOwnership } from "./findPackage.js";

/**
 * Thrown by getExePath when the current platform/arch pair has no native
 * target at all — distinct from every other getExePath failure (a missing
 * or corrupt install), which are real installation problems that should
 * never silently trigger the WASI fallback. main.js catches this specific
 * class to decide whether to try the WASI fallback.
 */
export class UnsupportedPlatformError extends Error {}

/** The launcher's own package.json. */
export const launcherPackageJsonPath = pathUtils.join(pathUtils.dirname(fileURLToPath(import.meta.url)), "..", "package.json");

/**
 * Resolves the absolute path of the native tsc-p executable for the current
 * platform. Resolution order:
 *
 * 1. The TSC_P_EXE environment variable, if set (a development and testing
 *    escape hatch; it must point at an existing file).
 * 2. The matching platform package, found in the node_modules directories
 *    above the launcher (or through Yarn Plug'n'Play) and checked for
 *    ownership before use; see findPackage.js.
 *
 * No network access is performed.
 *
 * @param {object} [overrides] test seams; production callers pass nothing
 * @param {string} [overrides.platform]
 * @param {string} [overrides.arch]
 * @param {Record<string, string | undefined>} [overrides.env]
 * @param {string} [overrides.packageJsonPath] the launcher's package.json
 * @param {typeof import("node:fs")} [overrides.fs]
 * @param {typeof import("node:path")} [overrides.path]
 * @param {boolean} [overrides.pnp]
 * @param {(specifier: string) => string} [overrides.resolve] Plug'n'Play resolution, returning a path
 * @param {number} [overrides.euid]
 * @returns {Promise<string>}
 */
export default async function getExePath(overrides = {}) {
    const host = createHost(overrides);
    const { fs, path, platform } = host;
    const arch = overrides.arch ?? process.arch;
    const env = overrides.env ?? process.env;
    const packageJsonPath = overrides.packageJsonPath ?? launcherPackageJsonPath;

    if (env.TSC_P_EXE) {
        if (fs.existsSync(env.TSC_P_EXE)) {
            return env.TSC_P_EXE;
        }
        throw new Error(`TSC_P_EXE is set but does not exist: ${env.TSC_P_EXE}`);
    }

    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    const optionalDependencyNames = Object.keys(pkg.optionalDependencies ?? {});

    const packageName = `@conmoong/tsc-p-${platform}-${arch}`;
    if (!optionalDependencyNames.includes(packageName)) {
        throw new UnsupportedPlatformError(
            `tsc-p does not support ${platform}-${arch}. Supported platforms: ${optionalDependencyNames.map(name => name.substring("@conmoong/tsc-p-".length)).join(", ")}. `
            + (platform === "win32"
                ? `Build tsc-p from source for this platform.`
                : `Install @conmoong/tsc-p-wasi for a WASI-based fallback that runs anywhere Node's node:wasi does, or build from source.`),
        );
    }

    const platformPackageJsonPath = findPackageJson(packageName, packageJsonPath, host);
    if (!platformPackageJsonPath) {
        throw new Error(
            `tsc-p could not resolve its platform package ${packageName}. `
            + `This usually means optional dependencies were not installed. `
            + `tsc-p relies on optionalDependencies to deliver the native binary for your platform, `
            + `so installing with --omit=optional (npm), --no-optional, or an equivalent package-manager `
            + `setting is unsupported. Reinstall with optional dependencies enabled.`,
        );
    }

    // The executable ships at the platform package's root, see that package.json's own "bin" entry (tsc-p-<platform>-<arch>),
    // which points at the same file for direct standalone use.
    let exe = path.join(path.dirname(platformPackageJsonPath), platform === "win32" ? `tsc-p-${platform}-${arch}.exe` : `tsc-p-${platform}-${arch}`);
    if (platform === "win32" && exe.length >= 248) {
        exe = "\\\\?\\" + exe;
    }

    if (!fs.existsSync(exe)) {
        throw new Error(`tsc-p resolved ${packageName} but the executable is missing: ${exe}. The package installation appears to be corrupt; try reinstalling.`);
    }
    return verifyOwnership(exe, packageJsonPath, packageName, host);
}
