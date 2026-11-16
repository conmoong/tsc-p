# Lane overrides: `release-7.1`

Patches applied by `tsc-p/scripts/portPatch.mjs` **after** the main patch, when
porting onto upstream's `release-7.1` line.

They exist for the narrow case where a tsc-p change cannot be expressed as one
diff that applies to both upstream lanes, because the surrounding upstream code
differs between `main` and the release branch. The file is then excluded from
the main patch for this lane (see `LANE_EXCLUDES` in `portPatch.mjs`) and
supplied here instead, written against the release line's own context.

These live in `dev` deliberately: the `release-candidate` branch is derived and
force-rebuilt on every port, so anything fixed there directly is destroyed on
the next run. Fixes must land here to survive.

All three have the same cause: `release-7.1` was cut from `main` at the beta
(`v7.1-beta`), and `main` has moved on since. Each becomes unnecessary once
upstream merges `main` into `release-7.1` again (expected at the RC). At that
point, delete the patch, drop its `LANE_EXCLUDES` entries, and re-run the port.
If it applies cleanly, the overlay is gone for good.

| Patch | Why |
|---|---|
| `0001-gitattributes-line-endings.patch` | tsc-p's `merge=ours` block for `.gitattributes`. It is appended right after upstream's line-ending rules, which `main` rewrote after the beta (`* text=auto eol=lf`, `tsc/testdata/** -text`), so the `main` diff's context does not match. |
| `0002-inherit-plugins-across-extends.patch` | The `compilerOptions.plugins`/`extends` fix in `tsconfigparsing.go`, plus its test. On `main` the `plugins` field sits among `contentMappers` fields the beta does not have, and the test uses `NewDefaultParseConfigHost`, which the beta does not have either; the beta passes the FS directly. The fix itself is permanent: it was reported upstream ([microsoft/TypeScript#63975](https://github.com/microsoft/TypeScript/issues/63975)) and declined. |
| `0003-emit-test-harness-api.patch` | The `internal/tscp` emit-test harness. On `main`, `compiler.NewProgram` takes a `context.Context` and returns an error; on the beta it does neither. Only the tests are affected: the plugins compile unchanged on both lanes. |
