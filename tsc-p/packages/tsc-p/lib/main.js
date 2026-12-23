import childProcess from "node:child_process";
import getExePath, { UnsupportedPlatformError } from "./getExePath.js";
import getWasiFallback from "./getWasiFallback.js";

const args = process.argv.slice(2);

function fail(error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
}

let exe;
try {
    exe = await getExePath();
}
catch (error) {
    if (!(error instanceof UnsupportedPlatformError)) {
        fail(error);
    }
    let wasiRun;
    try {
        wasiRun = await getWasiFallback();
    }
    catch (wasiError) {
        fail(wasiError);
    }
    if (!wasiRun) {
        fail(error);
    }
    // See the @conmoong/tsc-p-wasi package's own lib/run.mjs.
    let status;
    try {
        status = await wasiRun(args);
    }
    catch (wasiError) {
        fail(wasiError);
    }
    process.exit(status);
}

if (process.platform !== "win32" && typeof process.execve === "function") {
    // Replaces this process entirely, so the child's exit status and signal
    // behaviour are preserved exactly. Available since Node 22.15. The
    // environment is passed explicitly because Node releases before the fix
    // in nodejs/node#60029 (22.16 to 22.21 and 24.2 among them) start the
    // program with an empty one.
    try {
        process.execve(exe, [exe, ...args], process.env);
    }
    catch {
        // Not available or not permitted; fall through to execFileSync.
    }
}

try {
    childProcess.execFileSync(exe, args, { stdio: "inherit", windowsHide: true });
}
catch (error) {
    if (error.status !== null && error.status !== undefined) {
        process.exitCode = error.status;
    }
    else if (error.signal) {
        // Re-raise the child's fatal signal so callers observe the same
        // termination reason we did.
        process.kill(process.pid, error.signal);
    }
    else {
        throw error;
    }
}
