# Building and testing tsc-p

All commands run from the repository root. Prerequisites for maintainers:
Go 1.27+ (the exact version is pinned by `go.mod`) and Node 20.19+. End
users of the npm packages need neither.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run tscp:build` | Cross-compiles every target in `tsc-p/manifest.json`, including WASI |
| `npm run tscp:test:go` | Runs the Go suites of every package that holds a tsc-p change: `tsc/internal/tscp/...`, plus the packages of the upstream files tsc-p modifies (`compiler`, `execute/...`, `tsoptions/...`), so a sync merge that drops one of those edits fails a test |
| `npm run tscp:test:launcher` | Runs the launcher tests (mocha/sinon/chai) |
| `npm run tscp:package` | Assembles npm package directories and tarballs from built binaries into `built/tscp/` |
| `npm run tscp:verify-packages` | Validates package manifests and tarball contents against the manifest |
| `npm run tscp:test:bin` | Compiles and runs a real fixture through each native/WASI binary for the current platform |
| `npm run tscp:test:smoke` | Installs the packed tarballs into a clean temporary project and exercises `tsc-p` end to end, including a path-rewriting project and a bouncer project (both enabled via `compilerOptions.plugins`) whose emitted output is executed, plus a standalone install of the WASI fallback package |
| `npm run tscp:release:dry-run` | All of the above for every target including WASI; the full local release rehearsal |
| `npm run tscp:check:runners` | Checks that every GitHub runner label the workflows use (the manifest's and each literal `runs-on:`) is still in the table GitHub publishes, and names the same-OS labels to choose from when one is not (see [RELEASING.md](RELEASING.md)); needs the network, and a weekly workflow runs it too |
| `npm run tscp:check:policy` | Checks `manifest.json`'s version against the `upstream.tag` policy (see [RELEASING.md](RELEASING.md)); add `-- --check-npm` to also verify the version is unpublished |
| `npm run tscp:port -- --onto upstream/release-7.1` | Regenerates the `release-candidate` branch: upstream's release lane + the tsc-p patch (see [UPSTREAM-SYNC.md](UPSTREAM-SYNC.md)); `--dry-run` inspects the patch shape without touching branches |

Calling a script directly (e.g. `node tsc-p/scripts/build.mjs`) works
identically to its `npm run` equivalent.

Builds are reproducible: `CGO_ENABLED=0`, `-trimpath`, `-ldflags="-s -w"`,
no embedded timestamps. The binary is self-contained because the TypeScript
standard libraries under `tsc/internal/bundled/libs/` are embedded via
`go:embed`.

## Layout

```
tsc-p/
    manifest.json         single source of truth: version, upstream pin and release lane, targets
    packages/tsc-p/        the published tsc-p launcher package (bin + lib)
    packages/tsc-p-wasi/   the published @conmoong/tsc-p-wasi fallback package template (bin + lib)
    scripts/               plain-Node build/package/verify/smoke/publish scripts
    test/                  launcher unit and execution tests (mocha/sinon/chai)
    docs/                  this documentation
tsc/internal/tscp/        all tsc-p compiler-side Go code (hooks + plugins)
built/tscp/                build outputs (never committed)
```

## How the npm distribution works

The root package `@conmoong/tsc-p` contains no binaries. It lists one
package per platform under `optionalDependencies` with **exact** versions;
npm installs only the one whose `os`/`cpu` fields match. The launcher
(`bin/tsc-p`) finds that package in the `node_modules` directories above
itself (through Yarn Plug'n'Play's resolution when that is active), takes
`tsc-p-<platform>-<arch>[.exe]` from the package's root, and executes it
with all arguments, inheriting the environment and stdio and propagating
the exit status (via `process.execve` where available, `execFileSync`
otherwise).

The lookup (`lib/findPackage.js`) follows the upstream `typescript`
launcher's rules, so it cannot be steered to a package another user
planted: on Windows it never consults a `node_modules` directly under a
drive or share root (`C:\node_modules`, which any user can create) unless
the launcher itself is installed there, and on POSIX it refuses to execute
or import a file unless root, the owner of the launcher's `package.json`, or
the current user owns it and every directory between it and the
launcher.

Each platform package also declares its own uniquely-named bin entry
(`tsc-p-<platform>-<arch>`, e.g. `tsc-p-darwin-arm64`) pointing at that same root
executable, and carries the full `lib.*.d.ts` standard-library set from
the same source revision, plus LICENSE and NOTICE.txt. This means a user
who already knows their own platform can skip the root package and
resolution entirely: `npm install @conmoong/tsc-p-<platform>-<arch>` then
`npx tsc-p-<platform>-<arch>` execs the native binary directly, no JS involved.

Installing with `--omit=optional` or equivalent is unsupported and produces
a clear error at run time.

### The WASI fallback

A single universal build (`GOOS=wasip1 GOARCH=wasm`, `tsc-p/manifest.json`'s
`wasi` block) is published as `@conmoong/tsc-p-wasi` — **not** listed in the
root's `optionalDependencies`, so it is never installed automatically;
adding it is an explicit, separate step. When the current platform has no
native target, `getExePath.js` throws a distinguishable
`UnsupportedPlatformError`; `main.js` catches specifically that (never any
other `getExePath` failure — a missing platform package on a *supported*
platform is a real installation problem, not something to paper over) and
looks for `@conmoong/tsc-p-wasi` exactly as it looks for a platform
package, ownership check included, before importing any of its code. If
found, it runs the `.wasm` binary in-process via Node's built-in
`node:wasi` (`getWasiFallback.js` + the WASI package's own `lib/run.mjs`) —
no external WASI runtime needed. `preopens: {"/": "/"}` mirrors the host
filesystem, matching a native binary's own access. Windows is excluded:
every Windows target tsc-p supports has a native package, and Node's WASI
implementation cannot list directories there (see `lib/run.mjs`).

Upstream builds TypeScript for `wasip1` too, as the experimental
`@typescript/typescript-wasip1-wasm` package in 7.1. That build embeds the
compiler in a host — browsers, VS Code for the web, the `typescript/wasm`
API entry point — or runs under a standalone WASI runtime; upstream's
`tsc` launcher never falls back to it. It is also upstream's compiler, with
none of tsc-p's plugins, so it cannot stand in for `@conmoong/tsc-p-wasi`.
What tsc-p gains from it is upstream maintaining the `wasip1` port of the
compiler sources (`tsc/cmd/tsc/platform_wasip1.go`,
`tsc/internal/vfs/osvfs/ospath_wasip1.go`), which tsc-p's own build
compiles.

One non-obvious fix worth knowing before touching this: WASI preview1 has
no real `getcwd()` syscall, so the compiler's `wasip1` build takes its
working directory from the `PWD` environment variable it's handed
(`tsc/cmd/tsc/platform_wasip1.go`), not from any actual syscall. A parent process that sets a child's working directory via an
API (e.g. Node's `child_process` `cwd` option) changes the real OS-level
cwd but does **not** update an already-inherited `PWD` string — so
`lib/run.mjs` explicitly overrides `PWD: process.cwd()` rather than
passing `process.env` through unchanged. Skipping this silently breaks
every relative path (tsconfig lookups included) for any caller that isn't
a real shell that just `cd`-ed.

## Testing philosophy

- Go integration tests (`tsc/internal/tscp/emit_test.go`) run the real emit
  pipeline with a minimal test plugin and prove hook ordering (script
  before module lowering, declaration after declaration generation),
  source-map/comment preservation, plugin composition, and byte-parity
  with upstream when no plugin is registered.
- Launcher tests cover platform mapping, unsupported-platform and
  missing-package errors, the package lookup (npm and pnpm install
  layouts, a Windows drive root, Yarn Plug'n'Play) and its ownership
  checks, argument fidelity (including spaces), exit-code propagation, and
  environment and stdio inheritance.
- `verify-packages` checks versions, `optionalDependencies`, `os`/`cpu`,
  and full tarball contents against an allowlist.
- `smoke` and `bintest` compile and execute real fixtures; nothing is
  declared working on exit code alone.
