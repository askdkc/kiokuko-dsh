# Kiokuko Models

In the Web profile, open **Settings → Kiokuko Models**, or enter exactly
`/kiokuko model` in a chat. The host executes this command without a model request.
Both entry points use the same panel, including before a native provider is configured.

## Sign in with ChatGPT

1. Open **Add connection → ChatGPT plan → Sign in with ChatGPT**.
2. Open the authentication link on the machine running DSH. Sign in to an eligible ChatGPT account and allow Kiokuko DSH to use your plan.
3. Choose one of the models returned for your account and select **Use in current chat** or **Default for new chats**.

**Manage ChatGPT plan usage** opens your account's usage settings. **Advanced settings → Disconnect ChatGPT** removes local tokens and asks OpenAI to revoke access. If sign-in succeeds but discovery fails, choose **Refresh models** to retry.

The bundled SDK is for personal, noncommercial use. This connection stores encrypted credentials under the DSH profile. Its encryption key is held by macOS Keychain, Windows Credential Manager, or Linux Secret Service. Unlock your OS credential store before signing in. The existing OpenAI API and Codex options remain available separately. [DevKit license](chatgpt-devkit-LICENSE.txt).

## Other providers

Choose a provider under **Add connection** and paste its API key: **Save and connect**
stores the connection and the key together, then asks the adapter which models the
connection serves. Pressing Enter in the key field runs the same action. OAuth
providers also offer **Log in**, which shows the authentication link, device code or
manual prompt and a cancellation button in the same panel. Authentication errors
require an explicit retry; closing the panel cancels a pending login. **Log out** also
signs the shared credential out of dsh-cli.

Connection name, Base URL, protocol, service tier, **Save connection**, **Refresh models**,
**Log out** and manual model registration live under **Advanced settings**. Discovery
that fails still leaves the connection and key stored, reports the cause and keeps
manual registration available. A model whose endpoint and catalog both withhold
capacities is stored with the adapter's profile defaults (`defaultContextWindow` 262144,
`defaultMaxTokens` 32768) so a listing that names ids only still yields usable models.

Supported connections: ChatGPT plan, OpenAI API, Codex, Claude, xAI, DeepSeek, OpenCode Zen/Go,
OpenRouter, Nous/Hermes, Infron, Ollama and custom connections. OAuth availability
comes from the installed provider implementation; unsupported flows are not invented.
Ollama needs no key. Custom connections explicitly select Chat Completions, Responses
or Messages. Use HTTPS, or HTTP on loopback for a local server. For Messages,
an origin or API prefix ending in `/v1` is accepted; the SDK adds `/v1/messages`
once, preserving any preceding path prefix.

**Refresh models** re-imports the models an endpoint serves. If discovery fails or
returns nothing usable, register the exact model ID and limits manually under
**Advanced settings → Register model manually**, then **Save connection**. Search the
resulting list. **Use in current chat** only changes that idle chat; **Default for new
chats** saves the native default for future chats. Deep and model-auto use the
same registered adapters and model capabilities. An unavailable model is rejected
rather than silently substituted.

Managed provider requests also enforce the output-token budget at dispatch,
including bare adapter calls. A request never exceeds 32,768 output tokens, the
prepared model output limit, or its context limit; a smaller explicit caller
budget is preserved. Invalid caller budgets are rejected before transmission.
Catalog/context capacity metadata is not rewritten by this request-level clamp.

## OpenAI heads with DeepSeek V4.1 Flash workers

The **Head/worker pair (optional)** section offers the opt-in pair in the same
Settings panel. Select the exact configured head and worker connections, then save
for the current idle chat or as the default for new chats. Multiple connections
remain separate choices, even when their display names match. Cancel does not
change a saved choice. Disabling the pair restores native model selection; saving
a different normal head model also leaves pair mode for the selected scope. Selecting
the exact same provider and head model preserves the worker choice. Profile defaults are
snapshotted per chat, so changing the default does not rewrite existing chats.

For **GPT-6.3 Astra** with **DeepSeek V4.1 Flash 1214**, select
`gpt-6.3-astra` on OpenCode Zen under **Head model** and `deepseek-v4.1-flash`
on OpenCode Zen or Go under **Worker model**. The head list also includes
other registered GPT chat models such as `gpt-6.2-sol` and `gpt-6-luna`.
Lisp uses the same pair as normal chat.

Selection and dispatch require the exact live catalog bindings. Existing Astra
and Sol pairs keep their original provider and model IDs. A bundled catalog is not proof
of account access. Missing models, credentials or compatible connections produce
an unavailable reason; there is no fallback to a different model or provider and
no automatic login/download.

Native `subagent` (spawn) and `subagent_fork` requests receive the selected worker
model while the parent retains the head. The preset does not trigger delegation,
add tools, change approval/sandbox policy, change depth/concurrency limits, or
apply to Deep Planning. Child routes have durable identity-bound receipts and are
revalidated against their current owner and selection before further requests.
Local scripted-provider tests verify routing and persistence, not real-provider
availability, billing or answer quality.

## Infron

The default endpoint is `https://llm.onerouter.pro/v1`, using Chat Completions.
Select **Service tier → Standard / Flex**; the default is Standard. Kiokuko sends
`provider: {service_tier: "standard" | "flex"}` at the top level of the request body.
It never sends an `extra_body` wrapper, changes tier on a failed request, or adds this
field to other providers. A prepared request keeps its tier through retries even if
settings change. The panel distinguishes the next requested tier from the last
request and its reported served tier. Missing response metadata means **unknown**;
Flex can be served as Standard by Infron.

**Refresh models** also reads the endpoint's own listing for each model's published
`input_modalities`; a model advertising image input (for example `z-ai/glm-5.3-flash`)
adopts with image input enabled while text-only rows adopt text-only. A listing that
withholds the field, refuses the read, or times out keeps the previously stored
capability, and manual registration remains the explicit way to set it. This
enrichment never fails the refresh; discovery remains the request whose failure the
refresh reports.

The gateway listing publishes no reasoning capability, so **Refresh models** also
adopts the thinking levels of ids the bundled Chat Completions catalog knows (for
example `openai/gpt-6-luna`). Every registered model row has a **Thinking levels**
checkbox: enabling it declares `off`, `low`, `medium`, `high` and `max`, which is how a
model the catalog does not publish becomes selectable. A declaration outranks catalog
adoption, so it survives the next refresh; the native model picker then offers the
declared levels and sends the chosen one as `reasoning_effort` with the same
request's service tier. A model with neither a catalog entry nor a declaration
offers no levels until you enable them.

## Storage and permissions

Non-secret connection settings live in `kiokuko-models.json` under the active profile
directory. Changes use a revision check, a file lock and atomic replacement. Other providers’ credentials
share dsh-auth's `$DSH_HOME/dsh-auth/credentials.json` location (normally
`~/.dsh/dsh-auth/credentials.json`, with the existing `DSH_AUTH_CREDENTIALS` override), provider keys and format. Credentials are written with
mode 0600, using the vendored lock and atomic-update implementation. Shared OAuth refresh
is serialized. Existing credentials and native profile settings are never migrated or deleted.

The Web transport's authentication protects management requests. Secret operations use
JSON POST requests and reject cross-site browser requests. Keys and refresh tokens never
appear in list responses, normal profile settings or command history. The settings panel
necessarily grants access to the shared credentials through login, replacement and logout.
Session tool permissions do not govern these explicit human settings operations.

OrcaRouter is no longer offered or recommended. Legacy saved Deep configurations
remain readable and require explicit model reselection before reuse. Replay history and
migrations are unaffected.

## Verification

After `npm run build`, `node scripts/verify-head-worker-settings-web.mjs` exercises
the pair controls in a disposable native Web profile with localhost-only fixtures,
including default/current scopes, Cancel, unavailable models and restart.
`PLAYWRIGHT_EXECUTABLE_PATH` may select an installed browser. This check requires
Chromium socket access; a blocked browser launch is not a passed UI test.


`npm run test:models:web` installs the packed package in a disposable Web profile,
uses a local provider and tests Settings, commands, the add-provider-and-key action,
a listing that discloses no capacities, a refused save that must keep the typed key,
authentication cancellation, selection, reload/restart and the native tool loop. Unit
tests drive the discovery contract through a stub runtime and send actual Pi adapter
requests to a local server. Real account OAuth completion and live Infron generation
are separate acceptance gates; local fixtures do not establish either.

[Vendored auth provenance and changes](dsh-auth-provenance.md).
