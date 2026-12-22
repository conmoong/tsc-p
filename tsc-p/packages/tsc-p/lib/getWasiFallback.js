import { pathToFileURL } from "node:url";
import { createHost, findPackageJson, verifyOwnership } from "./findPackage.js";
import { launcherPackageJsonPath } from "./getExePath.js";

const WASI_PACKAGE_NAME = "@conmoong/tsc-p-wasi";

/**
 * Resolves the WASI fallback package, if installed. Unlike getExePath,
 * "not found" is not an error here — it is the expected outcome on a
 * supported platform (where the fallback is never installed) and is
 * signalled by returning null so main.js can fall through to its own
 * unsupported-platform error message.
 *
 * The package is found and ownership-checked exactly as getExePath treats a
 * platform package (see findPackage.js), before any of its code is imported.
 *
 * @param {object} [overrides] test seams; production callers pass nothing
 * @param {string} [overrides.packageJsonPath] the launcher's package.json
 * @param {typeof import("node:fs")} [overrides.fs]
 * @param {typeof import("node:path")} [overrides.path]
 * @param {string} [overrides.platform]
 * @param {boolean} [overrides.pnp]
 * @param {(specifier: string) => string} [overrides.resolve] Plug'n'Play resolution, returning a path
 * @param {number} [overrides.euid]
 * @returns {Promise<((args: string[]) => Promise<number>) | null>}
 */
export default async function getWasiFallback(overrides = {}) {
    const host = createHost(overrides);
    const { fs, path } = host;
    const packageJsonPath = overrides.packageJsonPath ?? launcherPackageJsonPath;

    const wasiPackageJsonPath = findPackageJson(WASI_PACKAGE_NAME, packageJsonPath, host);
    if (!wasiPackageJsonPath) {
        return null;
    }

    // Both ship at fixed places in the package: the binary at its root, and
    // the runner as its "." export.
    const packageDir = path.dirname(wasiPackageJsonPath);
    const wasmPath = path.join(packageDir, "tsc-p-wasi.wasm");
    const runnerPath = path.join(packageDir, "lib", "run.mjs");
    if (!fs.existsSync(wasmPath) || !fs.existsSync(runnerPath)) {
        return null;
    }

    const trustedWasmPath = verifyOwnership(wasmPath, packageJsonPath, WASI_PACKAGE_NAME, host);
    const trustedRunnerPath = verifyOwnership(runnerPath, packageJsonPath, WASI_PACKAGE_NAME, host);
    const { run } = await import(pathToFileURL(trustedRunnerPath).href);
    return run.bind(null, trustedWasmPath);
}
