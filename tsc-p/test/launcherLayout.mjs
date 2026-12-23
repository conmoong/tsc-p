// Builders for temporary launcher installs, shared by the launcher's
// resolution tests.

import { expect } from "chai";
import fs from "node:fs";
import path from "node:path";

/**
 * Awaits an async function, asserting it rejects, and returns the error —
 * chai's `.to.throw()` only works for synchronous throws, and getExePath
 * is async.
 */
export async function rejection(fn) {
    try {
        await fn();
    }
    catch (error) {
        return error;
    }
    expect.fail("expected the promise to reject");
}

/**
 * A fake launcher package.json, standing in for the real (hardcoded,
 * optionalDependencies-less) template — package.mjs reconstructs
 * optionalDependencies at build time, so getExePath's tests write their own
 * into a temporary install instead of depending on the template.
 */
export function fakePackage(...supportedPackageNames) {
    const optionalDependencies = {};
    for (const name of supportedPackageNames) {
        optionalDependencies[name] = "0.0.0";
    }
    return { name: "@conmoong/tsc-p", optionalDependencies };
}

/** Writes the launcher's package.json at `<root>/<relDir>` and returns its path. */
export function installLauncher(root, relDir, pkg) {
    const dir = path.join(root, relDir);
    fs.mkdirSync(dir, { recursive: true });
    const packageJsonPath = path.join(dir, "package.json");
    fs.writeFileSync(packageJsonPath, JSON.stringify(pkg));
    return packageJsonPath;
}

/**
 * Lays out a platform package at `<root>/<relNodeModules>/@conmoong/tsc-p-<platform>-<arch>`,
 * with its executable at the package root (see package.mjs's
 * platform-package assembly).
 */
export function installPlatformPackage(root, relNodeModules, platform, arch, { createExe = true } = {}) {
    const packageName = `@conmoong/tsc-p-${platform}-${arch}`;
    const packageDir = path.join(root, relNodeModules, ...packageName.split("/"));
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(path.join(packageDir, "package.json"), JSON.stringify({ name: packageName }));
    const exePath = path.join(packageDir, platform === "win32" ? `tsc-p-${platform}-${arch}.exe` : `tsc-p-${platform}-${arch}`);
    if (createExe) {
        fs.writeFileSync(exePath, "fake binary");
    }
    return { packageName, packageDir, exePath };
}

/**
 * An fs whose stat/lstat report `uidFor(path)` as the owner, for simulating
 * files planted by another user without needing root to chown them.
 */
export function fsWithOwners(uidFor) {
    const withUid = fn => (p, options) => {
        const stat = fn(p, options);
        const uid = uidFor(String(p));
        return uid === undefined ? stat : Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid });
    };
    return { ...fs, statSync: withUid(fs.statSync), lstatSync: withUid(fs.lstatSync) };
}
