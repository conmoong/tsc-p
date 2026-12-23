import { expect } from "chai";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import pathUtils from "node:path";
import { fileURLToPath } from "node:url";
import { getManifest, repoRoot } from "../scripts/lib.mjs";
import { missingLabels, parseRunnerImageLabels, runnerLabelsInUse, sameFamilyLabels } from "../scripts/runnerLabels.mjs";

// The shape of the real README of github.com/actions/runner-images: a table
// whose header has a "YAML Label" column, cells that name one or more labels
// between backticks, and other backticked text elsewhere that must not count.
const README = [
    "# GitHub Actions Runner Images",
    "",
    "| Image | Architecture | YAML Label | Included Software |",
    "| --------------------|--------------|---------------------|------------------|",
    "| Ubuntu 26.04<br>![Endpoint Badge](https://img.shields.io/endpoint?url=x) | x64 | `ubuntu-latest` or `ubuntu-26.04` | [ubuntu-26.04] |",
    "| macOS 15 Arm64 | arm64 | `macos-15` or `macos-15-xlarge` | [macOS-15-arm64] |",
    "| macOS 26 | x64 | `macos-latest-large`, `macos-26-intel` or `macos-26-large` | [macOS-26] |",
    "| Windows 11 Arm64 | arm64 | `windows-11-arm` | [windows-11-arm64] |",
    "",
    "- In general the `-latest` label is used for the latest OS image version that is GA.",
    "",
    "| Tool name | Installation strategy |",
    "| --- | --- |",
    "| Go | `1.2x` and `not-a-label` |",
].join("\n");

describe("parseRunnerImageLabels", () => {
    it("reads every backticked label in the YAML Label column", () => {
        expect([...parseRunnerImageLabels(README)].sort()).to.deep.equal([
            "macos-15",
            "macos-15-xlarge",
            "macos-26-intel",
            "macos-26-large",
            "macos-latest-large",
            "ubuntu-26.04",
            "ubuntu-latest",
            "windows-11-arm",
        ]);
    });

    it("ignores backticked text outside that column, in prose and in other tables", () => {
        const labels = parseRunnerImageLabels(README);
        for (const notALabel of ["-latest", "1.2x", "not-a-label"]) {
            expect(labels.has(notALabel), notALabel).to.equal(false);
        }
    });

    it("reads a README with CRLF line endings the same way", () => {
        expect(parseRunnerImageLabels(README.replace(/\n/g, "\r\n"))).to.deep.equal(parseRunnerImageLabels(README));
    });

    it("finds nothing in text that is not that README", () => {
        expect(parseRunnerImageLabels("<html>rate limited</html>").size).to.equal(0);
    });
});

describe("runnerLabelsInUse", () => {
    let dir;
    beforeEach(() => {
        dir = fs.mkdtempSync(pathUtils.join(os.tmpdir(), "tscp-runner-labels-"));
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it("collects the manifest labels and the literal runs-on labels of tsc-p's workflows, and where each is used", () => {
        fs.writeFileSync(
            pathUtils.join(dir, "tsc-p-a.yml"),
            [
                "jobs:",
                "  one:",
                "    runs-on: ubuntu-24.04",
                "  two:",
                "    runs-on: \"macos-15\"",
                "  three:",
                "    runs-on: 'windows-2025' # quoted, with a trailing comment",
                "  four:",
                "    runs-on: ${{ matrix.platform.ghActionRunner }}",
                "  five:",
                "    # runs-on: commented-out",
            ].join("\n"),
        );
        fs.writeFileSync(pathUtils.join(dir, "tsc-p-b.yaml"), "    runs-on: ubuntu-24.04\n");
        // Upstream's own workflows are not ours to maintain.
        fs.writeFileSync(pathUtils.join(dir, "ci.yml"), "    runs-on: upstream-only-label\n");

        const used = runnerLabelsInUse(
            { platforms: [{ name: "darwin/arm64", ghActionRunner: "macos-15" }, { name: "no-runner" }] },
            dir,
        );

        expect(Object.fromEntries(used)).to.deep.equal({
            "macos-15": ["manifest (darwin/arm64)", "tsc-p-a.yml"],
            "ubuntu-24.04": ["tsc-p-a.yml", "tsc-p-b.yaml"],
            "windows-2025": ["tsc-p-a.yml"],
        });
    });
});

describe("missingLabels and sameFamilyLabels", () => {
    const available = new Set(["macos-15", "macos-15-intel", "macos-15-xlarge", "macos-26", "ubuntu-24.04", "windows-2025"]);

    it("reports the labels in use that GitHub does not list, sorted", () => {
        const used = new Map([["windows-2025", ["x"]], ["macos-14", ["y"]], ["macos-13", ["z"]], ["ubuntu-24.04", ["w"]]]);
        expect(missingLabels(used, available)).to.deep.equal(["macos-13", "macos-14"]);
    });

    it("suggests the labels of the same operating system, without the paid larger runners", () => {
        expect(sameFamilyLabels("macos-14", available)).to.deep.equal(["macos-15", "macos-15-intel", "macos-26"]);
    });
});

// The command, run for real against a README built from this repository's own
// manifest and workflows, so the tests keep working when labels change and
// never touch the network.
describe("checkRunnerLabels.mjs", () => {
    const script = pathUtils.join(pathUtils.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "checkRunnerLabels.mjs");
    const inUse = runnerLabelsInUse(getManifest(), pathUtils.join(repoRoot, ".github", "workflows"));
    // Enough other labels that the list looks like the real README.
    const filler = ["ubuntu-latest", ...Array.from({ length: 8 }, (_, i) => `filler-${i}`)];

    let dir;
    beforeEach(() => {
        dir = fs.mkdtempSync(pathUtils.join(os.tmpdir(), "tscp-check-runners-"));
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    function readmeListing(labels) {
        return [
            "| Image | Architecture | YAML Label | Included Software |",
            "| --- | --- | --- | --- |",
            ...labels.map(label => `| image | x64 | \`${label}\` | [software] |`),
        ].join("\n");
    }

    function check(readmeText, ...extraArgs) {
        const file = pathUtils.join(dir, "README.md");
        fs.writeFileSync(file, readmeText);
        return spawnSync(process.execPath, [script, "--readme", file, ...extraArgs], { encoding: "utf8" });
    }

    it("exits 0 when GitHub lists every label we use", () => {
        const result = check(readmeListing([...inUse.keys(), ...filler]));
        expect(result.status, result.stdout + result.stderr).to.equal(0);
        expect(result.stdout).to.contain("Every label is still offered.");
    });

    it("exits 1 and names a label GitHub no longer lists, with the same-OS labels it does list", () => {
        const [retired] = [...inUse.keys()];
        const replacement = `${retired.split("-")[0]}-99`;
        const listed = [...inUse.keys()].filter(label => label !== retired);

        const result = check(readmeListing([...listed, ...filler, replacement]));

        expect(result.status, result.stdout + result.stderr).to.equal(1);
        // The weekly workflow reads these lines to build its issue, so their shape is part of the contract.
        expect(result.stdout).to.match(new RegExp(`^  MISSING  ${retired.replace(/[.]/g, "\\.")} `, "m"));
        expect(result.stdout).to.contain(`${retired}: GitHub lists these for the same OS: `);
        expect(result.stdout).to.contain(replacement);
        for (const label of listed) {
            expect(result.stdout).to.match(new RegExp(`^  ok       ${label.replace(/[.]/g, "\\.")} `, "m"));
        }
    });

    it("exits 2, and does not call any label retired, when the list does not look like the README", () => {
        const result = check("<html>rate limited</html>");
        expect(result.status).to.equal(2);
        expect(result.stderr).to.contain("parsed to 0 runner labels");
        expect(result.stdout).to.not.contain("MISSING");
    });

    it("exits 2 when the list is unreadable", () => {
        const result = spawnSync(process.execPath, [script, "--readme", pathUtils.join(dir, "no-such-file.md")], { encoding: "utf8" });
        expect(result.status).to.equal(2);
        expect(result.stderr).to.contain("could not read the list of runner labels");
    });

    it("exits 2 with a usage line when --readme has no value", () => {
        const result = spawnSync(process.execPath, [script, "--readme"], { encoding: "utf8" });
        expect(result.status).to.equal(2);
        expect(result.stderr).to.contain("usage:");
    });
});
