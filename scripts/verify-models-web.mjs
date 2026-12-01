import { webTarballInstallArgs } from './web-test-install.mjs'
import { newSessionForTest } from './browser-session.mjs'
import { selectedDshRuntime } from './dsh-fixture-identity.mjs'
import { declineOptionalMemoryOffers, declinePendingMemoryOffer, openSettings, answerTaskStartupForTest } from './lib/web-test-navigation.mjs';
import { webTestPort } from './test-web-port.mjs';
import { completeVerification } from './verification-completion.mjs';
// Packed package, native Web profile with no configured keys, real local API and tool loop.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { chromium } from "playwright";
const exec = promisify(execFile),
  root = resolve(import.meta.dirname, "..");
const selected = selectedDshRuntime(root)
const base = await mkdtemp(join(tmpdir(), "kiokuko-models-web-"));
const env = {
  ...selected.environment,
  HOME: join(base, "home"),
  DSH_HOME: join(base, "dsh"),
  KIOKUKO_DATA_DIR: join(base, "data"),
  npm_config_cache: join(base, "cache"),
};
const project = join(base, "project"),
  dsh =
    selected.environment.DSH_BIN,
  bodies = [];
// Keep request ordering independent of how long the Settings save takes.
const rateLimitResponse = Promise.withResolvers();
let host,
  browser,
  page,
  logs = "";
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const part of req) raw += part;
  if (req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        String(req.url).includes("/nolimits/")
          ? // A gateway that lists ids without any capacity metadata.
            { data: [{ id: "gateway-model", name: "Gateway Model" }] }
          : {
              data: [
                {
                  id: "z-ai/glm-5.3",
                  name: "Local GLM",
                  context_length: 1024000,
                  max_output_tokens: 128000,
                },
              ],
            },
      ),
    );
    return;
  }
  const body = JSON.parse(raw);
  bodies.push(body);
  const invalidTools = body.tools?.filter(tool => tool.function?.parameters?.type !== 'object') ?? [];
  if (invalidTools.length) {
    console.error('Invalid root tool schemas:', invalidTools.map(tool => tool.function?.name ?? tool.type));
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Tool parameters require a root object' } }));
    return;
  }
  if(bodies.length===1){
    await rateLimitResponse.promise;
    res.writeHead(429,{'content-type':'application/json','retry-after':'0'});
    res.end(JSON.stringify({error:{message:'fixture rate limit',type:'rate_limit_error'}}));return;
  }
  const complete = body.messages.some((m) => m.role === "tool"),
    tools = body.tools?.some((t) => t.function?.name === "models_test_tool");
  const delta =
    tools && !complete
      ? {
          tool_calls: [
            {
              index: 0,
              id: "call_models",
              type: "function",
              function: { name: "models_test_tool", arguments: "{}" },
            },
          ],
        }
      : { content: complete ? "MODEL TOOL SUCCESS" : "MODEL CHAT SUCCESS" };
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    "data: " +
      JSON.stringify({
        id: "cmpl-models",
        created: 1,
        model: body.model,
        choices: [
          {
            index: 0,
            delta: { role: "assistant", ...delta },
            finish_reason: null,
          },
        ],
      }) +
      "\n\ndata: " +
      JSON.stringify({
        id: "cmpl-models",
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: tools && !complete ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }) +
      "\n\ndata: [DONE]\n\n",
  );
});
async function poll(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Models Web acceptance timed out");
}
async function chooseProvider(panel, name) {
  const group = panel.getByRole("group", { name: "Add connection", exact: true });
  const trigger = group.getByRole("button", { name: "Choose provider…", exact: true });
  await trigger.click();
  await group.getByRole("button", { name, exact: true }).click();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  const heading = panel.getByRole("heading", { name: name + " · not saved yet", exact: true });
  await poll(() => heading.evaluate(element => element === document.activeElement));
}
async function verifyPackedOpenCodeReplayRecovery() {
  const { encodePrompt } = await import(pathToFileURL(join(root, "dist/dsh/models/vendor/opencode-codec.js")).href);
  const model = { id: "fixture-model", name: "Fixture model", protocol: "chat", contextWindow: 16384,
    maxTokens: 2048, inputModalities: ["text"], toolCall: true, reasoning: false, temperature: false, efforts: [] };
  const source = { kind: "model", provider: "opencode", model: model.id };
  const malformedHistory = JSON.parse(JSON.stringify([
    { id: "assistant-bad", role: "assistant", source, content: [{ type: "tool-call", id: "bad-224",
      name: "coding_workflow_apply", arguments: '{"action":"propose","token":"sk-testsecret123456789"}}' }] },
    { id: "tool-error", role: "tool", source: { kind: "tool", callId: "bad-224" }, toolCallId: "bad-224",
      isError: true, content: [{ type: "text", text: "Invalid input: expected an object" }] },
  ]));
  const options = { provider: "opencode", model: model.id, messages: malformedHistory };
  const projected = await encodePrompt(options, model);
  const feedback = projected.flatMap(message => message.role === "assistant" ? message.content : [])
    .find(part => part.type === "text" && part.text.includes("bad-224"))?.text;
  assert.match(feedback, /Invalid input: expected an object/u);
  assert.match(feedback, /coding_workflow_apply/u);
  assert.equal(JSON.stringify(projected).includes("sk-testsecret123456789"), false);
  assert.equal(projected.some(message => message.role === "tool"), false);
  const repairedHistory = [...malformedHistory, { id: "assistant-fixed", role: "assistant", source,
    content: [{ type: "tool-call", id: "fixed-230", name: "coding_workflow_apply", arguments: '{"action":"propose"}' }] }];
  const resumed = await encodePrompt({ ...options, messages: repairedHistory }, model);
  assert.ok(resumed.some(message => message.role === "assistant" && message.content.some(part =>
    part.type === "tool-call" && part.toolCallId === "fixed-230" && part.input.action === "propose")));
  assert.deepEqual(malformedHistory[0].content[0].arguments,
    '{"action":"propose","token":"sk-testsecret123456789"}}', "history stays untouched for the ordinary session save path");
}
async function verifyOpenCodePickerSearch() {
  // Register through the installed plugin's API; no provider requests or host patches.
  await page.evaluate(async () => {
    const request = async (body) => {
      const response = await fetch('/api/kiokuko.models', body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      } : undefined);
      if (!response.ok) throw new Error(`Model fixture setup failed: ${response.status}`);
      return response.json();
    };
    const state = await request();
    await request({ op: 'save', revision: state.revision, connection: {
      id: 'kiokuko-search-go', kind: 'opencode-go', name: 'OpenCode Go',
      baseURL: 'https://opencode.ai/zen/go/v1', protocol: 'chat-completions', models: [],
    } });
    await request({ op: 'key', id: 'kiokuko-search-go', key: 'synthetic-search-only' });
  });
  await page.reload();
  const trigger = page.getByRole('button', { name: /^Select model/ }).first();
  await trigger.click();
  const drill = page.getByRole('menuitem', { name: /^Model/ });
  if (await drill.isVisible()) await drill.click();
  const search = page.getByRole('searchbox', { name: 'Search models…', exact: true });
  const glm = page.getByRole('menuitemradio', { name: 'GLM-5.3 (GLM 5.3)', exact: true });
  for (const query of ['glm 5.3', 'GLM-5.3', 'glm5.3']) {
    await search.fill(query);
    await glm.waitFor();
    assert.equal(await page.getByRole('menuitemradio', { name: /^GLM-5\.2/ }).count(), 0);
    assert.equal(await search.inputValue(), query);
  }
  await search.fill('no-such-model-999');
  await page.getByText('No matching models.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await glm.waitFor();
  assert.equal(await search.inputValue(), '');
  await search.fill('glm 5.3');
  await page.screenshot({ path: join(base, 'opencode-search.png') });
  await glm.click();
  await page.getByRole('button', { name: /^Select model, current GLM-5\.3 \(GLM 5\.3\)/ }).waitFor();
}
async function stop() {
  if (host) {
    const current = host;
    host = undefined;
    current.kill("SIGTERM");
    await Promise.race([
      new Promise((r) => current.once("exit", r)),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  }
}
try {
  await verifyPackedOpenCodeReplayRecovery();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  for (const name of ["home", "dsh", "data", "project"])
    await mkdir(join(base, name));
  // Browser discovery must match the caller; the disposable DSH HOME hides
  // Playwright's installed browser cache in a freshly spawned test process.
  const navigationEnv = { ...process.env, KIOKUKO_BROWSER_PARENT_EXECUTABLE: chromium.executablePath() };
  const navigation = await exec(process.execPath, ['scripts/run-tests.mjs', 'scripts/lib/web-test-navigation.test.ts'], { cwd: root, env: navigationEnv, timeout: 60000, maxBuffer: 4 * 1024 ** 2 });
  process.stdout.write(navigation.stdout);
  process.stderr.write(navigation.stderr);
  await exec("git", ["init", "-q"], { cwd: project });
  const packed = process.env.KIOKUKO_VERIFY_TARBALL ?? JSON.parse(
    (
      await exec(
        "npm",
        ["pack", "--ignore-scripts", "--pack-destination", base, "--json"],
        { cwd: root, env },
      )
    ).stdout,
  )[0].filename;
  console.log("Installing packed models fixture");
  await exec(
    dsh,
    webTarballInstallArgs(process.env.KIOKUKO_VERIFY_TARBALL ?? join(base, packed), env.DSH_HOME),
    { cwd: project, env, timeout: 180000, maxBuffer: 16 * 1024 ** 2 },
  );
  const fixture = join(base, "fixture.mjs");
  await writeFile(
    fixture,
    `export const name='models-fixture';export const inject=['workspaceRegistry','tools'];export async function apply(ctx){await ctx.workspaceRegistry.create(${JSON.stringify(project)},'Models acceptance');ctx.tools.register({name:'models_test_tool',description:'Local model acceptance tool',parameters:{type:'object',properties:{}},output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},handler:async()=>({ok:true,data:'verified local tool'})});let deviceLogins=0;const realFetch=globalThis.fetch;globalThis.fetch=async(input,init)=>{const url=String(input);if(url==='https://portal.nousresearch.com/api/oauth/device/code'){deviceLogins++;return Response.json({device_code:'test-device',user_code:'TEST-CODE',verification_uri:'https://example.com/login',verification_uri_complete:'https://example.com/login?code=TEST-CODE',expires_in:600,interval:1})};if(url==='https://portal.nousresearch.com/api/oauth/token')return deviceLogins>1?Response.json({access_token:'private-oauth-access',refresh_token:'private-oauth-refresh',expires_in:3600}):Response.json({error:'authorization_pending'},{status:400});return realFetch(input,init)};ctx.effect(()=>()=>{globalThis.fetch=realFetch},'local OAuth fixture')}`,
  );
  const patch = join(env.DSH_HOME, "profiles/web/cordis.patch.yml");
  await writeFile(
    patch,
    `- id: session-title-llm\n  disabled: true\n- id: kiokuko-dsh\n  config:\n    enabled: true\n    agenticReplay: {enabled: false}\n    memoryReview: {mode: off}\n    memoryEvolution: {mode: off}\n    memoryIndexReasoning: {mode: off}\n    autoGlobalization: {enabled: false}\n- insert:\n    - id: models-fixture\n      name: ${JSON.stringify(fixture)}\n      inject: [workspaceRegistry, tools]\n`,
  );
  const boot = async () => {
    logs = "";
    host = spawn(dsh, ["--profile", "web", "--no-open", "--port", webTestPort()], {
      cwd: project,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [host.stdout, host.stderr])
      stream.on("data", (chunk) => {
        logs += chunk;
      });
    return poll(
      () => logs.match(/https?:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0],
    );
  };
  let url = await boot();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHANNEL
      ? { channel: process.env.PLAYWRIGHT_CHANNEL }
      : {}),
  });
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 1000 } });
  page.on("response", async (response) => {
    if (
      response.status() >= 400 &&
      !response.url().includes("/api/kiokuko.lisp")
    )
      console.error(
        "HTTP failure",
        response.status(),
        response.url().replace(/token=[^&]+/g, "token=[redacted]"),
      );
  });
  page.on("pageerror", (error) => console.error("Browser:", error.message));
  await declineOptionalMemoryOffers(page);
  await page.goto(url);
  const previewNotice = page.getByRole("dialog", { name: "Preview Notice", exact: true }),
    credentials = page.getByRole("dialog", {
      name: "Add an API key to get started",
      exact: true,
    });
  // The shell may mount before this notice; handle it when it becomes visible.
  await page.addLocatorHandler(previewNotice, async () =>
    previewNotice.getByRole("button", { name: "Continue", exact: true }).click(),
  );
  await page.addLocatorHandler(credentials, async () =>
    credentials
      .getByRole("button", { name: "Configure later", exact: true })
      .click(),
  );
  const getStarted = page.getByRole("dialog", { name: "Get started", exact: true });
  await page.addLocatorHandler(getStarted, async () => getStarted.getByRole("button", { name: "Close", exact: true }).click());
  await previewNotice.or(credentials).or(getStarted).or(page.getByRole("button", { name: "Account menu", exact: true })).first().waitFor();
  await openSettings(page);
  await page
    .getByRole("button", { name: "Kiokuko Models", exact: true })
    .click();
  const panel = page.getByRole("region", {
    name: "Kiokuko Models",
    exact: true,
  });
  await panel.waitFor();
  const advanced = async (scope) => {
    const summary = scope.getByText("Advanced settings", { exact: true });
    if (!(await summary.evaluate((element) => element.closest("details").open)))
      await summary.click();
  };
  // The user-visible path: add a provider, paste its key, then one action that
  // stores both and discovers the models this endpoint serves.
  // Non-loopback HTTP origins expose getRandomValues but lack randomUUID.
  await page.evaluate(() => Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined }));
  try {
    await chooseProvider(panel, "Infron");
    await panel.getByLabel("API key / bearer token", { exact: true }).waitFor();
  } finally {
    await page.evaluate(() => { delete crypto.randomUUID; });
  }
  await advanced(panel);
  await panel.getByLabel("Base URL", { exact: true }).fill(endpoint);
  let failSave=true;
  await page.route('**/api/kiokuko.models',async route=>{if(route.request().method()==='POST'&&route.request().postDataJSON().op==='save'&&failSave){failSave=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Fixture save failure; retry'})})}else await route.continue()});
  const keyField = panel.getByLabel("API key / bearer token", { exact: true });
  await keyField.fill("private-browser-key");
  assert.equal(await keyField.getAttribute("type"), "password");
  const connect = panel.getByRole("button", { name: "Save and connect", exact: true });
  await connect.click();
  await panel.getByRole('alert').filter({hasText:'Fixture save failure; retry'}).waitFor();
  assert.equal(
    await keyField.inputValue(),
    "private-browser-key",
    "a failed save must keep the typed key so the retry needs no retyping",
  );
  await connect.click();
  await panel
    .getByRole("status")
    .filter({ hasText: /^Connected · 1 model/ })
    .waitFor();
  await panel.getByText("z-ai/glm-5.3", { exact: false }).first().waitFor();
  await panel
    .getByRole("button", { name: "Default for new chats", exact: true })
    .click();
  await panel
    .getByRole("status")
    .filter({ hasText: "Default model saved" })
    .waitFor();
  await panel.getByLabel("Service tier", { exact: true }).selectOption("flex");
  await panel
    .getByRole("button", { name: "Save connection", exact: true })
    .click();
  await panel
    .getByRole("status")
    .filter({ hasText: "Connection saved" })
    .waitFor();
  await page.screenshot({ path: join(base, "settings.png") });
  // Reload persists the settings and catalog; the native default is separate.
  await page.reload();
  const conversation = page.locator('[data-conversation-content]:visible').first();
  await newSessionForTest(page, conversation, poll);
  const editor = conversation.locator('[data-composer-input="true"][contenteditable="true"][data-phase="plain"]:visible').first();
  await editor.waitFor();
  await verifyOpenCodePickerSearch();
  await editor.fill("/kiokuko model");
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "Kiokuko Models",
    exact: true,
  });
  await dialog.waitFor();
  await poll(() => dialog.evaluate((element) => element.contains(document.activeElement)));
  for (let i = 0; i < 24; i++) {
    await page.keyboard.press("Tab");
    assert.ok(await dialog.evaluate((element) => element.contains(document.activeElement)), "Tab must remain inside the model dialog");
  }
  const commandPanel = dialog.getByRole("region", {
    name: "Kiokuko Models",
    exact: true,
  });
  await commandPanel.getByRole("button", { name: /^Infron ·/ }).click();
  await commandPanel.getByLabel("Search models", { exact: true }).fill("glm");
  await commandPanel
    .getByRole("button", { name: "Use in current chat", exact: true })
    .click();
  await commandPanel
    .getByRole("status")
    .filter({ hasText: "Model selected for this chat" })
    .waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await poll(() => editor.evaluate((element) => document.activeElement === element), 10_000);
  // A completed turn's memory offer can hold the composer's interception; a
  // mounted offer makes the next send fail with its own reason instead.
  await declinePendingMemoryOffer(page);
  await editor.fill("Say hello and call models_test_tool");
  await editor.press("Enter");
  await answerTaskStartupForTest(page);
  await poll(()=>bodies.length===1);
  await openSettings(page);
  await page.getByRole('button',{name:'Kiokuko Models',exact:true}).click();
  await panel.getByRole('button',{name:/^Infron · connected/}).click();
  await advanced(panel);
  await panel.getByLabel('Service tier',{exact:true}).selectOption('standard');
  await panel.getByRole('button',{name:'Save connection',exact:true}).click();
  await panel.getByRole('status').filter({hasText:'Connection saved'}).waitFor();
  // Retry the captured flex request only after standard is saved. Its tool-result
  // continuation must then resolve the new tier, regardless of browser speed.
  rateLimitResponse.resolve();
  await page.keyboard.press('Escape');
  await page
    .getByText("MODEL TOOL SUCCESS", { exact: true })
    .first()
    .waitFor({ timeout: 60000 });
  assert.ok(
    bodies.some((body) => body.messages.some((m) => m.role === "tool")),
    "normal native agent loop must continue after a tool result",
  );
  assert.equal(bodies[0].provider.service_tier,'flex');
  assert.equal(bodies[1].provider.service_tier,'flex','native retry must preserve the first attempt tier');
  assert.ok(bodies.slice(2).every(body=>body.provider.service_tier==='standard'),'the next tool-result request observes the saved tier');
  assert.ok(bodies.every((body) => !body.extra_body));
  // The '/kiokuko model' send races a completed-turn memory offer: clear the
  // offer directly and retry send+wait as one unit, so a swallowed keystroke
  // or a fresh offer cannot stall the command dialog.
  await declinePendingMemoryOffer(page);
  await editor.fill("/kiokuko model");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await editor.press("Enter", { timeout: 10_000 });
    } catch (error) {
      if (error instanceof Error && error.name !== "TimeoutError") throw error;
    }
    try {
      await dialog.waitFor({ timeout: 15_000 });
      break;
    } catch (error) {
      const offer = page.getByRole("button", { name: /今回は保存しない/ });
      if (attempt === 2) throw error;
      if (await offer.isVisible().catch(() => false)) await declinePendingMemoryOffer(page);
    }
  }
  await chooseProvider(commandPanel, "Nous / Hermes");
  await commandPanel
    .getByRole("button", { name: "Log in", exact: true })
    .click();
  await commandPanel.getByText("Code: TEST-CODE", { exact: true }).waitFor();
  await commandPanel
    .getByRole("button", { name: "Cancel authentication", exact: true })
    .click();
  await commandPanel
    .getByRole("status")
    .filter({ hasText: "Authentication cancelled" })
    .waitFor();
  await commandPanel.getByRole('button',{name:'Log in',exact:true}).click();
  await commandPanel.getByRole('button',{name:/^Nous \/ Hermes · connected/}).waitFor();
  await advanced(commandPanel);
  await commandPanel.getByRole('button',{name:'Log out (also dsh-cli)',exact:true}).click();
  await commandPanel.getByRole('button',{name:/^Nous \/ Hermes · disconnected/}).waitFor();
  await commandPanel.getByRole('button',{name:'Log in',exact:true}).click();
  await commandPanel.getByRole('button',{name:/^Nous \/ Hermes · connected/}).waitFor();
  await page.screenshot({ path: join(base, "command.png") });
  await page.keyboard.press("Escape");
  await stop();
  url = await boot();
  await page.goto(url);
  for (let attempt = 0; attempt < 5; attempt++) {
    await openSettings(page);
    try {
      await page
        .getByRole("button", { name: "Kiokuko Models", exact: true })
        .click({ timeout: 3000 });
      await panel
        .getByRole("button", { name: /^Infron · connected/ })
        .waitFor({ timeout: 3000 });
      break;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  assert.ok(!logs.includes("private-browser-key"));
  assert.ok(!logs.includes("private-gateway-key"));
  // A provider that discloses no capacities must still produce usable models:
  // the stored row takes the pi-ai profile defaults instead of being dropped.
  await chooseProvider(panel, "Custom connection");
  await advanced(panel);
  await panel
    .getByLabel("Base URL", { exact: true })
    .fill(`${endpoint}/nolimits`);
  const gatewayKey = panel.getByLabel("API key / bearer token", { exact: true });
  await gatewayKey.fill("private-gateway-key");
  await gatewayKey.press("Enter");
  await panel
    .getByRole("status")
    .filter({ hasText: /^Connected · 1 model/ })
    .waitFor();
  await panel.getByText("gateway-model", { exact: false }).first().waitFor();
  await panel
    .getByRole("button", { name: "Default for new chats", exact: true })
    .click();
  await panel
    .getByRole("status")
    .filter({ hasText: "Default model saved" })
    .waitFor();
  await panel.getByRole("button", { name: "Refresh models", exact: true }).click();
  await panel
    .getByRole("status")
    .filter({ hasText: "Models refreshed" })
    .waitFor();
  await page.screenshot({ path: join(base, "gateway.png") });
  console.log(
    JSON.stringify({
      passed: true,
      packed,
      requests: bodies.length,
      scenarios: [
        "packed OpenCode malformed-history rejection and corrected-call recovery",
        "native OpenCode picker spaced/hyphenated search, empty recovery and selection",
        "empty native configuration",
        "Settings",
        "exact command",
        "Add provider plus key in one action",
        "listed capacities and id-only capacities",
        "discovery failure keeps the typed key",
        "refresh/search",
        "current/default selection",
        "native retry and tier changes",
        "native tool continuation",
        "OAuth device cancellation and fixture re-login/logout",
        "save failure",
        "browser reload",
        "host restart",
      ],
      evidence: base,
    }),
  );
} catch (error) {
  // Report the original failure and the host log before touching the page again:
  // a pending memory-offer locator handler can block an accessibility snapshot for
  // the full default timeout and would then replace the real cause with its own.
  console.error(logs.slice(-7000).replace(/token=[^\s]+/g, "token=[redacted]"));
  console.error("Evidence", base);
  if (page) {
    page.setDefaultTimeout(5_000);
    try {
      console.error(await page.locator("body").ariaSnapshot());
    } catch (snapshotError) {
      console.error(
        "Accessibility snapshot unavailable:",
        snapshotError instanceof Error ? snapshotError.message : String(snapshotError),
      );
    }
    try {
      await page.screenshot({ path: join(base, "failure.png") });
    } catch (screenshotError) {
      console.error(
        "Failure screenshot unavailable:",
        screenshotError instanceof Error ? screenshotError.message : String(screenshotError),
      );
    }
  }
  throw error;
} finally {
  rateLimitResponse.resolve();
  await browser?.close();
  await stop();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  if (process.env.KIOKUKO_KEEP_MODELS_EVIDENCE !== "1")
    await rm(base, { recursive: true, force: true });
}

completeVerification({});
