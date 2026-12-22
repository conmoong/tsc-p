# Upstream API outlook

Where upstream's programmatic API and extensibility story is heading, what the
surrounding ecosystem is doing, and what both mean for tsc-p. This is a
snapshot of an actively moving target — it separates **what is verifiable in
the tree today** from **what is planned** from **what is inference**. Re-check
before relying on any of it.

*Last reviewed: 2026-12-22, against `upstream/main` @ `fa381208a3`
(`7.2.0-dev`) and TypeScript 7.1 stable (`v7.1.2` @ `715a8bf8d1`, announced
2026-12-17).*

## The thesis

Upstream's product is **type checking**, not emit. Every decision below follows
from that, and it predicts their behaviour better than any reading in which
transformers are merely a backlog item:

- The expensive, universal workload is the language service — every keystroke,
  every editor, every CI run. Emit runs rarely, and increasingly not through
  `tsc` at all.
- Checking is the one capability with no alternative implementation. The emit
  market went to esbuild and swc years ago and was never contested.
- Rewriting in Go with a stdio protocol makes that checking available to any
  editor and any tool in any language — a far larger surface than `tsc`.

The clearest external confirmation is [tsgolint](https://github.com/oxc-project/tsgolint):
oxc, the project most aggressively replacing TypeScript in the emit path, needed
type-aware lint rules, did not write a checker, and instead built a Go binary
linking typescript-go. Emit replaced, checking adopted.

For tsc-p this cuts both ways. Upstream will not ship a competing transformer
story, because it is not their business — so the niche is safe from a rug pull.
Equally, the forces pushing emit away from `tsc` have no counterweight from
Microsoft, so the ground is stable and not growing.

## Where 7.1 stands

7.1 is out, and it is the release the thesis predicts.

**Schedule.** [TypeScript 7.1](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/)
was announced on 2026-12-17, after a beta on 2026-10-20 and an RC on
2026-12-04 (the iteration plan lists 2026-10-06 and 2026-12-01 for those two,
and leaves stable undated). The stable tag is `v7.1.2`: upstream published no
7.1.0 or 7.1.1 stable, just as 7.0 went from `7.0.1-rc` to `7.0.2`. `main` is
`7.2.0-dev`. The 7.2 iteration plan
([#65969](https://github.com/microsoft/TypeScript/issues/65969), opened
2026-12-15, "more details in January") lists order-agnostic type checking,
`lib.d.ts` updates, dynamic `--checkers` and API docs, and the 7.1 post says 7.2
will emphasise build speed and memory. Neither names emit hooks, transformers
or `compilerOptions.plugins`.

**The API is the headline, and it is a consumption API.** The announcements
present entry points — `typescript/sync`, `/async`, `/fs`, `/ast` and its
sub-paths, and the experimental `/wasm` — for building programs, reading
diagnostics and types, and requesting emit (`program.emit()`, which honours
`noEmitOnError`, and `program.emitToString()`), plus content mappers as the
one sanctioned plugin point, gated by `--runExternalCode`. The cycle's API
work was all of that kind: checker methods for typescript-eslint, AST helpers
for api-extractor, module resolution overrides for Volar-style tools, LSP
middleware for VS Code extensions.

**The `unstable/` prefix is gone.** The [API status issue](https://github.com/microsoft/TypeScript/issues/64709)
says the exposed APIs are believed "stable and forward-compatible". The
client/server protocol is declared an implementation detail that may change
in minor releases; the content mapper protocol will only change compatibly
within 7.x. The package also exports `ast/visitor`, `ast/clone`, `ast/utils`
and `ast/scanner`, which the announcements do not list.

**Custom transformers are not in 7.1, and are no longer tracked.** None of the
beta, RC or stable announcements mentions transformers, emit hooks or
`compilerOptions.plugins`; content mappers are the one "plugin point" they
describe. The API roadmap was closed as completed with its transformer item
(3C) untouched, and the status issue that replaced it does not mention
transformers at all. The first consumer 3C named has shipped without them:
ts-loader's v10 beta
[states](https://johnnyreilly.com/typescript-7-1-ts-loader-beta) that "the
native API doesn't expose equivalent extension points for custom
transformers", and its `getCustomTransformers` option "does nothing". The emit
read still returns text.

**The printer did improve, for clients.** Three changes in 7.1 make a
client's own round trip through `printNode` cleaner: nodes can carry emit
flags and synthetic comments (`setEmitFlags`, `addSynthetic*Comment`,
[#65447](https://github.com/microsoft/TypeScript/pull/65447)); updated and
cloned nodes keep their source text ranges, so their comments and a file's
shebang survive ([#65649](https://github.com/microsoft/TypeScript/pull/65649));
and rebuilding a file no longer duplicates its leading comments
([#64859](https://github.com/microsoft/TypeScript/issues/64859)). None of them
gives a client the compiler's own emit tree; they polish what a client prints
itself.

**Build, watch and incremental APIs are deferred.** They "will not land as
stable in 7.1". `createBuildOrchestrator` exists at runtime but is still
`@internal` in 7.1.2, stripped from the published declarations.

**WebAssembly shipped, as an experiment.** 7.1 publishes
`@typescript/typescript-wasip1-wasm`, whose `lib/tsc.wasm` can be instantiated
as a library behind `typescript/wasm` (it lets TypeScript run in the
Playground and, experimentally, in VS Code for the web) or run as a WASI
command — the `tsc` CLI or the language server — under a runtime such as
wasmtime, wasmer or wazero. Upstream's `tsc`
launcher never falls back to it. It carries none of tsc-p's plugins, so it
does not replace `@conmoong/tsc-p-wasi`, which runs tsc-p itself under Node's
built-in `node:wasi` and compiles the `wasip1` port upstream now maintains.

**Plugins are acknowledged only to be reported.** `compilerOptions.plugins` is
parsed into `CompilerOptions.Plugins`, names only, "so tools can report that
native TypeScript does not support them".

## What exists today (verified)

### A client/server pair, with a synchronous transport

The API is a **JS client talking to the Go compiler over IPC**, not an
in-process library. `tsc/internal/api/` carries the protocol (msgpack, with a
string table for interning); `packages/typescript/src/api/` carries the client.
`tsc --api` runs the stdio server, so **Node is the parent and Go the child**.

Reads are lazy: the client holds `NodeHandle` string references and faults data
in on demand rather than receiving whole trees.

Three additions make the protocol viable for fine-grained consumers:

- **A synchronous client.** `syncChannel.ts` spawns the child and uses
  `fs.readSync`/`fs.writeSync` directly on the pipe file descriptors — real
  synchronous IPC, not worker threads or `Atomics.wait`. This is what lets
  synchronous hosts such as ESLint's parser and rule APIs use the compiler at
  all.
- **Batch requests with pagination.** `BatchRequestsParams` carries
  `Requests`, `ContinuationToken` and `MaxResponseBytesPerPage`, so N calls
  cross the boundary once and a large response pages rather than blows memory.
- **Array overloads on the hot methods.** `getTypeAtLocation` and
  `getSymbolAtLocation` each accept `readonly Node[]` and return an array.
  Bulk querying is in the method shape, not only the transport.

Module resolution is exposed too, via `getResolvedModule` and
`getResolvedModuleFromModuleSpecifier`, returning `resolvedFileName`,
`extension`, `packageId` and `isExternalLibraryImport` — and can be overridden:
`createModuleResolver` accepts static mappings and a resolution callback, which
change what the compiler analyses but not what it emits.

Two layers matter for build tools:

- **The Build Orchestrator** — `createBuildOrchestrator(tsconfigPaths, options)`
  with `build`, `buildReferences` and `clean` — is `tsc -b` behind the API. In
  7.1 it is `@internal`: present at runtime, absent from the published
  declarations, and explicitly not stable. It
  builds from **tsconfig paths**, writes output through the filesystem layer
  rather than returning it over IPC, has watch disabled, and lets a caller
  override only eight options (`incremental`, `declaration`, `declarationMap`,
  `emitDeclarationOnly`, `sourceMap`, `inlineSourceMap`, `traceResolution`,
  `assumeChangesOnlyAffectDirectDependencies`) — not `outDir`, `rootDir` or
  `noCheck`.
- **The filesystem layer** is per-operation: each of `readFile`, `writeFile`,
  `fileExists`, `realpath` and the rest takes a callback or a sentinel
  (`serverFS.useOS`, `noop`, `error`). A `writeFile` callback alone is enough
  to receive a build's output in memory with nothing written to disk.

### Emit is exposed, as text

```
emit                 emitToString
getJavaScriptEmit    getDeclarationEmit
printNode            printFile
transpileModule      transpileDeclaration
```

The distinction that governs everything below: **you can ask the API for emit;
you cannot hook the API's emit.** Output can be requested, and a tree you built
yourself can be printed, but nothing injects a transformer into the compiler's
own emit pipeline.

`getJavaScriptEmit` and `getDeclarationEmit` are **the same handler** with an
`EmitOnly` discriminator, and both return:

```go
type EmitOutputFile struct {
    FileName       string  `json:"fileName"`
    Text           string  `json:"text"`
    SourceFileName *string `json:"sourceFileName,omitempty"`
}
```

Text, not an AST — which is to say, the string you would get by running the
compiler. Everything *around* that read, however, is in place:

- **`printNode` takes `Data string // base64-encoded binary AST data`** with no
  JS/declaration discriminator, and `printFile` sends a whole encoded
  `SourceFile` through it. The decoder reconstructs source-file metadata —
  `IsDeclarationFile`, `languageVariant`, `scriptKind` — so declaration files
  round-trip specifically.
- **A full node factory, client-side.** `packages/typescript/src/ast/` carries a
  6,000-line generated `factory.generated.ts`, a visitor, and `clone`, all
  published from the `typescript` package as `typescript/ast`,
  `typescript/ast/factory`, `typescript/ast/visitor`, `typescript/ast/clone`.
  The factory belongs on the client by design: nodes are built in JS, encoded,
  and shipped, so it was never going to be a protocol method.
- **Emit metadata on the way in.** `PrintNodeParams` carries per-node emit
  flags and synthetic comments (`EmitNodes`) and references from rebuilt nodes
  back to the parsed nodes they came from (`OriginalFiles`, `OriginalNodes`),
  so the printer can find their source comments.
- **`createSourceFile` / `createSourceFileFromFile`** parse text into an AST,
  returned as a `RetainedSourceFile` lease: the tree is `.sourceFile`, and the
  lease is disposed when the remote copy is no longer needed.

The consequence is that a transformer can be assembled **today**, without
upstream adding anything: `getDeclarationEmit` → `createSourceFile` on the
returned text → visit and rebuild with the factory → `printFile`. What is
missing is not the toolkit but the *direct* emit-AST read.

**Measured, not assumed** — re-measured on the published
`typescript@7.1.2`. Round-tripping a JSDoc-heavy `.d.ts` through
`createSourceFile` → `printFile`:

- **Comments survive re-parse intact** — `@param`, `@returns`, `@throws`,
  `{@link}`, fenced code samples, `@deprecated`, and trailing line comments all
  come back verbatim. Re-parsing does *not* mangle documentation, so a fidelity
  argument resting on JSDoc loss does not hold.
- **Vertical formatting does not.** Every blank line between declarations is
  dropped, and some types are reflowed (a tuple in a type argument explodes
  across lines). For a published `.d.ts` that is a real readability regression,
  though a cosmetic one.
- `preserveSourceNewlines: true` makes it worse rather than better: it does not
  restore the blank lines, it emits the leading comment block twice, and it
  runs consecutive statements together on one line
  (`export declare const a: number;export declare const b: string;`).
- **Rebuilding a file costs nothing beyond that.** `updateSourceFile` with the
  file's own statements, then `printFile`, gives the same text as printing the
  parsed file directly, for `.ts` and `.d.ts`, line comments and JSDoc alike.

The durable difference is narrow: **tsc-p transforms inside the pipeline
before the declaration printer runs**, so it never reconstructs a tree from
text and its output for untouched declarations is byte-identical to unpatched
upstream — which the nightly canary verifies continuously. Formatting, not
documentation, is what the round trip costs.

### Content mappers (shipped)

Foreign file types — `.vue`, `.svelte`, `.astro`, `.mdx` — register a mapper
package in `tsconfig.json`:

```jsonc
{
  "contentMappers": [
    { "package": "vue-ts-mapper", "extensions": [".vue"], "options": {} }
  ]
}
```

A registration can also narrow itself to an `include` glob, and `extension`
defaults from the mapper package's manifest.

Four properties define the design, and each is deliberate:

- **A root-level key**, alongside `references`/`files`/`include` — extensibility
  as project structure, not a compiler knob. It inherits through `extends`.
- **Text in, text out.** `TransformParams{FileName, Content string}` →
  `MappedOutput{Text, Extension, Mappings}`. A preprocessor, not a transformer;
  no AST crosses the wire.
- **Built-in extensions are barred.** Anything in
  `AllSupportedExtensionsWithJson` — `.ts .tsx .js .jsx .mts .cts .mjs .cjs
  .json` and the `.d.*` variants — is rejected with a dedicated diagnostic. A mapper can never
  preprocess ordinary TypeScript.
- **Execution is gated command-line-only.** `runExternalCode` is
  `IsCommandLineOnly: true` and is refused in response files too
  ([#65906](https://github.com/microsoft/TypeScript/pull/65906)), so a
  checked-in file can never authorise code execution. Without it the
  configuration still parses; the first mapped file the compiler loads
  reports that mappers need the flag, and mapped files load empty.

Here the compiler is the parent: it spawns each mapper's `exec` (typically
`["node", "./dist/mapper.js"]`) as a long-lived JSON-RPC child, one per mapper
identity, deduplicated by resolved name and version. So **Go parent, Node
children** — the inverse of the API, and the two nest: a Vite build with a Vue
mapper and an API-driven transformer runs Node → Go → Node.

## What is planned but absent

[Section 3C of the API roadmap](https://github.com/microsoft/TypeScript/issues/63875)
describes custom transformers as:

> fetching the JS emit as a SourceFile (AST), running custom transformations
> client-side, and sending the transformed AST back to the server for final
> emit (basically `printNode`) … may be missing a lot of emit-node metadata
> required to do proper comment preservation and formatting.
>
> *Needed by: Angular, Google, ts-loader — Cost: 2 dev-weeks (less for MVP)*

That text never changed, and the roadmap carrying it was closed as completed
on 2026-10-09 with the item undone. Its successor, the API status issue, does
not mention transformers.

The round trip decomposes into three parts, only one of which is missing:

| Step | Status |
|---|---|
| Read emit as an AST | **Absent** — returns text |
| Transform client-side | Free, it is JS |
| Write back via `printNode` | Present, generic over node kind, with emit flags and synthetic comments |

Because the missing piece is kind-agnostic, declarations are not gated behind
JS: if the AST-returning read lands, it very likely lands for both. Two
problems make that harder than the estimate suggests, and neither has a
published design:

- **Emit-node metadata.** The write side now carries emit flags and synthetic
  comments; a read would have to return them too, or comment placement is
  lost. For `.js` that is cosmetic. For `.d.ts`, JSDoc *is* the product — it is
  what consumers read on hover.
- **`declarationMap` becomes ill-defined.** Once a client rewrites the
  declaration AST, output positions correspond to nothing the checker saw.
  Composing maps for *content-mapped* inputs — the easy case, with an explicit
  span map to compose — took a full issue and PR ([#63880](https://github.com/microsoft/TypeScript/issues/63880)
  → #63936). Post-hoc AST rewriting has no span map to compose against.

`compilerOptions.plugins` is not a route to any of this. In TS 5 it meant TS
Server **language-service** plugins — editor-only, never affecting `tsc`
output — and its successor is an architecture, not a config key: VS Code
extensions installing middleware on the native language server's responses
([#64583](https://github.com/microsoft/TypeScript/pull/64583)), now that the
compiler serves LSP itself (`tsc --lsp`) rather than through tsserver's bespoke
protocol. The field is parsed into `CompilerOptions.Plugins` — names only,
merged across `extends` like any other option — so that tools can tell users
their plugins will not run. Upstream's position, in reply to
[#63975](https://github.com/microsoft/TypeScript/issues/63975) (plugins not
inherited through `extends`): *"We don't even support plugins?"* — the issue
sits in the Backlog as a documentation task.

## The build shapes

Extension points differ per shape, and `.d.ts` is the axis everything turns on.

| # | Shape | `.js` from | `.d.ts` from | Extension point |
|---|---|---|---|---|
| 1a | `tsc` emits both | tsc | tsc | none |
| 1b | Patched `tsc` (ts-patch) | patched tsc | patched tsc | **dead in TS7** |
| 2 | `tsc --noEmit` + bundler | bundler | separate step | bundler plugin |
| 3 | `tsc --noEmit` + native `.ts` runtime | runtime strips | none | **none** |
| 4 | Foreign sources (`.vue`, `.astro`) | framework tooling | framework tooling | `contentMappers` |
| 5 | Compiler wrapper (ttsc, tsc-p, vue-tsc) | wrapper | wrapper | compiled-in |

Shape 4 used to *require* shape 5 — `vue-tsc`, `svelte-check` and
`astro-check` exist because there was no other way. Content mappers plus
auxiliary language servers are upstream deliberately absorbing that wrapper
ecosystem. They did so for the foreign-file lineage and not for the
transformer lineage, which is a choice rather than a backlog.

Shape 3 is structurally hostile to all transformation — there is no build step
to host one — and it is the fastest-growing shape.

## The surrounding trend

`isolatedModules` → `verbatimModuleSyntax` → `erasableSyntaxOnly` → Node, Bun
and Deno running `.ts` directly all push one direction: **TypeScript as pure
annotation with zero runtime consequence.** The transformer ecosystem is built
on the opposite premise — that types can have runtime effects. The industry is
walking away from that, and TS7 is a symptom rather than a cause.

`isolatedDeclarations` extends the same trend to declaration emit: with
explicit annotations at every export boundary, `.d.ts` can be derived per-file
without inference, which lets oxc generate declarations in Rust with no
TypeScript in the process at all. `rolldown-plugin-dts` lists `typescript` as
an *optional* peer dependency for exactly this reason.

This is the most dangerous pressure on tsc-p, because unlike upstream or a
competing wrapper it does not leave a compiler in the pipeline for tsc-p to
*be*. Its counterweight is the annotation cost, which most codebases have not
paid.

## The competitive set

**[ttsc](https://ttsc.dev)** is the direct peer: a standalone binary built on
typescript-go, plugins compiled into it, shipping `ttsc`, `ttsx`,
`ttscserver` and `@ttsc/unplugin` — one per entry point, because the API only
serves the bundler one. It takes plugin *source*, bundles a Go toolchain, and
compiles plugins into `node_modules/.cache` on first run. That is open-ended
where tsc-p is closed, at the cost of reintroducing build-time execution of
third-party code — the property `runExternalCode` exists to gate.

**`tsc-alias` and api-extractor** are the incumbents that actually matter for
adoption. They post-process declaration *text*: fragile, type-unaware, a
separate step — and good enough for most teams, with years of adoption. Correct
because it is inside the compiler is an argument against tools that already
work. api-extractor in particular is being ported to the 7.1 API with
upstream's direct help — #64439 added AST helpers for it by name — so the
incumbent for release-tag declaration trimming will have a TypeScript 7 path.

**Declaration bundling** (rollup-plugin-dts, rolldown-plugin-dts) inlines
internal imports, so alias specifiers disappear rather than needing rewriting.
Path rewriting is therefore a shape-1a concern, not a shape-2 one.

## Two scenarios

**If the AST-returning read lands.** The capability argument goes: JS-authored
declaration transformers become possible, and a wrapper that drives them
follows. What survives is narrower and partly *strengthened*:

- **Trust strengthens.** A JS plugin ecosystem means npm-resolved code
  executing at build time, per project. tsc-p's refusal becomes more
  distinctive, not less.
- **Fidelity is a formatting argument, not a documentation one.** Measured
  above: comments survive a re-parse, blank lines and some type layout do not.
  Worth stating precisely rather than overselling.
- **Delivery is unchanged.** It remains an API; `tsc` gets no hook. Anyone
  wanting "run a compiler, get transformed output" still needs a wrapper.
- **Performance stops being the declaration-side pitch.** Declaration ASTs are
  signatures without bodies — small. The round trip that would be brutal for a
  large implementation file is cheap for its `.d.ts`.

**If it does not land.** The risk is not upstream. It is ttsc adding a
declaration hook, `tsc-alias` and api-extractor remaining good enough, and
`isolatedDeclarations` removing `tsc` from declaration generation entirely.
This scenario's failure mode is a defensible position with no demand.

Both call for the same investment — trust model, declaration fidelity,
single-pass — and for keeping plugin *semantics* separable from the fork.
Semantics port to another host; a fork does not.

## Where tsc-p sits

The durable position is not "we can transform declarations and they cannot".
It is:

> **tsc-p is the only tool where the compiler you invoke is the thing that
> transforms** — config-declared, in-process, `.d.ts`-capable, with no
> `runExternalCode`, no child processes, and no npm-resolved code executing at
> build time.

Concretely that serves **unbundled library authors who need declaration-level
API control and will not run third-party code at build time**. Small, real,
and unserved elsewhere.

It degrades whenever tsc-p is one stage in someone else's pipeline: a
downstream bundler resolves aliases, inlines declarations, and re-emits, so
anything tsc-p *rewrites* gets redone. Only what it *subtracts* survives — a
useful filter for evaluating plugin ideas. For bundler users the coherent
integration is therefore declaration-only: tsc-p produces the declarations and
the bundler keeps JavaScript. That no longer requires a subprocess and a
scratch directory — a bundler plugin can drive tsc-p through upstream's own
build API and receive transformed declarations in memory (next section).

App developers on shapes 2 and 3 get nothing, and that is most bundler users by
headcount.

### tsc-p as an API server: builds yes, programs no

The binary accepts `--api` and `--lsp` like any upstream build, so
`new API({ tsserverPath: ".../tsc-p" })` works and `tsc-p --lsp` serves an
editor. Whether tsc-p's plugins apply depends entirely on the route.

Measured on `typescript@7.1.2` against a tsc-p built from upstream's 7.1.2 —
same binary, same tsconfig, a `@bouncer remove`d export:

| Route | Plugin applied? |
|---|---|
| CLI (`tsc-p -p tsconfig.json`) | yes |
| API Build Orchestrator (`createBuildOrchestrator([tsconfigPath]).build()`) | **yes** |
| API `createProgram(rootFiles, compilerOptions)` → `emit` or `emitToString` | no |
| Language service | no — it never emits |

tsc-p's plugins read their configuration — names *and* options such as
`alias`, `define` and `rules` — from the raw tsconfig. Every route that starts
from a tsconfig **path** carries it; `createProgram` receives only a structured
`CompilerOptions`, whose `Plugins` field keeps names and nothing else.

**The orchestrator route works, on an API upstream has not made public.** With a `writeFile`
callback on the filesystem layer, a build through tsc-p hands back the
transformed `.js` and `.d.ts` in memory and writes nothing to disk:

```js
const api = new API({ tsserverPath: tscpBinary, cwd, fs: {
  writeFile: (path, content) => outputs.set(path, content),
  readFile: serverFS.useOS, fileExists: serverFS.useOS, /* …the rest useOS */
}});
api.createBuildOrchestrator([tsconfigPath], { cwd }).build();
```

That is the declaration step a bundler plugin needs — no subprocess, no
scratch directory, no reimplementation. But in 7.1 the orchestrator is
`@internal` and its stabilisation is deferred, so nothing third-party will be
built on it yet: the tools porting to 7.1 today use `createProgram` and
`emitToString` (ts-loader v10 does), which gets upstream's emit. Treat this
channel as proven but closed until the build API is published; until then the
CLI remains the only supported way to run tsc-p's plugins.

Whichever route, pair the client with a server of the same minor. The
protocol may change between minors, so `typescript@7.1` should drive a tsc-p
built on upstream's 7.1 release line, not `dev`'s 7.2 development build.

**The `createProgram` route is a decision, not a blocker.** The options
`api.parseConfigFile(tsconfigPath)` returns carry `plugins` (names) and
`configFilePath`, so tsc-p could activate plugins there too: by name with default options, or by re-reading the raw
tsconfig. The surprise objection is weaker than it looks — the plugin list sits
in the very options object the caller handed over — but option-less activation
only suits plugins whose defaults are useful (`bouncer`, `path`, `pure`), not
`paris` or `graph`, and re-reading a file the caller did not pass is a side
channel. Not done; worth revisiting only if a real tool needs it.

### The editor/build divergence, and the gap it exposes

Because plugins are emit-only, the editor shows source truth while the build
ships something else: a `@bouncer remove`d symbol still autocompletes, and a
`paris` branch that will be eliminated still typechecks. For paris that is
correct — you want the disabled branch checked. For bouncer there is a real
hole, already named in its own documentation: removing or un-exporting a name
that another file imports produces a clean editor, a clean typecheck, and a
broken artifact.

The fix belongs in the build, not the editor. `graph` already collects
resolved edges *and the specific named bindings each import reaches for*, and
already reports rule violations as ordinary build diagnostics — so
cross-checking those against what bouncer removed fails the compile before a
broken package can be produced. No editor integration, and no pre-commit hook:
hooks are bypassable, skip CI by default, and would re-parse a program the
compiler already has in memory.

The editor side now has an optional complement. LSP middleware
([#64583](https://github.com/microsoft/TypeScript/pull/64583)) lets a VS Code
extension filter and rewrite completion and hover responses, so a small
extension could mark `@bouncer remove`d symbols where they are offered. That
improves feedback; the build-side check is still what guarantees the artifact.

## Portability roadmap

None of the plugins needs the *type checker*. Being inside the compiler buys
module resolution, declaration emit, and a free AST walk. That makes the Go
implementation a delivery choice rather than a technical necessity, and makes
porting the specs feasible.

| Plugin | Needs | Portable off tsc? |
|---|---|---|
| `paris` | Import-binding resolution | **Yes** |
| `pure` | Syntax only | **Yes** |
| `bouncer` | Syntax to decide; declaration emit to apply | JS half only — unsafe, see below |
| `pathrewrite` | Module resolution | Yes, but redundant downstream of a bundler |
| `graph` | Module resolution + an AST walk | Yes — `getResolvedModule` makes a standalone tool plausible |

One JS implementation through `unplugin` reaches Vite, webpack, Rollup,
rolldown, esbuild, Rspack, Farm and Bun; the Rust-core bundlers expose
JS plugin APIs. swc is the exception (Wasm plugins compiled from Rust), and is
not worth a third implementation until someone asks.

Ordered:

1. **Conformance fixtures first.** Tag grammar, edge cases, expected output and
   expected diagnostics, as fixtures any host must pass. Two implementations of
   README prose drift silently; this is what makes it a spec instead of two
   similar tools, and it is cheap now and expensive later.
2. **`@conmoong/paris` as an unplugin.** The only plugin that escapes the
   library-author ceiling — conditional compilation is an app concern, and the
   incumbent (`define`, `DefinePlugin`, `@rollup/plugin-replace`) is untyped
   string substitution with a deserved reputation for replacing text inside
   strings. "Typed, checked, loud `define`" addresses the largest segment in
   the ecosystem.
3. **`@conmoong/pure` as an unplugin** *(optional)*. `/*#__PURE__*/` exists
   solely for bundlers, so that is its natural home, and it is small enough to
   rehearse the spec machinery. Modest market impact; skip it to go straight at
   paris.
4. **`bouncer` × TSDoc interop.** `@bouncer release public|beta|internal`
   already parallels TSDoc's `@public`/`@beta`/`@internal` and api-extractor's
   trimmed rollups. Interoperating widens bouncer *within* the market where it
   is correct — and api-extractor's TypeScript 7 port makes it the comparison
   every evaluator will run.

**Not bouncer as a bundler plugin.** A bundler plugin sees JS only; if it
strips an export while `.d.ts` comes from a separate `tsc` or oxc pass, the two
outputs disagree silently and consumers get a declared export with nothing
behind it at runtime. Bouncer is only correct where one tool owns both outputs.

## What to watch

| Signal | Why it matters |
|---|---|
| `EmitOutputFile` gaining a node handle instead of `Text string` | **The single earliest indicator.** The round trip is blocked on this one change, and it is kind-agnostic — a one-line diff in `tsc/internal/api/proto.go`. Still `Text` in 7.1.2 and on `main` (`fa381208a3`); the write side gained emit flags and synthetic comments instead |
| A wrapper building JS-authored transformers on `typescript/ast/*` | The prefix is gone, so the factory, visitor and printer are now a supported surface, and 7.1 fixed the printer bugs that corrupted a round trip. Upstream will not assemble them into a transformer host; someone else can — ttsc most plausibly |
| The build orchestrator losing `@internal` | The only API route that runs tsc-p's plugins. Published, it becomes a real channel to bundler users; until then it is a curiosity |
| Any reappearance of custom transformers on an upstream plan | 3C left the tracked list when the roadmap closed. The 7.2 iteration plan (#65969) names none, and promises more detail in January: an updated plan, or a new issue, naming them would be the first sign of their return |
| Tools reporting `compilerOptions.plugins` as unsupported | The stated purpose of parsing it. A tool that warns generically would flag every tsc-p config — worth knowing before users ask why |
| Any `declarationMap` story for client-transformed ASTs | The remaining design blocker |
| ttsc shipping a declaration plugin hook | More likely, and sooner, than upstream shipping the round trip |
| `isolatedDeclarations` adoption, and oxc-generated `.d.ts` in defaults | Removes the compiler from the pipeline entirely — the one pressure with no counterweight |
| `runExternalCode` broadening beyond content mappers | A general in-compilation plugin host |
| Upstream's `tsc` launcher falling back to its Wasm build ([#63813](https://github.com/microsoft/TypeScript/issues/63813), still open) | The build shipped in 7.1 for embedding and for WASI runtimes. A launcher fallback would make `@conmoong/tsc-p-wasi`'s fallback an upstream convention to mirror |

Related: [#63703](https://github.com/microsoft/TypeScript/issues/63703) (7.1
iteration plan, with "Stabilize API" a work item; it lists the beta for
2026-10-06 and the RC for 2026-12-01, with stable undated, and they shipped
2026-10-20, 2026-12-04 and 2026-12-17),
[#65969](https://github.com/microsoft/TypeScript/issues/65969) (the 7.2
iteration plan),
[#64397](https://github.com/microsoft/TypeScript/pull/64397) (plugins parsed,
names only, "so tools can report the incompatibility"),
[#64158](https://github.com/microsoft/TypeScript/pull/64158) (Build
Orchestrator),
[#63676](https://github.com/microsoft/TypeScript/issues/63676) (design notes
covering the emit API and content mappers),
[#516](https://github.com/microsoft/typescript-go/issues/516) (the original
transformer-plugin request, "Post-7.0"), and
[#54276](https://github.com/microsoft/TypeScript/issues/54276) (an earlier
minimal transformer proposal, closed).
