import { expect } from "chai";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import getExePath, { UnsupportedPlatformError } from "../packages/tsc-p/lib/getExePath.js";
import { fakePackage, fsWithOwners, installLauncher, installPlatformPackage, rejection } from "./launcherLayout.mjs";

describe("getExePath", () => {
    let tempDirs = [];

    /** A fresh temporary directory, by its real path (macOS's tmpdir is a symlink). */
    function tempDir() {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tscp-test-")));
        tempDirs.push(dir);
        return dir;
    }

    afterEach(() => {
        for (const dir of tempDirs) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        tempDirs = [];
    });

    it("finds the platform package installed beside the launcher", async () => {
        const root = tempDir();
        const { packageName, exePath } = installPlatformPackage(root, "proj/node_modules", "linux", "x64");
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage(packageName));
        const result = await getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath });
        expect(result).to.equal(exePath);
    });

    it("finds a platform package nested in the launcher's own node_modules first", async () => {
        const root = tempDir();
        const { packageName } = installPlatformPackage(root, "proj/node_modules", "linux", "x64");
        const { exePath: nestedExe } = installPlatformPackage(root, "proj/node_modules/@conmoong/tsc-p/node_modules", "linux", "x64");
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage(packageName));
        const result = await getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath });
        expect(result).to.equal(nestedExe);
    });

    it("finds the platform package through a pnpm-style symlinked layout and returns its real path", async function () {
        if (process.platform === "win32") this.skip();
        const root = tempDir();
        const store = path.join(root, "proj/node_modules/.pnpm");
        const { packageName, packageDir, exePath } = installPlatformPackage(store, "@conmoong+tsc-p-linux-x64@0.0.0/node_modules", "linux", "x64");
        const realLauncherJson = installLauncher(store, "@conmoong+tsc-p@0.0.0/node_modules/@conmoong/tsc-p", fakePackage(packageName));
        // pnpm links each dependency beside its dependant in the store, and
        // the project's direct dependency into the project's node_modules.
        fs.mkdirSync(path.join(store, "@conmoong+tsc-p@0.0.0/node_modules/@conmoong"), { recursive: true });
        fs.symlinkSync(packageDir, path.join(store, `@conmoong+tsc-p@0.0.0/node_modules/${packageName}`), "dir");
        fs.mkdirSync(path.join(root, "proj/node_modules/@conmoong"), { recursive: true });
        const linkedLauncherDir = path.join(root, "proj/node_modules/@conmoong/tsc-p");
        fs.symlinkSync(path.dirname(realLauncherJson), linkedLauncherDir, "dir");

        const result = await getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath: path.join(linkedLauncherDir, "package.json") });
        expect(result).to.equal(exePath);
    });

    it("uses the .exe name on Windows", async () => {
        const root = tempDir();
        const { packageName, exePath } = installPlatformPackage(root, "proj/node_modules", "win32", "arm64");
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage(packageName));
        const result = await getExePath({ platform: "win32", arch: "arm64", env: {}, packageJsonPath });
        expect(result).to.equal(exePath);
        expect(result.endsWith("tsc-p-win32-arm64.exe")).to.equal(true);
    });

    it("throws a distinguishable UnsupportedPlatformError, mentioning the WASI fallback", async () => {
        const root = tempDir();
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage("@conmoong/tsc-p-linux-x64"));
        const error = await rejection(() => getExePath({ platform: "freebsd", arch: "x64", env: {}, packageJsonPath }));
        expect(error).to.be.instanceOf(UnsupportedPlatformError);
        expect(error.message).to.match(/does not support freebsd-x64.*Supported platforms: linux-x64.*Install @conmoong\/tsc-p-wasi/s);
    });

    it("does not suggest the WASI fallback on Windows, where it cannot run", async () => {
        const root = tempDir();
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage("@conmoong/tsc-p-win32-x64"));
        const error = await rejection(() => getExePath({ platform: "win32", arch: "ia32", env: {}, packageJsonPath }));
        expect(error).to.be.instanceOf(UnsupportedPlatformError);
        expect(error.message).to.contain("does not support win32-ia32");
        expect(error.message).not.to.contain("tsc-p-wasi");
    });

    it("throws a useful error when the platform package is not installed", async () => {
        const root = tempDir();
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage("@conmoong/tsc-p-linux-arm64"));
        const error = await rejection(() => getExePath({ platform: "linux", arch: "arm64", env: {}, packageJsonPath }));
        expect(error.message).to.match(/could not resolve its platform package @conmoong\/tsc-p-linux-arm64.*--omit=optional.*unsupported/s);
    });

    it("never looks inside a directory named node_modules/node_modules", async () => {
        const root = tempDir();
        const { packageName } = installPlatformPackage(root, "proj/node_modules/node_modules", "linux", "x64");
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage(packageName));
        const error = await rejection(() => getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath }));
        expect(error.message).to.match(/could not resolve its platform package/);
    });

    it("throws a useful error when the executable is missing from the package", async () => {
        const root = tempDir();
        const { packageName } = installPlatformPackage(root, "proj/node_modules", "darwin", "arm64", { createExe: false });
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage(packageName));
        const error = await rejection(() => getExePath({ platform: "darwin", arch: "arm64", env: {}, packageJsonPath }));
        expect(error.message).to.match(/executable is missing/);
    });

    it("uses Yarn Plug'n'Play resolution when it is active", async () => {
        const root = tempDir();
        const { packageName, packageDir, exePath } = installPlatformPackage(root, "unplugged", "linux", "x64");
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage(packageName));
        const requested = [];
        const resolve = specifier => {
            requested.push(specifier);
            return path.join(packageDir, "package.json");
        };
        const result = await getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath, pnp: true, resolve });
        expect(result).to.equal(exePath);
        expect(requested).to.deep.equal([`${packageName}/package.json`]);
    });

    it("honours TSC_P_EXE when it exists, without reading the launcher package", async () => {
        const dir = tempDir();
        const fakeExe = path.join(dir, "fake-exe");
        fs.writeFileSync(fakeExe, "fake");
        const result = await getExePath({ platform: "linux", arch: "x64", env: { TSC_P_EXE: fakeExe }, packageJsonPath: path.join(dir, "missing.json") });
        expect(result).to.equal(fakeExe);
    });

    it("rejects TSC_P_EXE pointing at a missing file", async () => {
        const error = await rejection(() => getExePath({ platform: "linux", arch: "x64", env: { TSC_P_EXE: "/does/not/exist" } }));
        expect(error.message).to.match(/TSC_P_EXE is set but does not exist/);
    });

    describe("on Windows", () => {
        /**
         * Runs getExePath with Windows path semantics against a layout under
         * `root`, which stands in for drive C:. The same mapping as the
         * upstream launcher's own test.
         */
        function getExePathOnDriveC(root, launcherRelDir) {
            const toHost = p => path.join(root, ...path.win32.relative("C:\\", p.replace(/^\\\\\?\\/, "")).split("\\"));
            const fsOnDriveC = {
                ...fs,
                existsSync: p => fs.existsSync(toHost(p)),
                readFileSync: (p, ...rest) => fs.readFileSync(toHost(p), ...rest),
                realpathSync: p => p,
            };
            return getExePath({
                platform: "win32",
                arch: "x64",
                env: {},
                fs: fsOnDriveC,
                path: path.win32,
                packageJsonPath: path.win32.join("C:\\", ...launcherRelDir.split("/"), "package.json"),
            });
        }

        it("ignores a platform package in a drive-root node_modules unless the launcher is installed there too", async () => {
            const root = tempDir();
            const { packageName } = installPlatformPackage(root, "node_modules", "win32", "x64");
            installLauncher(root, "Users/victim/proj/node_modules/@conmoong/tsc-p", fakePackage(packageName));
            installLauncher(root, "node_modules/@conmoong/tsc-p", fakePackage(packageName));

            const planted = await rejection(() => getExePathOnDriveC(root, "Users/victim/proj/node_modules/@conmoong/tsc-p"));
            expect(planted.message).to.match(/could not resolve its platform package/);

            expect(await getExePathOnDriveC(root, "node_modules/@conmoong/tsc-p"))
                .to.equal(path.win32.join("C:\\", "node_modules", "@conmoong", "tsc-p-win32-x64", "tsc-p-win32-x64.exe"));
        });
    });

    describe("ownership on POSIX", function () {
        before(function () {
            if (process.platform === "win32") this.skip();
        });

        const euid = process.geteuid?.() ?? 1000;
        const otherUid = euid + 1;

        /** A shared node_modules (think /tmp/node_modules) above the victim's project. */
        function sharedLayout() {
            const root = tempDir();
            const { packageName, packageDir, exePath } = installPlatformPackage(root, "shared/node_modules", "linux", "x64");
            const packageJsonPath = installLauncher(root, "shared/proj/node_modules/@conmoong/tsc-p", fakePackage(packageName));
            return { root, packageDir, exePath, packageJsonPath };
        }

        it("accepts a platform package owned by the current user or by root", async () => {
            const { packageDir, exePath, packageJsonPath } = sharedLayout();
            const rootOwned = fsWithOwners(p => (p.startsWith(packageDir) ? 0 : undefined));
            expect(await getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath, fs: rootOwned, euid })).to.equal(exePath);
            expect(await getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath, euid })).to.equal(exePath);
        });

        it("refuses a platform package planted by another user", async () => {
            const { root, packageJsonPath } = sharedLayout();
            const sharedNodeModules = path.join(root, "shared/node_modules");
            const planted = fsWithOwners(p => (p === sharedNodeModules || p.startsWith(sharedNodeModules + path.sep) ? otherUid : undefined));
            const error = await rejection(() => getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath, fs: planted, euid }));
            expect(error.message).to.match(/Refusing to load @conmoong\/tsc-p-linux-x64 owned by a different user/);
        });

        it("refuses another user's symlink to a root-owned binary", async () => {
            const { root, packageDir, exePath, packageJsonPath } = sharedLayout();
            const rootBinary = path.join(root, "root-bin");
            fs.writeFileSync(rootBinary, "");
            fs.rmSync(exePath);
            fs.symlinkSync(rootBinary, exePath);
            const planted = fsWithOwners(p => (p === rootBinary ? 0 : p.startsWith(packageDir) ? otherUid : undefined));
            const error = await rejection(() => getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath, fs: planted, euid }));
            expect(error.message).to.match(/owned by a different user/);
        });

        it("refuses a package directory symlinked to another user's files", async () => {
            const { root, packageDir, packageJsonPath } = sharedLayout();
            const { packageDir: attackerDir } = installPlatformPackage(root, "attacker-home", "linux", "x64");
            fs.rmSync(packageDir, { recursive: true, force: true });
            fs.symlinkSync(attackerDir, packageDir, "dir");
            const planted = fsWithOwners(p => (p.startsWith(attackerDir) ? otherUid : undefined));
            const error = await rejection(() => getExePath({ platform: "linux", arch: "x64", env: {}, packageJsonPath, fs: planted, euid }));
            expect(error.message).to.match(/owned by a different user/);
        });
    });
});

describe("launcher package.json", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const launcherPkg = JSON.parse(fs.readFileSync(path.join(here, "..", "packages", "tsc-p", "package.json"), "utf8"));

    // optionalDependencies is deliberately absent from the committed
    // template: package.mjs reconstructs it from manifest.json's target
    // matrix at build time (see package.mjs), so there is nothing to assert
    // here against the source template itself.

    it("declares the correct package name and required package fields", () => {
        expect(launcherPkg.name).to.equal("@conmoong/tsc-p");
        expect(launcherPkg.bin).to.deep.equal({ "tsc-p": "./bin/tsc-p" });
        expect(launcherPkg.preferUnplugged).to.equal(true);
        expect(launcherPkg.exports).to.have.property("./package.json");
        expect(launcherPkg.type).to.equal("module");
    });
});
