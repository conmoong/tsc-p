// Pure helpers for checkRunnerLabels.mjs, kept free of side effects so the
// launcher tests can import them (the same arrangement as lib.mjs's
// parseTarListing).

import fs from "node:fs";
import pathUtils from "node:path";

/**
 * The runner labels GitHub offers: every backticked label in the "YAML Label"
 * column of the tables in the README of github.com/actions/runner-images. A
 * cell reads like "`ubuntu-latest` or `ubuntu-26.04`", so everything between
 * backticks counts. Text outside such a column (other tables, prose that
 * mentions "-latest") is ignored.
 *
 * @param {string} readme
 * @returns {Set<string>}
 */
export function parseRunnerImageLabels(readme) {
    const labels = new Set();
    let labelColumn = -1; // index of the "YAML Label" column of the table we are inside, else -1
    for (const rawLine of readme.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith("|")) {
            labelColumn = -1;
            continue;
        }
        const cells = line.replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
        const header = cells.findIndex(cell => cell.toLowerCase() === "yaml label");
        if (header >= 0) {
            labelColumn = header;
            continue;
        }
        const cell = labelColumn >= 0 ? cells[labelColumn] ?? "" : "";
        for (const match of cell.matchAll(/`([^`]+)`/g)) {
            labels.add(match[1].trim());
        }
    }
    return labels;
}

/**
 * Every runner label tsc-p's own workflows depend on, and where each is used:
 * the manifest's per-platform labels (they drive the platform test jobs that
 * publishing waits for), and every literal `runs-on:` in
 * .github/workflows/tsc-p-*.yml. A `runs-on:` that is an expression, such as
 * `${{ matrix.platform.ghActionRunner }}`, is skipped: the manifest entries
 * cover it. Upstream's own workflows are not ours to maintain and are not read.
 *
 * @param {{ platforms: { name: string, ghActionRunner?: string }[] }} manifest
 * @param {string} workflowDir
 * @returns {Map<string, string[]>} label -> where it is used
 */
export function runnerLabelsInUse(manifest, workflowDir) {
    const used = new Map();
    const note = (label, where) => {
        const places = used.get(label) ?? [];
        if (!places.includes(where)) {
            places.push(where);
        }
        used.set(label, places);
    };
    for (const platform of manifest.platforms) {
        if (platform.ghActionRunner) {
            note(platform.ghActionRunner, `manifest (${platform.name})`);
        }
    }
    for (const file of fs.readdirSync(workflowDir).filter(name => /^tsc-p-.+\.ya?ml$/.test(name)).sort()) {
        for (const line of fs.readFileSync(pathUtils.join(workflowDir, file), "utf8").split(/\r?\n/)) {
            const match = /^\s*runs-on:\s*(?:"([^"]*)"|'([^']*)'|([^\s#"']+))\s*(?:#.*)?$/.exec(line);
            const label = match && (match[1] ?? match[2] ?? match[3]);
            if (label && !label.includes("${{")) {
                note(label, file);
            }
        }
    }
    return used;
}

/**
 * The labels in use that GitHub does not list, sorted.
 *
 * @param {Map<string, string[]>} used
 * @param {Set<string>} available
 * @returns {string[]}
 */
export function missingLabels(used, available) {
    return [...used.keys()].filter(label => !available.has(label)).sort();
}

/**
 * The labels GitHub lists for the same operating system (macos-14 -> the
 * macos-* ones), without the paid larger-runner variants: a starting point
 * for the replacement, not a recommendation.
 *
 * @param {string} label
 * @param {Set<string>} available
 * @returns {string[]}
 */
export function sameFamilyLabels(label, available) {
    const family = `${label.split("-")[0]}-`;
    return [...available].filter(candidate => candidate.startsWith(family) && !/-x?large$/.test(candidate)).sort();
}
