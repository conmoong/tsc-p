import { expect } from "chai";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import getWasiFallback from "../packages/tsc-p/lib/getWasiFallback.js";
import { fakePackage, fsWithOwners, installLauncher, rejection } from "./launcherLayout.mjs";

describe("getWasiFallback", () => {
    let tempDirs = [];

    /** A fresh temporary directory, by its real path (macOS's tmpdir is a symlink). */
    function tempDir() {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tscp-wasi-test-")));
        tempDirs.push(dir);
        return dir;
    }

    afterEach(() => {
        for (const dir of tempDirs) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        tempDirs = [];
        delete globalThis.tscpFakeRunnerLoaded;
    });

    /**
     * Lays out a launcher with a fake @conmoong/tsc-p-wasi installed beside
     * it. The fake runner records that it was loaded, and its run() echoes
     * its arguments back.
     */
    function installWasiPackage({ createWasm = true } = {}) {
        const root = tempDir();
        const packageDir = path.join(root, "proj", "node_modules", "@conmoong", "tsc-p-wasi");
        fs.mkdirSync(path.join(packageDir, "lib"), { recursive: true });
        fs.writeFileSync(path.join(packageDir, "package.json"), JSON.stringify({ name: "@conmoong/tsc-p-wasi" }));
        if (createWasm) {
            // The compiled binary ships at the WASI package's own root, not
            // lib/ — see package.mjs's WASI-branch assembly and main.mjs.
            fs.writeFileSync(path.join(packageDir, "tsc-p-wasi.wasm"), "fake wasm bytes");
        }
        fs.writeFileSync(
            path.join(packageDir, "lib", "run.mjs"),
            "globalThis.tscpFakeRunnerLoaded = true;\nexport async function run(wasmPath, args) { return { wasmPath, args }; }\n",
        );
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage());
        return { root, packageDir, packageJsonPath };
    }

    it("resolves a callable, wasmPath-bound run() when the package is installed", async () => {
        const { packageDir, packageJsonPath } = installWasiPackage();
        const wasiRun = await getWasiFallback({ packageJsonPath });
        expect(wasiRun).to.be.a("function");
        // The fake run.mjs echoes back its arguments, proving wasmPath is
        // already bound and only args needs passing.
        expect(await wasiRun(["--version"])).to.deep.equal({ wasmPath: path.join(packageDir, "tsc-p-wasi.wasm"), args: ["--version"] });
    });

    it("returns null when the package is not installed", async () => {
        const root = tempDir();
        const packageJsonPath = installLauncher(root, "proj/node_modules/@conmoong/tsc-p", fakePackage());
        expect(await getWasiFallback({ packageJsonPath })).to.equal(null);
    });

    it("returns null when the package is installed but the wasm binary is missing", async () => {
        const { packageJsonPath } = installWasiPackage({ createWasm: false });
        expect(await getWasiFallback({ packageJsonPath })).to.equal(null);
        expect(globalThis.tscpFakeRunnerLoaded).to.equal(undefined);
    });

    it("refuses another user's package before loading any of its code", async function () {
        if (process.platform === "win32") this.skip();
        const { packageDir, packageJsonPath } = installWasiPackage();
        const euid = process.geteuid?.() ?? 1000;
        const planted = fsWithOwners(p => (p.startsWith(packageDir) ? euid + 1 : undefined));
        const error = await rejection(() => getWasiFallback({ packageJsonPath, fs: planted, euid }));
        expect(error.message).to.match(/Refusing to load @conmoong\/tsc-p-wasi owned by a different user/);
        expect(globalThis.tscpFakeRunnerLoaded).to.equal(undefined);
    });
});
