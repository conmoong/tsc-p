# Upstream synchronisation

tsc-p tracks stable releases of
[microsoft/TypeScript](https://github.com/microsoft/TypeScript)'s `tsc/`
native compiler. The fork is minimal by construction: it modifies a short,
fixed list of upstream files (AGENTS.md has the table, and `portPatch.mjs`
enforces it), so syncs are normally conflict-free.

## Branch model

tsc-p runs **two lanes**, because upstream does. Upstream's `main` is the next
minor's development line, and its stable tags live only on per-minor release
branches (`release-7.0`, `release-7.1`, ...) that periodically merge `main`
and are then tagged. Those tags are therefore *not* ancestors of `main`: no
amount of merging `main` will ever reach one. The two lanes follow directly
from that topology.

tsc-p's release lane follows one upstream release branch, `release-7.1`
(`upstream.releaseBranch` in `tsc-p/manifest.json`, which the
release-candidate workflow and the release watch both read). Upstream's
internal APIs differ between minors, and `dev`'s plugin code compiles only
against the newest, so older minors are frozen rather than maintained: the
last 7.0-compatible tree is `dev` at `887f3a9abf4`, and nothing is ported to
`release-7.0`. Moving to the next minor means changing `upstream.releaseBranch`
once its release branch exists.

| Branch | Role |
|---|---|
| `dev` | **The default branch.** Upstream `main` + the tsc-p patch. All work happens here. Ships `-edge` prereleases under the npm `next` dist-tag. |
| `sync/upstream-main` | Disposable. CI-merged upstream `main`, the head of the nightly sync PR. Force-pushed nightly. |
| `release-candidate` | Disposable. Upstream's release lane + the tsc-p patch, **regenerated** by `portPatch.mjs`. Stable releases are cut from here. Never commit fixes to it — it is force-rebuilt on every port. |

There is deliberately no pristine `main` mirror: nothing in the tooling needs
one (everything reads `upstream/*` remote-tracking refs directly), and a stale
mirror is worse than none.

Why continuous tracking of `main` rather than following the release branch:
conflicts are cheap taken in small daily deltas and expensive taken in one big
batch. Upstream's release branch sat still for six weeks and then absorbed
`main` in one jump; tracking `main` means every conflict is small and fresh.

## Version/tag policy

`tsc-p/manifest.json`'s `upstream.tag` records the stable release tag tsc-p
tracks on `upstream.repository`, or `null` when no such tag exists yet and
tsc-p is instead tracking a specific commit on upstream's `main`. The rule,
enforced in both directions by `tsc-p/scripts/checkReleasePolicy.mjs`:

| `upstream.tag` | `.version` | npm dist-tag |
|---|---|---|
| `null` | **must** carry a prerelease suffix | `next` |
| a real tag | **must not** carry one | `latest` |

Prerelease suffixes are date-stamped by convention — `0.3.0-edge.20261116` —
so each edge build gets a unique version (npm never allows republishing one)
and they sort correctly ahead of the eventual `0.3.0`. This is a convention,
not something the tooling generates: set `.version` by hand.

Run it any time, not just at release:

```sh
npm run tscp:check:policy
```

The TypeScript version tsc-p reports (`tsc-p --version`) is never pinned: it
is upstream's own, from `tsc/internal/core/version.go` in the tree being
built. `dev` reports upstream `main`'s development version (`7.2.0-dev`), and
the release lane reports its release branch's (`7.1.2` at upstream's stable
tag). The smoke tests and release notes read it from the same file. A
pin would conflict with upstream on every version bump and misreport
whichever lane it was not written for.

## Syncing to a new stable release

Triggered by the weekly watch workflow opening an "Upstream TypeScript
X.Y.Z released" issue, or manually. `dev` keeps following `main` as usual;
the stable release is cut from the release lane:

```sh
git config merge.ours.driver true          # one-time per clone
git remote add upstream https://github.com/microsoft/TypeScript  # one-time
git fetch --no-tags upstream release-X.Y main
git fetch --no-tags upstream tag vX.Y.Z

npm run tscp:port -- --onto vX.Y.Z --lane release-X.Y --from dev
```

Porting onto the tag, rather than the branch, pins the release to exactly
that upstream release even if the branch has moved on since; `--lane` names
the release branch so the lane's exclusions and overlays still apply. The
port records the tag in `upstream.tag` (only a stable `vX.Y.Z` tag counts)
and leaves you on `release-candidate`. `git checkout dev` afterwards.

Then:

1. If the port reports conflicts, fix them in `dev`, or in an overlay under
   `tsc-p/patches/release-X.Y/` when the conflict exists only on that lane
   (see [The release lane](#the-release-lane)). Never on
   `release-candidate`.
2. Review upstream release notes, plus packaging deltas:
   `git diff <old-ref>..<new-ref> -- packages/typescript Herebyfile.mjs tsc/go.mod`.
   Mirror anything relevant (new platform targets, Node engine changes) in
   `tsc-p/manifest.json` and the launcher.
3. Run everything on the candidate: `npm run tscp:release:dry-run`.
4. Re-run the byte-parity check against a pristine binary built from the
   bare upstream ref (the nightly canary does the same automatically
   against upstream main).
5. Set `version` in the candidate's manifest per the policy above and
   commit it on the candidate: that commit is the release. The port stamps
   `upstream.tag` and `upstream.commit` itself, so a real tag now requires
   dropping the prerelease suffix.
6. Release per [RELEASING.md](RELEASING.md) by tagging that commit with
   tsc-p's own version and pushing only the tag. The tag keeps the commit
   alive after `release-candidate` is next regenerated, so the branch itself
   need not be pushed. On `dev`, update `goVersion` if `tsc/go.mod` changed.

Upstream's API and extensibility direction — and what it means for this fork —
is tracked separately in
[UPSTREAM-API-OUTLOOK.md](UPSTREAM-API-OUTLOOK.md).

## Automation

Three scheduled workflows keep human intervention minimal. None of them
publishes anything, and none writes to `dev`: every change reaches `dev`
through a pull request you merge.

- **Nightly canary** (`tsc-p-nightly.yml`, ~00:30 AEST): merges `dev` onto the
  latest upstream `main` in a throwaway branch, builds, runs all tsc-p test
  suites, byte-compares emit output against a pristine upstream build, and
  uploads nightly binaries (7-day retention). When the merge is clean it also
  pushes `sync/upstream-main` and opens (or updates) a PR into `dev` — the
  merge is done **in CI**, because `.gitattributes`'s `merge=ours` rules for
  `README.md` and the identity docs need `git config merge.ours.driver true`,
  which GitHub's merge button does not have. On failure it opens or updates a
  single issue labelled `nightly-canary`, closing it again once green.
- **Release candidate** (`tsc-p-release-candidate.yml`, daily ~02:00 AEST):
  regenerates `release-candidate` as upstream's release lane + the tsc-p
  patch, then builds and tests it. Skips silently when neither input moved —
  it compares the current `upstream/<releaseBranch>` and `dev` SHAs against
  the `Upstream-Sha:`/`Dev-Sha:` trailers recorded in the previous
  candidate's own commit message, so there is no external state to keep.
  Reports via an issue labelled `release-candidate` when the port stops
  applying or the candidate stops building. It does not check the release
  policy: the candidate carries `dev`'s prerelease version until a release
  author sets the stable one, so the release workflow enforces it instead.
- **Upstream release watch** (`tsc-p-upstream-release-watch.yml`, Monday
  morning AEST): opens one issue labelled `upstream-release` for the newest
  upstream stable `vX.Y.Z` tag once it belongs to the release lane's minor
  (`v7.1.x` for `release-7.1`) or a later one. There is one issue per
  release, ever: a closed one is not reopened. A new tag is what makes a
  *stable* tsc-p release possible at all.
- **Runner label check** (the `runner-labels` job of the same workflow): checks
  that every GitHub runner label tsc-p's workflows use is still in the table
  GitHub publishes (`tsc-p/scripts/checkRunnerLabels.mjs`, also
  `npm run tscp:check:runners`). A retired label cancels its job within a second
  and blocks publishing, so this finds it a week at a time instead of at
  release time. It opens one issue labelled `runner-labels` per set of retired
  labels (a closed one is not reopened) and keeps the run red until the label is
  fixed; a list it cannot read also fails the run but is not reported as a
  retired label.

### `TSCP_SYNC_TOKEN`

The nightly canary and the release-candidate port both push branches that
carry upstream's `.github/workflows/` files, and `GITHUB_TOKEN` is forbidden
from creating or updating anything under that path — a platform rule against
a workflow escalating its own permissions, with no `permissions:` key that
grants it. Upstream edits its workflows often (dependabot bumps, CI
reshuffles), so this is the common case, not an edge one.

`TSCP_SYNC_TOKEN` is the repository secret that makes those pushes work: a
fine-grained personal access token scoped to this repository alone, with
**Contents: read and write** and **Workflows: read and write**. (If a
fine-grained token cannot be given Workflows access, a classic token with the
`workflow` scope does the same job with a wider blast radius.) Set it under
*Settings → Secrets and variables → Actions*.

Without it neither push is fatal: the canary still builds, tests, and
byte-compares — its real job — then warns and skips the push, leaving the
sync to `git fetch upstream && git merge upstream/main` locally. The
candidate branch likewise falls back to being regenerated with
`npm run tscp:port`.

## The release lane

`release-candidate` is a **derived artifact**, not a maintained branch. Each
port rebuilds it from scratch:

```sh
npm run tscp:port -- --onto upstream/release-7.1 --from dev
```

This means nothing diverges and conflicts never accumulate: the only question
ever asked is "does today's patch apply to today's upstream release line?".
It also means **anything you commit to that branch is destroyed on the next
run** — fixes must land in `dev`.

`portPatch.mjs` splits the patch in two. Added paths (`tsc/internal/tscp/**`,
`tsc-p/**`, …) are copied verbatim and cannot conflict textually — though they
can still fail to *compile* if they call an upstream API that differs between
lanes. The modified upstream files are asserted against an explicit allowlist
and applied with a 3-way merge; if that list ever changes, the port fails
loudly rather than silently growing the fork.

Two mechanisms handle genuine divergence between lanes:

- **Exclusions** — `LANE_EXCLUDES` in `portPatch.mjs`, keyed by lane: modified
  files left out of the main patch on that lane.
- **Overlays** — `tsc-p/patches/<lane>/*.patch`, applied after the main patch,
  supplying an excluded file's change written against that lane's own
  context, for a change whose `main`-lane diff cannot apply because the
  surrounding upstream code differs. A README there records why each exists
  and when it can be deleted.

Both are empty today: the patch applies to `release-7.1` as it is. Keep them
that way whenever possible, since every overlay is the same change expressed
twice and both copies have to be kept honest.

The ported manifest gets `upstream.tag` and `upstream.commit` stamped
automatically — they describe the ref being ported onto, and left alone would
put the wrong provenance in the release notes. `version` is deliberately not
touched: that is your call, and the policy check will reject a real tag paired
with a prerelease version, so a forgotten bump fails loudly.

### Handling a new nightly canary conflict

The `nightly-canary` issue is read-only signal — it never touches `dev` on
its own. When it reports a new conflict:

1. Reproduce it locally, the same way the workflow does:
   ```sh
   git fetch upstream main
   git checkout -b canary-repro dev
   git config merge.ours.driver true   # so .gitattributes exceptions apply, same as CI
   git merge --no-edit upstream/main
   ```
   Clean up afterwards: `git checkout dev && git branch -D canary-repro`
   (abort first with `git merge --abort` if still mid-merge — if that fails
   on an unrelated submodule path, `git reset --hard dev` on the throwaway
   branch works too).
2. Triage what kind of conflict it is:
   - **In a file tsc-p replaces wholesale** (`README.md`, the identity
     docs): add a `merge=ours` entry for it to the block at the top of
     `.gitattributes`, with a comment. Nothing of upstream's version survives in such a file, so
     keeping ours loses nothing. Verify with the reproduction steps above
     before committing.
   - **In a file tsc-p only patches** (`package.json`, `tsconfigparsing.go`,
     ...): resolve it by hand. Never add `merge=ours` here. It keeps the
     *whole* file, which silently drops every later upstream change to it,
     not just the conflicting hunk.
   - **Real conflict in code tsc-p patches** (a one-line hook in
     `tsc/internal/compiler/emitter.go`, `tsc/internal/execute/tsc/emit.go` or
     `tsconfigparsing.go`, or a compile break in `tsc/internal/tscp/` or in a
     `tscp_*.go` file from an upstream API change) — this is the canary doing
     its actual job: upstream changed something the patch touches. Don't paper
     over this with a merge driver. Resolve a hook conflict by keeping
     upstream's side and re-adding the one-line call; the logic is in the
     `tscp_*.go` file, so an upstream signature change is adapted there, in a
     file git never conflicts on. Then run `npm run tscp:test:go`: every hook is
     guarded by a test, so a call that was lost fails one.
3. For a real conflict, decide whether to fix `dev` now or defer:
   - Fix now (commit the resolution directly onto `dev`, ahead of any real
     stable-tag sync) when the upstream change is significant enough that
     waiting only lets drift compound — this is the actual value of an
     early-warning canary.
   - Defer, and just track the issue, when it's small and isolated enough
     that re-resolving now risks being wasted work if upstream touches the
     same area again before the next real sync.

Either way, the fix is always a deliberate commit to `dev` that you make
after understanding the conflict — nothing here auto-resolves into a real
branch.

## Upstream workflows on this fork

Forking copies upstream's workflow files; they are handled as follows and
must not be edited or deleted (that would create a permanent conflict
surface):

- `ci.yml` — disabled once via the repository's Actions tab ("Disable
  workflow"); this is stored as a repo setting, not in git.
- `codeql.yml` — self-guarded to `microsoft/TypeScript`; skips on forks.
- `copilot-setup-steps.yml` — `workflow_dispatch` only; never fires.

All tsc-p workflows use distinct `tsc-p-*.yml` file names that upstream
will never collide with.
