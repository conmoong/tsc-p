// Checks that every GitHub-hosted runner label tsc-p's workflows depend on is
// still offered by GitHub, so a retired image is found before it blocks a
// release rather than when a job is cancelled within a second.
//
//   node tsc-p/scripts/checkRunnerLabels.mjs [--readme <path-or-url>]
//
// The labels checked are the manifest's platforms[].ghActionRunner (they drive
// the per-platform test jobs that publishing waits for) and every literal
// `runs-on:` in .github/workflows/tsc-p-*.yml. What GitHub offers is the
// "YAML Label" column of the tables in the README of
// github.com/actions/runner-images, which is read from the network unless
// --readme names a local file (the tests do).
//
// Exit status:
//   0  every label is listed
//   1  at least one is not (retired or renamed): the lines starting with
//      "  MISSING" name them, and the weekly watch workflow reads those lines
//   2  the list could not be read or does not look like the README any more.
//      That says nothing about our labels, so it is not reported as one
//
// It is a weekly job in tsc-p-upstream-release-watch.yml, and worth running
// before cutting a release: npm run tscp:check:runners

import pathUtils from "node:path";
import fs from "node:fs";
import { getManifest, repoRoot } from "./lib.mjs";
import { missingLabels, parseRunnerImageLabels, runnerLabelsInUse, sameFamilyLabels } from "./runnerLabels.mjs";

const RUNNER_IMAGES_README = "https://raw.githubusercontent.com/actions/runner-images/main/README.md";
// GitHub lists dozens of labels. Far fewer means the README's layout changed
// and we parsed the wrong thing, which must not read as "all our labels are gone".
const MIN_PLAUSIBLE_LABELS = 8;

async function readList(source) {
    if (/^https?:\/\//.test(source)) {
        const response = await fetch(source, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        return response.text();
    }
    return fs.readFileSync(source, "utf8");
}

async function main() {
    const args = process.argv.slice(2);
    const readmeIndex = args.indexOf("--readme");
    const source = readmeIndex >= 0 ? args[readmeIndex + 1] : RUNNER_IMAGES_README;
    if (!source) {
        console.error("usage: node tsc-p/scripts/checkRunnerLabels.mjs [--readme <path-or-url>]");
        return 2;
    }

    let available;
    try {
        available = parseRunnerImageLabels(await readList(source));
    } catch (error) {
        console.error(`could not read the list of runner labels from ${source}: ${error.message}`);
        return 2;
    }
    if (available.size < MIN_PLAUSIBLE_LABELS || !available.has("ubuntu-latest")) {
        console.error(
            `${source} parsed to ${available.size} runner labels (ubuntu-latest is ${available.has("ubuntu-latest") ? "present" : "absent"}); `
                + "its layout has probably changed, so this check cannot say anything about tsc-p's labels. Update parseRunnerImageLabels in tsc-p/scripts/runnerLabels.mjs.",
        );
        return 2;
    }

    const used = runnerLabelsInUse(getManifest(), pathUtils.join(repoRoot, ".github", "workflows"));
    const missing = new Set(missingLabels(used, available));
    const width = Math.max(...[...used.keys()].map(label => label.length));
    console.log(`Runner labels tsc-p depends on, against the ${available.size} that ${source} lists:\n`);
    for (const [label, places] of [...used].sort(([a], [b]) => a.localeCompare(b))) {
        console.log(`  ${missing.has(label) ? "MISSING" : "ok     "}  ${label.padEnd(width)}  ${places.join(", ")}`);
    }
    if (missing.size === 0) {
        console.log("\nEvery label is still offered.");
        return 0;
    }
    console.log(
        `\n${missing.size} label${missing.size === 1 ? " is" : "s are"} no longer listed. A job that asks for one is cancelled within about a second `
            + "(\"The configuration '<label>' is not supported\"), and while a platform's test job cannot run the release workflow cannot publish.",
    );
    for (const label of missing) {
        console.log(`  ${label}: GitHub lists these for the same OS: ${sameFamilyLabels(label, available).join(", ") || "(none)"}`);
    }
    console.log(
        "\nChange the label where it is used (platforms[].ghActionRunner in tsc-p/manifest.json, or the workflow named above) "
            + "and run this check again. See \"Native runners\" in tsc-p/docs/RELEASING.md.",
    );
    return 1;
}

process.exitCode = await main();
