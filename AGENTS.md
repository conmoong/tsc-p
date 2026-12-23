# AGENTS.md

Guidance for AI agents working in this repository. Read this before making
changes, especially anything touching upstream files or the release
pipeline.

## What this repository is

tsc-p is an unofficial downstream fork of
[microsoft/TypeScript](https://github.com/microsoft/TypeScript)'s `tsc/`
native compiler (TypeScript 7; the former microsoft/typescript-go was
consolidated back into microsoft/TypeScript as `tsc/` and is now frozen).
It adds one thing on top of upstream: a compiled-in emit
hook that lets first-party "plugins" transform the AST (or, for `graph`,
observe the program) during emit. Five plugins ship, each opt-in per
project via a ts-patch-style entry in tsconfig's compilerOptions.plugins;
with nothing configured — the default — compiler behaviour is unchanged
from upstream, byte for byte.
Not affiliated with or endorsed by Microsoft.

- **pathrewrite** (`@conmoong/path`): rewrites tsconfig `paths`/
  package.json `imports` aliases and relative imports to real relative
  paths with destination-derived extensions (`.ts`→`.js`, `.mts`→`.mjs`,
  `.cts`→`.cjs`, `.json` kept).
- **bouncer** (`@conmoong/bouncer`): reads a `@bouncer` JSDoc tag on
  top-level declarations — `remove` (elide entirely), `export` (ensure
  exported), `no-export` (strip export in JS; omit entirely from `.d.ts`),
  `export default` / `export NewName` (append a separate export statement
  without renaming the declaration or its references), `release LEVEL`
  (`public`/`beta`/`alpha`/`internal`; with a tsconfig `release` channel
  configured, trims more-experimental declarations from `.d.ts` output
  only — JS is never affected, matching API Extractor's rollup semantics;
  no configured channel = no-op), or `profile NAME` (resolve via tsconfig
  `profiles`, which can itself resolve to any of the above including
  `{"release": "LEVEL"}`).
- **pure** (`@conmoong/pure`): a `@pure` JSDoc tag on a top-level variable
  statement adds `/*#__PURE__*/` before every call/`new` expression on its
  initialisers' module-evaluation spine (function/class bodies excluded),
  so bundlers can tree-shake the initialiser when unused. TypeScript has
  no such option, and a hand-written `/*#__PURE__*/` does not survive its
  CommonJS output for an exported initialiser (`export const x = f()`
  emits `exports.x = f()` without the comment). An explicit marker,
  never a heuristic; untagged code and unconfigured projects are
  byte-identical to upstream.
- **paris** (`@conmoong/paris`): conditional compilation + value
  substitution as ordinary runtime-library calls
  (`ifDef`/`ifEq`/.../`value`), frozen at build time — true bodies become
  plain blocks, false branches vanish (inner conditions unevaluated),
  `value()` becomes a literal, the import is elided. Deliberately
  explicit-and-loud: misuse and bad config are BUILD FAILURES via the
  plugin-diagnostics seam (see below), and the published runtime package
  (a separate repository — see its own README/AGENTS.md there) throws
  un-compiled unless `CON_MOONG_PARIS_EN=BOUTEILLE` opts in. Every rule
  (block emit, strict ===, allow-list truthiness, RE2 errors, no
  return/var, undefined-variable errors) is a deliberate user decision;
  check that package's own docs before changing runtime semantics, and
  keep the Go-side plugin here (`tsc/internal/tscp/paris/`) and that
  package's rules in lockstep.
- **graph** (`@conmoong/graph`): gathers module-graph facts (files,
  exports, resolved edges — never modifies emit; byte-parity always
  holds) and, depending on `"emit"`, either writes a fact-only
  `.graph.json` next to the tsconfig (no rule evaluation in this mode —
  see the separate `@conmoong/graph-validate` package, its own
  repository, for combining facts across a `references` tree) or
  evaluates `"rules"` inline as ordinary build diagnostics: `cycle`,
  `phantomImport` (used but undeclared), `devLeak` (used but only a
  devDependency), `unused` (file or dependency never imported — requires
  the whole graph, so only evaluated once tsc-p has seen every file, and
  only ever deferred, never inline, when `"emit"` is set), and
  `importRules` (boundary/layering). Registered LAST among script
  transformers. The `.graph.json` schema is the contract between this
  plugin and `@conmoong/graph-validate` — check that package's README
  before changing it.

**Distribution beyond the native platform matrix**: `@conmoong/tsc-p-wasi`
(`tsc-p/packages/tsc-p-wasi/`) publishes a single universal `GOOS=wasip1 GOARCH=wasm`
build, executed in-process via Node's built-in `node:wasi` — no separate
WASI runtime needed. It is NOT in the root package's
`optionalDependencies` (an explicit, separate install); `main.js` falls
back to it automatically only on an `UnsupportedPlatformError` (a
distinguishable error class — never on any other `getExePath` failure,
which is a real installation problem, not something to silently paper
over). See `tsc-p/docs/BUILDING.md`'s "The WASI fallback" section before
touching this — it documents a non-obvious `PWD`-environment-variable fix
that's easy to accidentally regress (WASI has no real `getcwd()` syscall).

Full context: [README.md](README.md),
[tsc/internal/tscp/doc.go](tsc/internal/tscp/doc.go) (plugin architecture),
[tsc-p/docs/BUILDING.md](tsc-p/docs/BUILDING.md),
[tsc-p/docs/UPSTREAM-SYNC.md](tsc-p/docs/UPSTREAM-SYNC.md),
[tsc-p/docs/RELEASING.md](tsc-p/docs/RELEASING.md),
[tsc-p/docs/UPSTREAM-API-OUTLOOK.md](tsc-p/docs/UPSTREAM-API-OUTLOOK.md)
(where upstream's own extensibility story is heading, and how tsc-p sits
relative to it).

## The one rule that matters most

**This fork is minimal by construction, not minimal by cleanup.** Any
upstream file you have no reason to touch — `packages/` (including
`packages/vscode-typescript` and `packages/vscode-typescript-nightly`),
`tools/`, `Herebyfile.mjs`, `tsc/internal/core/version.go`, the
fourslash harness under `tsc/testdata/`, `.github/workflows/ci.yml`,
`codeql.yml` — leave completely alone. Never edit it, never delete it, even
if it looks unused or in your way. Touching a file you don't need turns a
silent future upstream merge into a conflict; not touching it means
upstream changes merge in with zero action from us.

The only upstream files this fork modifies, ever, are the following. They fall
into two groups, and only the first is a real conflict surface — the identity
docs are `merge=ours`, replaced wholesale, and never conflict.

**Code and build configuration** — the part to keep small:

| File | What changed |
|---|---|
| `tsc/internal/compiler/emitter.go` | Three one-line emit-plugin hook calls (marked `tsc-p modification`): script emit before module lowering, declaration emit before printing, and draining plugin diagnostics into the emit result. Their bodies are in `tsc/internal/compiler/tscp_emitter.go` |
| `tsc/internal/execute/tsc/emit.go` | The exit status counts only error-category diagnostics, matching upstream's own error summary rather than counting every diagnostic (two changed lines that call `hasErrorDiagnostics`, in `tscp_status.go`). Upstream has no warning-category messages, so its behaviour is unchanged; tsc-p's plugins rely on it to report warnings (a `graph` rule at `"warning"`, a deprecated plugin name) without failing a build. Covers `tsc -b` too, which derives project status from the same result |
| `tsc/internal/tsoptions/tsconfigparsing.go` | Inherits `compilerOptions.plugins` — names *and* options — across `extends`, in the raw config tsc-p's plugins read (one local variable and two calls into `tscp_plugins.go`, which holds the logic). Upstream's typed merge carries at most plugin names: `CompilerOptions.Plugins` keeps nothing else of an entry, and is retained only so tools can report that native TypeScript ignores plugins. **Permanent:** reported upstream as [#63975](https://github.com/microsoft/TypeScript/issues/63975), where the only maintainer reply was "We don't even support plugins?" and the issue was filed as a documentation task in the Backlog. tsc-p reads that array to activate its plugins, so it needs the fix regardless. |
| `package.json` | Adds `tscp:*` scripts (build/package/test/publish, under `tsc-p/scripts/`); every existing script is untouched |
| `.gitattributes` | `merge=ours` rules so the files tsc-p replaces wholesale (the identity docs below) always keep this fork's version across an upstream merge instead of conflicting. The block sits at the top of the file, because upstream edits the end of it. Only wholesale-replaced files get this rule: on a file tsc-p merely patches, `merge=ours` keeps the *whole* file and silently freezes every upstream change to it |

The code behind those lines lives in new files beside the upstream code it
extends, which never conflict on a merge: in `tsc/internal/compiler/`,
`tscp_emitter.go` (the hook bodies) and `tscp_emithost.go` (the two methods
tsc-p adds to `emitHost`: it forwards the plugins from the compiler host and
applies the tsconfig-configured defaults, and it exposes a resolution-cache
lookup for plugins); `tsc/internal/execute/tsc/tscp_status.go`;
`tsc/internal/tsoptions/tscp_plugins.go`; and `tsc/internal/diagnostics/tscp.go`
(the diagnostic messages). Each has its tests in a `tscp_*_test.go` file beside
it. `emitHost.go` and every upstream `_test.go` file stay byte-identical to
upstream.

**Rules for the lines that remain.** Each line inside an upstream file is a
line a sync merge can conflict on, so:

- *Logic never lives in an upstream file.* A hook is one line at the exact
  spot. Its body, and any method tsc-p adds to an upstream type (Go allows a
  type's methods in any file of its package), goes in a new `tscp_*.go` file in
  the same package, with its tests in a new `tscp_*_test.go` file, never in an
  upstream `_test.go`.
- *Never append at the end of an upstream file, and never add a field to a
  gofmt-aligned struct.* The end of a file is where upstream appends too, and a
  field with a longer name re-aligns, and so touches, every line of the struct.
  Use a new file or a local variable instead.
- *Choose each insertion point by measurement.* `git log -L<n>,<n+1>:<file>
  <upstream ref>` lists the upstream commits that touched the two lines an
  insertion would sit between. Take the quietest (none in the last 120 days is
  the bar), keep an unchanged line between it and any line upstream is likely
  to edit, and mark it `tsc-p modification`.
- *Every remaining edit is guarded by a test that fails when the edit is
  removed*, so a merge that silently drops a hook cannot pass. Check by
  deleting the line and running `npm run tscp:test:go`, which runs every
  package that holds a tsc-p change: `internal/tscp`, `internal/compiler`,
  `internal/execute` and `internal/tsoptions`.

**Project-identity docs** — replaced wholesale, all `merge=ours`, so upstream's
edits to them never reach us and never conflict:

| File | Why |
|---|---|
| `README.md` | The fork readme |
| `AGENTS.md` | This file. Upstream's is written for agents working on the compiler itself, and its conventions there (`hereby` tasks, baseline tests, `testing/synctest`) still apply to Go code here: read it with `git show upstream/main:AGENTS.md` |
| `CONTRIBUTING.md` | Upstream's asks for a Microsoft CLA that does not apply here; ours routes changes to upstream vs here, which is the distinction that actually matters |
| `SECURITY.md` | Upstream's routes vulnerability reports to MSRC, who do not maintain this software and cannot act on them — the one genuinely harmful file to leave in place |
| `SUPPORT.md` | Upstream's points at Microsoft support channels |
| `CODE_OF_CONDUCT.md` | Upstream's adopts Microsoft's CoC and contact address |

**Never touch `LICENSE.txt` or `NOTICE.txt`.** Apache-2.0 §4(d) requires
derivative works to carry the upstream `NOTICE` file, and `package.mjs` copies
it into every published package for exactly that reason. Upstream's changes to
both must flow through untouched — they are deliberately *not* `merge=ours`.
tsc-p adds no third-party code of its own, so it needs no notices of its own;
if that ever changes, Apache-2.0 permits adding them alongside, never editing
what is there.

Everything else tsc-p adds lives under `tsc/internal/tscp/` (Go) and
`tsc-p/` (npm packaging, scripts, docs, CI), apart from the `tscp_*` files
above. If a change to this fork
seems to require touching another upstream file beyond this table, stop
and reconsider the approach before proceeding — that is very likely the
wrong design, not a necessary exception. If it truly is necessary, say so
explicitly and explain why before making the change.

## Branch model — do not confuse these

| Branch | Purpose | Rules |
|---|---|---|
| `dev` | Default branch: upstream `main` + the tsc-p patch | All real work happens here. Ships `-edge` prereleases under npm's `next`. |
| `sync/upstream-main` | Head of the nightly upstream-sync PR (CI-merged upstream `main`) | **Disposable.** Force-pushed nightly. |
| `release-candidate` | Upstream's release lane + the tsc-p patch, regenerated by `portPatch.mjs` | **Disposable and derived.** Force-rebuilt on every port — anything committed here is destroyed. Fixes go in `dev`, or `tsc-p/patches/<lane>/`. |

Two lanes exist because upstream has two: its `main` is the next minor's
development line, and stable tags live only on a release branch that
periodically merges `main`. Those tags are **not** ancestors of `main`, so a
stable base can only be reached by porting the patch onto it, never by
merging. There is deliberately no pristine `main` mirror — the tooling reads
`upstream/*` remote-tracking refs directly, and a stale mirror is worse than
none.

Upstream is synced by **merging** into `dev`, never by rebasing — this is
deliberate so the `.gitattributes` `merge=ours` entries keep working and
history stays honest. Note that those entries need
`git config merge.ours.driver true` locally; GitHub's merge button has no such
config, which is why the nightly canary performs the merge in CI and opens a
fast-forward PR rather than asking GitHub to merge upstream directly.

Versioning is tied to the lane, and enforced both ways by
`npm run tscp:check:policy`: `upstream.tag: null` (tracking untagged upstream)
requires a prerelease version published under `next`; a real `upstream.tag`
forbids one. See
[tsc-p/docs/UPSTREAM-SYNC.md](tsc-p/docs/UPSTREAM-SYNC.md) before touching
sync machinery.

## tsc/internal/tscp: the plugin architecture

Everything tsc-p adds to the Go compiler lives under `tsc/internal/tscp/`:

```
tsc/internal/tscp/
    doc.go          architecture + rules (read this first)
    hooks/          EmitPlugin interface + Provider seam (compiler-side contract),
                    plus shared tsconfig-plugins-array config-reading helpers
    defaults/       tsconfig-driven plugin activation for the tsc-p binary
    pathrewrite/    plugin: module-specifier rewriting (opt-in via tsconfig plugins)
    bouncer/        plugin: @bouncer JSDoc-tag declaration removal/export
                    toggling/release-channel .d.ts trimming
    paris/          plugin: conditional compilation + value substitution
                    via @conmoong/paris runtime-library calls
    pure/           plugin: /*#__PURE__*/ annotations from @pure JSDoc tags
    graph/          plugin: module-graph fact gathering + cycle/phantomImport/
                    devLeak/unused/importRules checks (see README.md and
                    the separate @conmoong/graph-validate repository)
    emit_test.go    integration tests through the real emit pipeline
```

Concrete plugins are added as new sibling packages here as their own,
separate pieces of work; pathrewrite and bouncer are the reference
examples. Both plugins' config.go read compilerOptions.plugins through the
shared hooks.FindPluginEntry/ConfigGet/ConfigEach helpers — reuse those
rather than re-parsing the raw config, and extend them if a new need
arises rather than duplicating parsing logic in a new plugin.

This is deliberately **not** a generic third-party plugin system: no
dynamic loading, no config-file plugin references. Upstream's own extension
point is content mappers (shipped in 7.1, preprocessing only); custom
transformers are on no upstream plan. See
[tsc-p/docs/UPSTREAM-API-OUTLOOK.md](tsc-p/docs/UPSTREAM-API-OUTLOOK.md) for
what that changes and what it does not. Plugins are first-party
Go packages compiled into the binary and wired up explicitly through
`hooks.Provider`. If asked to add a new capability (e.g. an
argument-validation injector, a dependency-hygiene checker), read
`doc.go`'s plugin taxonomy first — it distinguishes *emit transform*
plugins (need the hook points, implement `EmitPlugin`) from *program
analysis* plugins (consume `compiler.Program`, need no compiler hooks at
all, must not touch emit).

Rules for any new transform plugin: use node factory update helpers and
`EmitContext` (`SetOriginal`, `AssignCommentAndSourceMapRanges`) — never
edit source text directly; must be safe for concurrent use across files
(no mutable global state); must return nodes unchanged when declining to
act, so identity behaviour stays byte-for-byte with upstream; no
reflection, `unsafe.Pointer`, or `go:linkname`.

### Non-obvious compiler behaviour any new plugin will hit

These cost real debugging time building pathrewrite and bouncer; a future
plugin touching JSDoc, exports, or declaration emit will hit them again.

- **JSDoc lookup requires the true original node.** `node.JSDoc(file)`
  checks `NodeFlagsHasJSDoc`, then looks up `file.jsdocCache[node]` — a
  map keyed by **node pointer**. Every transformer in the pipeline shares
  one `EmitContext`/`NodeFactory`, and its `onUpdate` hook automatically
  calls `SetOriginal` on every factory `Update*` call — so `Flags` (and
  thus `NodeFlagsHasJSDoc`) get copied onto a new synthesised node by an
  *earlier* transformer (type eraser, import elision, etc.), but the
  `jsdocCache` entry stays keyed to the original pointer. Reading JSDoc off
  a node your plugin receives will silently return nothing unless you
  resolve through `EmitContext.ParseNode(node)` back to the true original
  first (fall back to the node itself if `ParseNode` returns nil — see
  `bouncer/transformer.go`'s `apply()`).
- **A non-exported top-level declaration is invisible to the declaration
  transformer before any plugin hook runs.** In any file with at least one
  other `import`/`export` (i.e. a module, not a script), TypeScript's own
  declaration transformer excludes non-exported top-level declarations
  from the declaration AST entirely — there is no node left in `.d.ts` for
  a plugin's declaration hook to add an export to. Verified independently:
  a plain non-exported function with no plugin tag at all is equally
  absent. This is why bouncer's `export`/`export default`/`export NewName`
  reliably work in JavaScript but not in declarations for a previously
  non-exported name (documented in README's Bouncer section, along with
  the real mitigation: a manual `export type { Name };` anywhere in the
  file makes the transformer treat the name as exported from the start,
  independently of any plugin).
- **A resolution-cache entry can be present but unresolved, and that is an
  answer.** `Program.GetResolvedModule` returns nil for a specifier the file
  loader never looked up, and a non-nil entry with an empty
  `ResolvedFileName` for one it looked up and failed to resolve (the case
  the checker reports as TS2307). Treat the second as authoritative: probing
  other resolution modes after it finds files the compiler rejected —
  under `nodenext`, an extensionless alias in a dynamic `import()` fails in
  ESM mode but a CommonJS-mode retry succeeds. `pathrewrite/rewriter.go`
  falls back to its by-text, probe-the-modes tier only for nil, which is
  what synthesised nodes need. The automatic JSX runtime import is in the
  cache like any other specifier: the file loader walks it itself.
- **Emit plugins can fail the build.** `hooks.FileDiagnosticsProvider` is
  the seam: a plugin records diagnostics per file (thread-safe, keyed by
  `tspath.PathKey`) during its transform, and the emitter drains them into
  the emit result after each file's transformers run (both pipelines) —
  one-line hooks in `emitter.go`, with the bodies in `tscp_emitter.go`. Custom diagnostic messages
  cannot be constructed outside `tsc/internal/diagnostics` (unexported
  fields); tsc-p's live in `tsc/internal/diagnostics/tscp.go` — a **new
  file inside an upstream package**, which is always allowed (new files
  never conflict on upstream merges; editing upstream files is what the
  table above restricts). Codes use a 99xxxx range.
- **A plugin diagnostic must never reach the declaration transform's own
  diagnostics.** Upstream treats any diagnostic returned by
  `runDeclarationTransformers` as "this file's declarations could not be
  generated": `emitDeclarationFile` skips writing the `.d.ts` and marks the emit
  skipped (`declBlocked`). A provider's findings are not about one file —
  `graph` evaluates the whole module graph and hands a finding to whichever
  `TakeDiagnostics` call first observes it — so `tscpRunDeclarationPlugins`
  adds them straight to the emit result, where they fail the build through the
  exit status without ever suppressing output. Getting this wrong is silent and
  depends on timing (a graph rule firing dropped an unrelated file's `.d.ts` in
  about 9% of runs of a small fixture, with exit status 0 for warning-severity
  rules), so `TestPluginDiagnosticsFromTheDeclarationPassDoNotBlockDeclarationEmit`
  models the timing deterministically.
- **defaults.EmitPlugins is cached per (rawConfig, configDir)** when the
  raw value is comparable: the emitter asks for plugins several times per
  file, construction may do file I/O (paris), and stateful plugins must be
  shared across a compilation for their diagnostics to drain correctly.
- **One visitor callback can return multiple statements.**
  `factory.NewSyntaxList([]*ast.Node{a, b})` returned from a transform
  callback gets flattened automatically into the surrounding statement
  list (`internal/ast/visitor.go` handles `KindSyntaxList` specially) —
  the same mechanism upstream's own declaration transformer uses for
  class-expression-to-declaration lowering. This is how bouncer appends a
  trailing `export default name;` / `export { name as NewName };`
  statement after a declaration without renaming the declaration itself
  or rewriting references to it throughout the file.

## tsc-p: npm distribution layer

`tsc-p/manifest.json` is the single source of truth for what actually
varies release to release: tsc-p version, pinned upstream tag/commit, Go
version, the `platforms` array (one entry per supported OS/arch pair —
`nodejsPlatform`/`nodejsArch` for npm's `os`/`cpu` fields, `ghActionRunner`
for CI), and the `goTargets` array (one entry per Go build target, native
platforms plus a `wasi` entry — `goOs`/`goArch` for the Go build, a
`type: "native" | "wasm"` field so scripts can branch on target kind
generically instead of comparing `name` to a hardcoded string, and a
`platform` field linking a native target back to its `platforms` entry).
Scripts, the launcher, and CI all derive from these via `getManifest()` in
`tsc-p/scripts/lib.mjs`. If you're about to hard-code a version or a
platform pair anywhere, stop: read it from the manifest instead.

`type` is intentionally coarser than `name`: it exists for checks that
mean "is this a native, npm-auto-installable per-platform binary" (root
launcher `optionalDependencies`, `os`/`cpu` field validation), which
should hold for *any* wasm target — the WASI fallback today, and a future
`GOOS=js GOARCH=wasm` browser-playground target. It is **not** a stand-in
for "is this specifically the `wasi` package": the WASI-specific branches
in `package.mjs`/`verifyPackages.mjs`/`binTest.mjs` (copying
`tsc-p/packages/tsc-p-wasi`'s own `bin`/`lib` layout, running via
`lib/run.mjs`/`node:wasi`) stay keyed on `target.name === "wasi"`
literally, because a second wasm target would need entirely different
packaging (no npm CLI package, no `node:wasi` runner) — conflating the
two would silently mis-package it the moment it's added.

The package/binary name (`"tsc-p"`), npm scope (`"@conmoong"`), and the
repository URL are deliberately **not** in the manifest — they're
identical everywhere they appear (repo name, CLI name, GitHub org), so
they're hardcoded directly as literals: in `tsc-p/scripts/*.mjs` (e.g.
`package.mjs`'s `@conmoong/${goTarget.basename}` template literals and its
`repository.url` string), and in the committed package.json/README
templates under `tsc-p/packages/tsc-p/` and `tsc-p/packages/tsc-p-wasi/`.
There is no shared constant module for this — the duplication across
those literals is accepted, not a bug.

The launcher's own `package.json` template deliberately carries **no**
`optionalDependencies` — `package.mjs` reconstructs the full map at build
time from `manifest.goTargets` filtered to `type === "native"` (`wasi` is
never installed automatically). `getExePath.js` reads
`optionalDependencies` off the launcher's own installed `package.json` to
know which platforms are supported; there is no committed file for its
tests to cross-check against the manifest, by design — the tests build
real install layouts in a temporary directory instead (see
`tsc-p/test/launcherLayout.mjs`).

The launcher finds a platform package the way Node resolves one — walking
up `node_modules` directories from its own real and symlinked locations,
or through Yarn PnP — and on POSIX refuses a binary (or WASI runner)
owned by a user other than root, the launcher's owner or the current
user. These rules mirror upstream's own launcher
(`packages/typescript/lib/getExePath.js`); keep them in step when
upstream changes its copy. BUILDING.md has the details.

Build/test/package commands are documented in
[tsc-p/docs/BUILDING.md](tsc-p/docs/BUILDING.md); use `npm run
tscp:release:dry-run` to rehearse the entire pipeline locally before
believing anything works.

### Porting the patch to upstream's release lane

`npm run tscp:port -- --onto upstream/release-7.1` regenerates
`release-candidate` from scratch: upstream's release line plus the tsc-p
patch. A stable release ports onto the release tag instead
(`--onto v7.1.2 --lane release-7.1`; `--lane` names the lane when the ref
is not the release branch itself). The release lane is **derived, never maintained** — that is what stops
the two lanes from each needing their own upkeep.

`portPatch.mjs` enforces the minimal-fork rule mechanically: the modified
upstream files are checked against an explicit allowlist, and the port fails
if it ever changes. Touching another upstream file is therefore a
deliberate act with a CI failure attached, not something that can drift in.
Keep that list and the table above in sync.

Two escape hatches exist for genuine divergence between upstream's lanes,
both described in UPSTREAM-SYNC.md's "The release lane" section, and both
empty today:

- **Exclusions** (`LANE_EXCLUDES` in `portPatch.mjs`) — modified files left
  out of the main patch on a given lane.
- **Overlays** (`tsc-p/patches/<lane>/*.patch`) — an excluded file's change
  rewritten against that lane's own code, for a change whose `main`-lane
  diff cannot apply there. Note that *added* files can need this too: they
  cannot conflict textually, but they can fail to compile against a
  different lane's API.

Prefer fixing things so no overlay is needed; every overlay is the same
change expressed twice, and both copies have to be kept honest.

The reported TypeScript version is never pinned: `version.go` and
`Herebyfile.mjs` are upstream's, untouched, so `dev` reports upstream
`main`'s development version and the release lane reports its release
branch's. Scripts read it via `getTypeScriptVersion()` in
`tsc-p/scripts/lib.mjs`; never hard-code a TypeScript version.

The release lane follows exactly one upstream release branch, set by
`upstream.releaseBranch` in `tsc-p/manifest.json` (read by the
release-candidate workflow and the release watch); today that is
`release-7.1`. Upstream names one branch per minor (`release-7.0`,
`release-7.1`, ...), and its typed-path API differs between them, so `dev`'s
plugin code compiles only against the newest. 7.0 is frozen: the last
7.0-compatible tree is `dev` at `887f3a9abf4`, and nothing is ported to
`release-7.0`. Moving to the next minor means changing
`upstream.releaseBranch`, plus the `LANE_EXCLUDES` key and overlay directory
if either is in use.

## Sibling packages (separate repositories)

`@conmoong/paris`, `@conmoong/graph-validate`, and `@conmoong/teo` are
tsc-p-adjacent packages that live in their own repositories, not here —
each has its own README and AGENTS.md there. This repository has no code
dependency on any of them:

- **paris** and **graph-validate** are the JS-side runtime/tooling
  companions to the `paris` and `graph` Go plugins described above; the
  contract between each pair (the runtime gate behaviour, the
  `.graph.json` schema) is what couples them, not shared code. Check the
  relevant package's own docs before changing either side.
- **teo** is a plugin-aware TypeScript execution orchestrator (`teo
  file.ts`, plus `node --import @conmoong/teo/register` hooks) that runs
  `.ts` files through a real tsc-p binary so pathrewrite/bouncer apply at
  execution time. It depends on tsc-p only as an external binary
  (`TEO_TSC` env, with a fallback to a plain `typescript` devDependency
  when tsc-p isn't installed) — never as a monorepo import.

## Verification standard

Do not declare a change complete because a command exited zero. This
project's own conventions (and its test suite) go out of their way to
check real output: byte-parity of emit against a pristine upstream binary,
clean-room npm installs into directories containing spaces, executing
emitted JavaScript and asserting on stdout, inspecting actual tarball
contents rather than trusting `npm pack`'s logs. Match that standard for
new work — if you change anything near the emit pipeline or the packaging
scripts, re-run `npm run tscp:release:dry-run` and actually look at what it
built, not just whether it exited 0.

## Commit conventions

- Conventional Commits format (`feat(scope): ...`, `fix: ...`, etc.).
- No AI-attribution trailer (no `Co-Authored-By: Claude ...` or similar).
- Only create commits when the user asks for one; don't commit
  proactively mid-task.
