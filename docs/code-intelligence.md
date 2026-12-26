# Built-in code intelligence

The full `kiokuko-dsh` package includes
[@askdkc/dsh-lsp-server 0.1.22](https://github.com/askdkc/dsh-lsp-server/tree/a796ea97b4fb3c8f4f92786ce8b30f610f65673c).
Install [Kiokuko](dsh-plugin.md#install) once in each intended profile.
The native tools work without Lisp. The separately composed core and
optional Lisp artifacts omit the provider and its language servers.

## Migrating from the standalone plugin

Stop DSH. If the profile already lists the standalone bundle, remove that
bundle **before** installing this version of Kiokuko. For the CLI profile,
replace `web` with `dsh-cli`. Keep existing row overrides in the profile patch.

```sh
pnpm dsh plugin --profile web remove @askdkc/dsh-lsp-server
```

The full suite registers the same four rows once. Other providers claiming
the same extensions can cause `LSP_CONFLICT`. If pnpm reports
`ERR_PNPM_IGNORED_BUILDS` for `core-js`, follow the [install guide](dsh-plugin.md#install)
and confirm `kiokuko-dsh` appears in the profile's bundle list. Restart DSH.

## Using the tools

Run `lsp_extra` with `{"operation":"status"}` to see routed file suffixes,
server availability and parser capabilities. To inspect parsers alone, use
`{"operation":"snapshot","action":"capabilities"}`. From the source checkout,
`npm run lsp:doctor -- --json` checks the local executables. Pass
`--config path/to/provider.json` to check a custom configuration.

| Tool | Operations | Cursor coordinates |
| --- | --- | --- |
| `lsp` | `goToDefinition`, `findReferences`, `goToImplementation`, `hover` | One-based UTF-16 line and character |
| `lsp_extra` | `diagnostics`, `completion` | Completion uses one-based UTF-16 |
| `lsp_extra` | `snapshot`, `structure`, `semantic` | Zero-based UTF-16 with half-open ranges |

The bundled servers cover TypeScript/JavaScript including TSX and JSX, Svelte,
HTML, CSS/PCSS and Tailwind. Installation also sets up [PHP and Blade](#php-and-blade).
The default missing-server policy is `warn`. Other servers remain available.
Unsupported documents such as Markdown return a `skipped` diagnostic. A skip,
omission or timeout leaves some or all of the document unverified.

A typical sequence of `lsp_extra` calls follows. Substitute the returned
snapshot handle for `HANDLE` and release it when done.

```json
{"operation":"snapshot","action":"open","file_path":"src/example.ts"}
{"operation":"structure","action":"outline","handle":"HANDLE"}
{"operation":"structure","action":"query","query_id":"calls","handle":"HANDLE"}
{"operation":"semantic","action":"hover","position_line":0,"position_character":16,"handle":"HANDLE"}
{"operation":"snapshot","action":"release","handle":"HANDLE"}
```

Use `enclosing` to find surrounding syntax and `span` with a `node_handle`
to read a bounded source excerpt. The registered queries are `declarations`,
`calls` and `imports`, subject to grammar support. Semantic actions include
`definition`, `references`, `implementation`, `hover`, `diagnostics` and
`completion`. The tools read files on disk in the active session's working
directory. Reopen stale snapshots after changes.

LSP routing is separate from structural support. JavaScript covers `.js`,
`.jsx`, `.mjs` and `.cjs`. TypeScript covers `.ts`, `.mts` and `.cts`, with
a separate TSX grammar for `.tsx`.

The 23 Tree-sitter WASM grammars cover Bash, C, C#, C++, Common Lisp, CSS,
Go, Haskell, HTML, Java, JavaScript, JSON, Julia, OCaml implementation and
interface, PHP, Python, QL DBScheme, Ruby, Rust, Scala, TypeScript and TSX.
Svelte script regions reuse the JavaScript and TypeScript grammars. PHP
structural queries work without PHPantom. Blade templates and Markdown have
no structural parser. Common Lisp parsing never evaluates source.

## PHP and Blade

The full package's install script downloads [PHPantom 1.1.0](https://github.com/PHPantom-dev/phpantom_lsp/releases/tag/1.1.0)
for macOS, Linux (glibc) and Windows on arm64 and x64. It verifies the archive
and executable against pinned SHA-256 hashes and checks `--version`. The executable
stays under `.phpantom/` in the package. No profile patch or global installation
is needed.

Run `lsp_extra` with `{"operation":"status"}` and find `id: phpantom` in
`servers`. The provider selects the command at startup. The status reports
where it came from and whether Kiokuko verified the executable.

| `source` | Selected command | `integrity` |
| --- | --- | --- |
| `managed` | Kiokuko's copy under `.phpantom/` | `sha256-verified` and `version: "1.1.0"` when the check passes |
| `path` | The default `phpantom_lsp` on PATH | `unverified` |
| `custom` | A profile override for the command or its PATH | `unverified` |

Each status request checks the managed file's executable permission and
SHA-256 again. If the check fails, `source` stays `managed`, `integrity` changes
to `failed` and the version is omitted. `available` only indicates whether the
host can resolve the command. Reinstall the managed copy and restart DSH
before using it again. The separate `lsp:doctor` CLI reports the upstream
launch mode (`path` for all three cases).

If scripts are blocked, installation is offline or the binary cannot run,
the provider looks for `phpantom_lsp` on PATH. Other servers and PHP syntax
queries still work. To retry, run `npm run phpantom:install` in the installed
`kiokuko-dsh` directory with GitHub access and system `tar`, then restart DSH.
To use a different executable, set `servers.phpantom.command` to its absolute
path. A custom `servers.phpantom.env.PATH` or `enabled: false` is also respected.

## Configuration and Lisp

Override the existing `lsp-webstack-provider`, `tool-lsp` or `tool-lsp-extra`
row by ID in the profile's `cordis.patch.yml`. The
[provider configuration](https://github.com/askdkc/dsh-lsp-server/blob/a796ea97b4fb3c8f4f92786ce8b30f610f65673c/docs/usage.md#configuration)
also describes server commands and routing. Profile patches replace a row's
whole config. Both tools default to 60 seconds and 32,000 result characters.
The bundle caps locations and diagnostics at 200 each and completions at 100.

Run `/kioku-lisp enable` to enable Lisp. Check the provider with

```lisp
(kioku.code:capabilities)
```

The `CodeIntelligenceServiceV1` bridge
checks the calling agent, session, workspace, service scope and provider.
Its handles expire after each evaluation. Protected sessions keep their
existing restrictions on direct native tools. See [examples and evaluation
budgets](lisp.md#read-only-code-intelligence).

## Verification

With the current DSH fixture staged, build Kiokuko and run
`node scripts/run-tests.mjs tests/dsh/integration/bundled-lsp.test.ts`
with `KIOKUKO_REQUIRE_DSH_NATIVE=1`. This checks the upstream patch and
runs native requests. Set `KIOKUKO_REQUIRE_PHPANTOM=1` on a supported host to
require PHP definition lookup even when PHPantom detection fails. The native pack check repeats it against the installed
tarball. The [code-intelligence workflow](../.github/workflows/code-intelligence.yml)
retains the historical provider as a source regression fixture. Its packed
profile selects Kiokuko alone. Linux checks cover development mode. The workflow does not establish protected-mode support on Linux.
