# Dependency security status

## Publish preparation

The root npm and pnpm lockfiles resolve semver 7.8.6. The Markdown service
in the LSP dependency tree uses an override for node-html-parser 9.0.22.
This selects css-select 7.0.0, css-what 8.1.0 and domutils 4.1.2 together.
The latter includes fixes for [DOM traversal](https://github.com/advisories/GHSA-42h4-gpjh-8xhf)
and [feed parsing](https://github.com/advisories/GHSA-67qx-9g9r-35qr).
Forcing domutils 4 directly breaks the default adapter in css-select 5.
Tests check HTML link attributes, source positions and overlapping selector roots.

The Svelte language server uses the same Svelte 5.55.7 compiler as
`@askdkc/dsh-lsp-server`. The overrides cross the major versions requested
by vscode-markdown-languageservice and svelte-language-server. The dependency
tests also exercise Svelte diagnostics. Remove each
override when the upstream dependency range accepts the patched release.
Applications installing Kiokuko resolve their own transitive dependencies
and do not inherit these overrides.

The development Google client pulls in fetch-blob through gaxios and
node-fetch. Its default import of `node-domexception` resolves to
`patches/native-domexception`, which exports Node's native constructor.
npm deduplicates the compatible local development dependency and pnpm
uses a scoped override. Remove both when fetch-blob drops the import.

## Earlier dependency checks

Checked on 2026-10-09. These findings apply to this repository's development
dependency graph and its CI configuration. Root npm/pnpm overrides do not
propagate to an application's dependencies when Kiokuko is installed as a plugin.

| Dependabot alerts | Dependency | Repository action |
| --- | --- | --- |
| #1: GHSA-xcpc-8h2w-3j85 | adm-zip < 0.6.0 | Pin 0.6.1 in npm and pnpm. |
| #2: GHSA-f88m-g3jw-g9cj | sharp < 0.35.0 | Pin 0.35.4 in npm and pnpm. |
| #5: GHSA-rgj7-g3m4-5g8c | sharp < 0.35.4 | Pin 0.35.4 in npm and pnpm. |
| #3 / #4: GHSA-vwc7-r8mq-g2x9 | adm-zip 0.5.9–0.6.0 | Unfixed upstream; CI avoids the affected installer path. |
| #7: GHSA-7q85-xj36-vmfc | adm-zip < 0.6.1 | Pin 0.6.1 in npm and pnpm; check the crafted ZIP without allowing oversized allocations. |
| #12 / #13: GHSA-wq5f-xc86-pv6w | sharp < 0.35.5 | Pin 0.35.5 in npm and pnpm; verify the loaded librsvg is at least 2.63.2. |
| #10 / #11: GHSA-hp3w-g68c-fv3c | sprintf-js <= 1.1.3 | Remove the dependency by overriding global-agent to 4.1.3 in npm and pnpm. |

The [librsvg advisory](https://github.com/advisories/GHSA-wq5f-xc86-pv6w)
lists sharp 0.35.5 as the first patched release with prebuilt librsvg 2.63.2.
The dependency test checks the loaded library version and an SVG-to-pixels
conversion, in addition to the existing PNG checks.

The [sprintf-js advisory](https://github.com/advisories/GHSA-hp3w-g68c-fv3c)
has no patched release. Its only root dependency path was
`@huggingface/transformers -> onnxruntime-node -> global-agent -> roarr -> sprintf-js`.
[global-agent 4.1](https://github.com/gajus/global-agent/releases/tag/v4.1.0)
removed roarr. Pinning 4.1.3 removes both roarr and sprintf-js from the root
lockfiles without replacing Transformers or ONNX Runtime. This is a major-version
override of ONNX Runtime's requested global-agent 3.x: tests exercise its
CommonJS bootstrap API, HTTP proxy routing, installer skip/negative-control
paths, and CPU inference. Remove the override once ONNX Runtime's own dependency
range selects a version without sprintf-js. Optional CUDA downloads and live
corporate HTTPS proxies are not covered by these checks.

The [memory-allocation advisory](https://github.com/advisories/GHSA-7q85-xj36-vmfc)
lists 0.6.1 as its first patched version. Both lockfiles and the installed
ONNX dependency must resolve that version; changing only an override is insufficient.

`@huggingface/transformers@4.2.0` depends on sharp and on
`onnxruntime-node@1.24.3`. ONNX Runtime uses adm-zip in its optional binary
download installer. That installer creates a timestamp-based temporary
directory and calls `extractEntryTo` with overwrite enabled. An existing
symlink inside that directory can redirect the write outside it.

The [symlink advisory](https://github.com/advisories/GHSA-vwc7-r8mq-g2x9)
still lists no patched version as of the check date. Its affected-version range
ends at 0.6.0, so an audit that excludes 0.6.1 does not establish that symlink
extraction is fixed. Keep the installer mitigation until that fix is verified.
Neither the alerts nor audit findings are dismissed or excluded.

CI sets `ONNXRUNTIME_NODE_INSTALL=skip` for all jobs and their child processes.
For pinned ONNX Runtime 1.24.3, the only additional download manifest is
Linux x64 CUDA 12; CPU binaries for the CI platforms are already bundled.
The setting prevents this installer's downloads and ZIP extraction. It does
not patch adm-zip or protect another program that directly calls its extraction
APIs, and it does not configure a user's DSH profile or GPU installation.

For a source checkout that uses the bundled CPU runtime, the same mitigation is:

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
```

Or, for a pnpm-managed checkout:

```sh
ONNXRUNTIME_NODE_INSTALL=skip pnpm install --frozen-lockfile
```

Keep the setting on every reinstall. Use a private, non-shared installation
directory. GPU users need a separately reviewed installation path until an
upstream fix is released; the CI setting is not a complete vulnerability fix.

`tests/dsh/unit/dependency-security.test.ts` checks both lockfiles, the actual
Transformers dependency versions, image/ZIP API compatibility, the advisory's
crafted ZIP with allocation guards in a child process, actual bundled CPU
inference, and the installer skip path with a blocked-network negative control.
When a symlink extraction fix is published, update both override definitions
and lockfiles, rerun those checks and both audits, and re-evaluate the temporary
CI mitigation.


## Repository lifecycle approvals

The repository pnpm policy explicitly allows esbuild and denies onnxruntime-node,
protobufjs, sharp and @google/genai. This is a CPU/prebuilt development policy, not a GPU or
source-build installation recipe, and does not change a user's DSH profile.

- @google/genai 2.21.0 preinstall only echoes a no-op message; its published
  runtime is already built. Deny that unnecessary lifecycle explicitly.
- esbuild 0.28.2 is a direct development dependency. Its postinstall validates and
  prepares the platform executable; fallback installation can use the network.
- onnxruntime-node 1.24.3 bundles the CPU runtime. Denying its lifecycle prevents
  optional CUDA downloads/extraction, consistent with the npm/CI skip mitigation
  above. Keep ONNXRUNTIME_NODE_INSTALL=skip for npm, which does not read this map.
- protobufjs 7.6.6 postinstall only emits a version-scheme compatibility warning;
  it does not generate runtime files or invoke npm. Its separate prepublish
  scripts contain the cli npm install command, not postinstall.
- sharp 0.35.5 has no install lifecycle script. Its build script is an explicit
  source-build command, not an automatic installer. Prebuilt optional packages
  supply the native runtime, and must not be omitted during installation.

The dependency tests check these explicit booleans, the absence of sharp install
hooks, esbuild transformation, protobuf encoding/decoding, sharp image processing,
and bundled ONNX CPU inference. Platform coverage is limited to the hosts where
these tests actually run; upgrades that introduce new hooks need review.

## 2026-11-10 AgenticReplay distribution update

AgenticReplay now follows the npm `latest` tag, with 0.1.19 resolved in both
repository lockfiles. The installed 0.1.9 distribution contained fast-uri 3.1.8;
0.1.19 resolves fast-uri 3.1.9 through its bundled schema → AJV dependency.
This supersedes the unresolved bundled fast-uri finding below. It does not
establish that every dependency is free of vulnerabilities or dismiss any
remote alert. Existing installed profiles need their own update and restart.

The distribution regression checks the actual AJV resolution, not only the
root lockfile. The npm and pnpm packed-consumer checks do the same after a
fresh installation and exercise recording, blob redaction, reading and HTML
export. A synthetic trace generated by 0.1.9 checks backward compatibility
without rewriting historical event, manifest or blob bytes.

## 2026-10-26 advisory follow-up (historical)

The root npm and pnpm graphs now resolve Zod 4.6.6 and undici 7.30.1.
The Zod override also removes the exact 4.4.3 copies requested by the repository's
DSH development dependencies; unrelated DSH resolutions are retained.

| Dependabot alerts | Advisory | Resolution |
| --- | --- | --- |
| #14 / #22 | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) | Zod 4.5.4 / 4.4.3 → 4.6.6 in both lockfiles. |
| #21 / #25 | [GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c) | undici 7.30.0 → 7.30.1 in both lockfiles. |
| #15–#18 | GHSA-333x-w4r6-6crp, GHSA-wjr9-j795-jxcr, GHSA-xhq7-xmqj-769h, GHSA-w74x-v6f9-j3xg | Unresolved: AgenticReplay bundles fast-uri 3.1.8; the required 3.x fix is 3.1.9. |

The official AgenticReplay 0.1.7 tarball still bundles fast-uri 3.1.8, as does
the locked 0.1.2 release. Root npm overrides do not replace that bundled copy;
`npm audit fix --dry-run` reports that it cannot fix the bundled dependency.
No ineffective fast-uri override or unrelated AgenticReplay update is retained.
The upstream distribution needs to include fast-uri 3.1.9 or later, or expose
that dependency for normal package-manager resolution. pnpm's patchedDependencies
would not repair npm consumers; no new install-time patch framework is added.
These four advisories remain in the npm audit. No alert was dismissed.

Validation used Node 24.16.0 and npm 11.13.0 in a disposable checkout: clean
`npm ci --ignore-scripts`, typecheck, build, and 86 dependency-security,
model-service, model-selection/navigation and tool-schema tests passed.
The Zod regression rejects oversized bounded arrays, sets and maps before
parsing their elements; it fails against the prior dependency.

Root pnpm frozen-lockfile validation remains blocked by a pre-existing manifest
mismatch: optional peer `@deepseek-ai/dsh-tools` is absent from the importer.
Both unchanged HEAD and the patched graph fail with ERR_PNPM_OUTDATED_LOCKFILE
on the CI-selected pnpm 11.7.0. Full pnpm installation was not validated.
The security-only pnpm edit preserves all unrelated package versions and uses
the same official tarball integrity values as npm. Root overrides do not repair
an independently installed host's dependencies. Running profiles were not updated,
and GitHub alerts remain open until the source is pushed and reassessed.
