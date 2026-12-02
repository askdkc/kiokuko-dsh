# Repository verification

Goal: CI executes the same repository-owned verification contract as local development.
`npm run verify` runs the full applicable scope. `npm run verify -- --profile main`
and other profiles are explicitly partial. `npm test` remains a fast/focused entry.

Inspect `npm run verify:plan` before running. Each check declares its runner,
dependencies, required capability and required result in `scripts/verification.json`.
CI prepares environments, selects profiles and retains output. Missing required
capabilities are `prerequisite-missing`; unexpected skips, empty Node suites and
failed assertions are non-success. Platform exclusions are declared before execution
and recorded with a reason. Exclusions never imply a result on that platform.
Native fixture preparation is deferred until a selected, executable check declares
`dsh-native` in `requires` or `testCapabilities`. The `semantic` profile needs only
root dependencies (`npm ci`), not the DSH runtime fixture. Missing or invalid native
fixtures remain `prerequisite-missing` for checks that require them.

Pushes and pull requests select checks from the changed paths. A prose-only diff
runs selection and the final gate. Known application changes and their ordinary DSH unit or integration tests run representative
checks, and shared dependencies, test infrastructure or unknown changes select the
full suite. Scheduled, manual and release runs always select the full suite.
On GitHub, a `chore(release): vX.Y.Z` push to the default branch runs selection
and the final gate when the entire push changes only the matching package and
lockfile version fields. Publishing the release runs all 21 jobs.

Full GitHub CI uses 21 jobs on **Linux x64** and **macOS ARM64**. The 15 verification
jobs share two native micro-judge builds and two official DSH builds. Each platform
runs the source and packed Skill checks in one job. Linux runs semantic checks
with the unit suite and macOS runs them with runtime verification.

Every plan records the resolved official DSH `master` SHA in its identity.
DSH is built once per selected OS/architecture at that SHA. Consumers install
the frozen dependency graph, then restore the shared compiled tree; node_modules
is never transferred between runners. The receipt binds the selected plan,
upstream SHA, OS/architecture, Node/ABI, package manager, lockfile and archive
hash. A mismatch fails before restoration. The next run resolves upstream again.
Resolution failure fails the run rather than falling back to a locked fixture.
A daily GitHub run at 03:17 UTC checks upstream-only changes. Depot runs the
selected checks on Linux x64.
Linux ARM64 is not scheduled or claimed as CI coverage. Its runtime/build support
remains in the native target registry; this workflow does not produce its binary.

The required `verify` aggregate consumes `select`, `micro-judge-native`, `dsh-build` and `checks`.
Every selected lane and native artifact must be present, successful, fresh and
bound to the same selected plan and source. Failure, cancellation, a missing
selected report, an extra target or an altered artifact fails acceptance.
The CI review bundle contains exactly its selected targets; standalone native
bundle verification still requires the complete supported-target inventory.

Output defaults to a fresh OS temporary directory. Supply an empty directory
outside the repository with `--output`. `plan.json`, per-command logs, official
Node lifecycle reports, `progress.json`, `result.json` and the candidate archive
are retained. Reports identify source content, runtime, profile, contract and archive.

All package consumers run after a final clean build and pack, against the same
archive and hash. Installed smoke/host assertions remain the existing assertions.
The DSH core pack and Skill consumers use normal minimal installs, with no links
to the development node_modules. Changes during verification are `stale`; saved
results must be rechecked using `npm run verify -- --status <result.json>`.
A profile passing alone never sets `completionReady`. A stale or failed full run
must not be reported as full verification, and local results do not prove remote CI.

## Common suites and retained assertions

The inventory below is generated from the repository contract. A script check
requires a fresh check-bound completion receipt after its existing assertions;
arbitrary stdout or a successful no-op process is insufficient.

| Common check | Profiles | Runner | Required result |
| --- | --- | --- | --- |
| verification-contract | main, semantic, lisp, browser, runtime | `node --test scripts/verification-contract.test.mjs` | complete official lifecycle; at least one passing leaf; no failures, cancellation, todo or undeclared skips |
| typecheck | main | `npm run typecheck` | exit 0 |
| build | main, semantic, lisp, browser, runtime, code-provider, p0, packages-live | `npm run build` | exit 0 |
| native-unit | main | `node scripts/run-ci-native.mjs unit` | complete official lifecycle; at least one passing leaf; no failures, cancellation, todo or undeclared skips |
| native-integration | main | `node scripts/run-ci-native.mjs integration` | complete official lifecycle; at least one passing leaf; no failures, cancellation, todo or undeclared skips |
| native-e2e | main | `node scripts/run-ci-native.mjs e2e` | complete official lifecycle; at least one passing leaf; no failures, cancellation, todo or undeclared skips |
| skill-efficiency | main | `npm run test:skill-efficiency` | explicit completion receipt |
| coding-offline | main | `node --test tests/fixtures/skill-coding/offline.test.mjs` | complete official lifecycle; at least one passing leaf; no failures, cancellation, todo or undeclared skips |
| harness | main | `npm run test:harness` | explicit completion receipt |
| retrieval | main | `npm run test:evaluation` | explicit completion receipt |
| decision-evaluation | main | `npm run test:evaluation:decisions` | explicit completion receipt |
| intent-evaluation | main | `npm run test:evaluation:request-intent` | explicit completion receipt |
| answer-evaluation | main | `npm run test:evaluation:answer-review` | explicit completion receipt |
| memory-reuse-evaluation | main | `npm run test:evaluation:memory-reuse -- --mode=all` | explicit completion receipt |
| sampledb | main | `npm run test:sampledb` | explicit completion receipt |
| publint | main | `npm run publint` | exit 0 |
| prepare-reproducibility | main | `npm run verify:prepare` | explicit completion receipt |
| native-search | lisp, runtime | `node scripts/run-tests.mjs tests/dsh/integration/native-search.test.ts` | complete official lifecycle; at least one passing leaf; no failures, cancellation, todo or undeclared skips |
| laya-worker | lisp | `npm run test:laya-worker` | exit 0 |
| lisp-vendor | lisp | `npm run verify:lisp:vendor` | explicit completion receipt |
| lisp-native | lisp | `npm run test:ci:lisp` | complete official lifecycle; at least one passing leaf; no failures, cancellation, todo or undeclared skips |
| owned-native | lisp | `node scripts/run-tests.mjs tests/dsh/integration/owned-execution.test.ts tests/dsh/integration/owned-native-lifecycle.test.ts` | complete official lifecycle; at least one passing leaf; no failures, cancellation, todo or undeclared skips |
| modules | lisp | `npm run test:modules` | explicit completion receipt |
| models-web | browser | `node scripts/verify-models-web.mjs` | explicit completion receipt |
| coding-web | browser | `node scripts/verify-coding-workflow-web.mjs` | explicit completion receipt |
| shortcuts-web | browser | `node scripts/verify-shortcuts-web.mjs` | explicit completion receipt |
| lisp-approval-web | browser | `node scripts/verify-lisp-approval-web.mjs` | explicit completion receipt |
| lisp-plan-web | browser | `node scripts/verify-lisp-plan-web.mjs` | explicit completion receipt |
| pack-check | main, lisp | `node scripts/pack-check.mjs` | explicit completion receipt |
| skill-delivery | main, lisp | `node scripts/run-skill-delivery.mjs` | explicit completion receipt |
| consumer-npm | main, runtime | `node scripts/verify-agenticreplay-consumer.mjs` | explicit completion receipt |
| consumer-pnpm | main, runtime | `node scripts/verify-agenticreplay-consumer.mjs --pnpm` | explicit completion receipt |
| sqlite-vec | main, semantic | `npm run test:sqlite-vec` | explicit completion receipt |
| code-provider | code-provider | `node scripts/run-ci-native.mjs code-provider` | Explicit selected native fixture; nonempty official lifecycle without skipped required cases. |
| p0 | p0 | `node scripts/run-ci-native.mjs p0` | Explicit selected native fixture; nonempty official lifecycle without skipped required cases. |
| packages-live | packages-live | `node scripts/run-ci-native.mjs packages-live` | Explicit selected native fixture; nonempty official lifecycle without skipped required cases. |

## Consolidated duplicate invocations

Selected CI dependency installs set `KIOKUKO_CI_DEFER_PREPARE=1` only on the root
`npm ci` step. With `CI=true`, this defers this package's `prepare` build to the
verifier's required clean build; it does not disable dependency lifecycle scripts.
Ordinary npm/pnpm preparation still builds, including in CI without this explicit
flag, and build failure remains a failed prepare. The verifier's source/build
digests, packed-artifact receipts and stale-source rejection remain mandatory.

- `skill-prompts` is covered by `native-unit`: `tests/dsh/unit/skill-compiler.test.ts`, `tests/dsh/unit/skill-snapshot.test.ts`.
- `index-reasoning` is covered by `native-integration`: `tests/dsh/integration/index-reasoning.test.ts`, `tests/dsh/integration/index-reasoning-native.test.ts`, `tests/dsh/integration/index-reasoning-evaluation.test.ts`.
- `index-evaluation` is covered by `native-integration`: `tests/dsh/integration/index-reasoning-evaluation.test.ts`.

Import-only convenience entrypoints remain usable explicitly. Recursive discovery
excludes these aliases and executes each declared leaf exactly once:


## Explicit optional lanes

These files are excluded before ordinary discovery and recorded as scope-excluded
in the full plan. Selecting the named profile makes its fixture and assertions required.

- `code-provider`: `tests/dsh/integration/lisp/code-intelligence-native.test.ts`. This optional V1 provider requires an explicit built provider fixture.
- `p0`: `tests/dsh/integration/lisp/p0-seatbelt.test.ts`. This experimental macOS P0 candidate is an explicit probe, not production protection evidence.
- `packages-live`: `tests/dsh/integration/lisp/packages-live.test.ts`. Live public package registries are an explicitly selected integration lane.

## Removed no-op checks

- `embedding`: The old --offline invocation read no model manifest; DSH ships no preset manifest. Explicit --model-dir checksum/inference remains available.

The five browser consumers receive the same final tarball as CLI, npm and pnpm
consumers. Their standalone npm commands remain available; formal verification
executes the existing assertion scripts directly after its own clean build.

The old CI YAML substring test is retired: the common runner probes required
runtime capabilities and rejects missing prerequisites in the real execution path.
The fixture-version, suite-discovery and alias/optional-lane contracts remain tested.

`pre-step.test.ts` is also an import-only alias for `pre-step/gate.test.ts`.
Native Lisp integration requires `protected-python3`: a real sandbox subprocess
probe. An Apple launcher that only reports its version outside the sandbox does
not satisfy this capability. Local/CI environment preparation must select a real
installed Python interpreter; the repository never changes the global PATH.

`full` runs unit/integration/e2e through the existing CI ownership split when the protected Lisp lane is required. Lisp and explicitly owned package/Skill cases run in their dedicated checks once. Standalone `main` remains complete. The import-only aliases and manual duplicate suite launchers have been removed; use the canonical check plan.
