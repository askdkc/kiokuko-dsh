import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { LlmAdapter } from "@deepseek-ai/dsh-llm";
import { BlockAssembler, createToolResultMessage, createUserMessage } from "@deepseek-ai/dsh-llm";
import { createChatGPT } from "../../../src/dsh/models/vendor/chatgpt-devkit/index.js";
import { SignJWT, generateKeyPair, exportJWK } from "jose";
import type { HeadWorkerConfiguration } from "../../../src/dsh/head-worker-configuration.js";
import { KiokukoModelsService, type ModelsServiceOptions } from "../../../src/dsh/models/service.js";
import { ModelsConfigStore } from "../../../src/dsh/models/config-store.js";
import { CredentialFile } from "../../../src/dsh/models/vendor/credentials.js";
import { modelsResponse, mountKiokukoModels } from "../../../src/dsh/models/surface.js";
import { ConnectionSchema, CONNECTION_DEFAULTS, CONNECTION_KINDS, credentialKey } from "../../../src/dsh/models/contracts.js";
import { connectionProfile, requestMaxTokens } from "../../../src/dsh/models/profiles.js";

async function fixture(attachments?: () => Pick<import("@deepseek-ai/dsh-attachment").AttachmentStore, "readImageRequest">, createChatGPTAccount?: ModelsServiceOptions["createChatGPTAccount"]) {
  const dir = await mkdtemp(join(tmpdir(), "models-test-")),
    store = new CredentialFile(join(dir, "credentials.json"));
  let adapter: LlmAdapter | undefined,
    routes: string[] = [],
    disposed = false;
  const llm = {
    registerAdapter(ids: string[], value: LlmAdapter) {
      adapter = value;
      routes = ids;
      const dispose = () => {
        disposed = true;
        routes = [];
      };
      dispose.replace = (ids: readonly string[]) => {
        routes = [...ids];
      };
      return dispose;
    },
    async resolveCallConfig(binding: any) {
      assert.ok(routes.includes(binding.provider));
      await adapter!.resolveModel(binding.provider, binding.model);
      return binding;
    },
    async discoverModels(namespace: string, request: any): Promise<any[]> {
      assert.equal(namespace, "llm-pi-ai");
      asked.push(request);
      return discovery ? [...(await discovery(request))] : [];
    },
  };
  const selected: any[] = [],
    defaults: any[] = [],
    asked: any[] = [];
  let discovery: ((request: any) => Promise<readonly any[]>) | undefined;
  const config = new ModelsConfigStore(join(dir, "models.json"));
  const service = new KiokukoModelsService({
    llm,
    ...(createChatGPTAccount ? { createChatGPTAccount } : {}),
    config,
    credentials: store,
    ...(attachments ? { attachments } : {}),
    selectCurrent: async (id, binding) => {
      selected.push({ id, binding });
    },
    saveDefault: async (binding) => {
      defaults.push(binding);
    },
  });
  await service.start();
  return {
    dir,
    store,
    llm,
    service,
    config,
    asked,
    discover(fn: (request: any) => Promise<readonly any[]>) {
      discovery = fn;
    },
    adapter: () => adapter!,
    routes: () => routes,
    selected,
    defaults,
    disposed: () => disposed,
    async close() {
      await service.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
const model = {
  id: "z-ai/glm-5.3",
  name: "GLM",
  contextWindow: 1024000,
  maxTokens: 128000,
  reasoning: false,
  image: false,
};
function connection(baseURL: string, kind = "infron", id = "kiokuko-infron") {
  return ConnectionSchema.parse({
    id,
    kind,
    name: kind,
    baseURL,
    protocol: "chat-completions",
    models: [model],
  });
}

test('listing an expired Nous connection never refreshes or writes credentials', async (t) => {
  const f = await fixture();
  let refreshes = 0, mutations = 0;
  try {
    const c = connection('https://inference-api.nousresearch.com/v1', 'nous', 'kiokuko-nous');
    await f.service.save(c, 0);
    await f.store.modify('nous', async () => ({type:'oauth',access:'synthetic-access',refresh:'synthetic-refresh',expires:0}));
    t.mock.method(globalThis, 'fetch', async () => { refreshes++; return Response.json({access_token:'synthetic-new',refresh_token:'synthetic-new-refresh',expires_in:3600}); });
    const original = f.store.modify.bind(f.store);
    t.mock.method(f.store, 'modify', async (...args: Parameters<CredentialFile['modify']>) => { mutations++; return original(...args); });
    assert.equal((await f.service.models(c.id)).length, 1);
    assert.equal(refreshes, 0);
    assert.equal(mutations, 0);
    assert.equal((await f.store.read('nous') as any).access, 'synthetic-access');
  } finally { await f.close(); }
});

test('Web connection inventory never discovers unrelated native providers', async (t) => {
  const f = await fixture();
  let discoveries = 0;
  try {
    (f.llm as any).listProviders = () => [{id:'unselected',name:'Unselected'}];
    (f.llm as any).listModels = async () => { discoveries++; throw new Error('must not authenticate'); };
    await f.service.list();
    assert.equal(discoveries, 0);
  } finally { await f.close(); }
});

test('startup and repeated HTTP inventory of a saved expired connection have no authentication effects', async (t) => {
  const f = await fixture();
  let reopened: KiokukoModelsService | undefined, requests = 0, mutations = 0;
  try {
    const c = connection(CONNECTION_DEFAULTS.nous[1], 'nous', 'kiokuko-nous');
    await f.service.save(c, 0);
    await f.store.modify('nous', async () => ({type:'oauth',access:'synthetic-access',refresh:'synthetic-refresh',expires:0}));
    await f.service.close();
    t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('inventory must not authenticate'); });
    t.mock.method(f.store, 'modify', async () => { mutations++; throw new Error('inventory must not mutate credentials'); });
    reopened = new KiokukoModelsService({llm:f.llm,config:f.config,credentials:f.store});
    await reopened.start();
    for (const query of ['', '', '?op=models&id='+c.id]) {
      const response = await modelsResponse(reopened, new Request('http://localhost/api/kiokuko.models'+query));
      assert.equal(response.status, 200);
      assert.doesNotMatch(await response.text(), /synthetic-access|synthetic-refresh/);
    }
    assert.equal(requests, 0);
    assert.equal(mutations, 0);
    assert.equal((await f.store.read('nous') as any).access, 'synthetic-access');
  } finally { await reopened?.close();await f.close(); }
});

test('shutdown cancels Nous refresh without publishing a replacement credential', {timeout:10000}, async (t) => {
  const f = await fixture();
  let started!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  try {
    const c = connection(CONNECTION_DEFAULTS.nous[1], 'nous', 'kiokuko-nous');
    await f.service.save(c, 0);
    await f.store.modify('nous', async () => ({type:'oauth',access:'synthetic-access',refresh:'synthetic-refresh',expires:0}));
    t.mock.method(globalThis, 'fetch', async (_url: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
      assert.equal(init?.redirect, 'error');
      const signal = init!.signal!;
      started();
      return await new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {once:true});
        if (signal.aborted) reject(signal.reason);
      });
    });
    const call = assert.rejects(collect(f.adapter().stream({provider:c.id,model:model.id,messages:[createUserMessage({content:[{type:'text',text:'synthetic cancellation'}],source:{kind:'user'}})]})), /cancelled|abort/i);
    await pending;
    await f.service.close();
    await call;
    assert.equal((await f.store.read('nous') as any).access, 'synthetic-access');
  } finally { await f.close(); }
});

for (const modelApi of ['legacy', 'current'] as const) test(`Web ${modelApi} model selection validates once and uses the owned selection API`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'models-single-validation-'));
  const previous = process.env.DSH_AUTH_CREDENTIALS;
  process.env.DSH_AUTH_CREDENTIALS = join(dir, 'synthetic-credentials.json');
  let fetchHandler: (request: Request) => Promise<Response>, validations = 0;
  const c = connection(CONNECTION_DEFAULTS.infron[1]);
  const config = new ModelsConfigStore(join(dir, 'kiokuko-models.json'));
  await config.write({version:1,revision:1,connections:[c]}, 0);
  await new CredentialFile(process.env.DSH_AUTH_CREDENTIALS).modify('infron', async () => ({type:'api_key',key:'synthetic-only'}));
  let selected = 0, appended = 0, hooks = 0;
  const agent = {status:'idle',ctx:{on:()=>{hooks++;return ()=>{}}},session:{append:()=>{appended++}},
    ...(modelApi === 'current' ? {model:{select(binding:any){assert.equal(binding.model,model.id);selected++}}} : {})};
  const services: any = {
    profileContext:{name:'web',dir}, agents:{get:()=>agent},
    llm:{registerAdapter:()=>Object.assign(()=>{}, {replace:()=>{}}), resolveCallConfig:async (binding:unknown)=>{validations++;return binding;}},
    connection:{fetch:{register:(value:any)=>{fetchHandler=value.fetch;return ()=>{};}}},
  };
  const ctx = {get:(name:string)=>services[name],on:()=>()=>{}} as any;
  let close: (()=>Promise<void>) | undefined;
  try {
    close = await mountKiokukoModels(ctx);
    const response = await fetchHandler!(new Request('http://localhost/api/kiokuko.models',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op:'select',id:c.id,model:model.id,scope:'current',sessionId:'synthetic-session'})}));
    assert.equal(response.status,200,await response.text());
    assert.equal(validations,1);
    assert.equal(selected,modelApi === 'current' ? 1 : 0);
    assert.equal(appended,modelApi === 'current' ? 0 : 1);
    if (modelApi === 'current') assert.equal(hooks,0,'native Agent owns selection listeners');
  } finally {
    await close?.();
    if(previous===undefined)delete process.env.DSH_AUTH_CREDENTIALS;else process.env.DSH_AUTH_CREDENTIALS=previous;
    await rm(dir,{recursive:true,force:true});
  }
});

test("DeepSeek retains tool reasoning only for the active OpenCode Go connection and exchange", async t => {
  const f = await fixture();
  try {
    const kind = "opencode-go", model = "deepseek-v4.1-flash", provider = "kiokuko-opencode-go-fixture";
    const [name, baseURL, protocol] = CONNECTION_DEFAULTS[kind];
    await f.service.save(ConnectionSchema.parse({ id: provider, kind, name, baseURL, protocol }), 0);
    await f.service.setKey(provider, "fixture-key");
    const bodies: any[] = [];
    t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      const deltas = [
        { role: "assistant", reasoning_content: "already checked the first file" },
        { tool_calls: [{ index: 0, id: "probe", type: "function", function: { name: "read", arguments: "{}" } }] },
        {},
      ];
      const events = deltas.map((delta, index) => ({ id: "response", choices: [{ index: 0, delta, finish_reason: index === 2 ? "tool_calls" : null }] }));
      return new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } });
    });
    const user = createUserMessage({ content: [{ type: "text", text: "Fix the issue" }], source: { kind: "user" } });
    const call = await f.adapter().prepareCall(provider, model);
    const assembler = new BlockAssembler();
    for await (const chunk of call.stream({ provider, model, messages: [user] })) assembler.push(chunk);
    const reply = assembler.message({ provider, model, replayState: assembler.replayState });
    const tool = reply.content.find(block => block.type === "tool-call");
    assert.ok(tool);
    const result = createToolResultMessage({ callId: tool.id, content: [{ type: "text", text: "file" }], isError: false });
    const reminder = createUserMessage({ content: [{ type: "text", text: "Updated context" }], source: { kind: "runtime-context" } });
    const history = [user, reply, result, reminder];
    await collect(call.stream({ provider, model, messages: history }));
    await collect(call.stream({ provider, model, messages: [user, { ...reply, source: { ...reply.source, provider: "kiokuko-other" } }, result] }));
    await collect(call.stream({ provider, model, messages: [...history, user] }));
    const damaged = { ...reply, source: { ...reply.source, replayState: {
      ...assembler.replayState, response: { kind: "dsh-opencode", version: 1, protocol: "chat", provider: "opencode", model },
    } } };
    await collect(call.stream({ provider, model, messages: [user, damaged, result] }));
    assert.equal(bodies[1].messages[1].reasoning_content, "already checked the first file");
    for (const body of bodies.slice(1)) assert.equal(body.messages[1].tool_calls[0].id, body.messages[2].tool_call_id);
    for (const body of bodies.slice(2)) assert.equal(body.messages[1].reasoning_content, undefined);
    assert.equal(reply.source.provider, provider);
  } finally { await f.close(); }
});

test("OpenCode Zen heads pair with the exact Flash 1214 route on Zen and Go", async () => {
  const f = await fixture();
  try {
    for (const kind of ["opencode", "opencode-go"] as const) {
      const [name, baseURL, protocol] = CONNECTION_DEFAULTS[kind];
      const c = ConnectionSchema.parse({ id: `kiokuko-${kind}`, kind, name, baseURL, protocol });
      await f.service.save(c, (await f.service.list()).revision);
      await f.service.setKey(c.id, "fixture-key");
    }
    const { headWorker } = await f.service.list();
    const { heads, workers } = headWorker.candidates;
    assert.deepEqual(heads[0], { provider: "kiokuko-opencode", model: "gpt-6.3-astra" });
    assert.deepEqual(workers, ["kiokuko-opencode", "kiokuko-opencode-go"].map(provider => ({ provider, model: "deepseek-v4.1-flash" })));
    for (const model of ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"]) {
      const head = heads.find(b => b.provider === "kiokuko-opencode" && b.model === model);
      assert.ok(head, model);
      for (const worker of workers) {
        const pair: HeadWorkerConfiguration = { preset: headWorker.preset, head, worker };
        await f.service.selectHeadWorker(pair, "default", (await f.service.list()).revision);
        assert.deepEqual((await f.config.read()).defaultHeadWorker, pair);
      }
    }
  } finally { await f.close(); }
});

for (const kind of ['opencode', 'opencode-go'] as const) test(`${kind} publishes spaced search names without changing model selection IDs`, async () => {
  const f = await fixture();
  try {
    const [name, baseURL, protocol] = CONNECTION_DEFAULTS[kind];
    const c = ConnectionSchema.parse({ id: `kiokuko-${kind}`, kind, name, baseURL, protocol });
    await f.service.save(c, 0);
    await f.store.modify(credentialKey(c), async () => ({ type: 'api_key', key: 'fixture-key' }));
    const models = await f.adapter().listModels(c.id);
    const glm = models.find(m => m.id === 'glm-5.3');
    assert.ok(glm, 'the shipped OpenCode catalog includes GLM-5.3');
    assert.ok(glm.name.toLowerCase().includes('glm 5.3'), 'the native picker must receive the spaced search spelling');
    assert.ok(glm.name.toLowerCase().includes('glm-5.3'), 'the original search spelling must remain available');
    assert.equal(glm.provider, c.id);
    await f.service.select(c.id, glm.id, 'current', 'search-session');
    assert.deepEqual(f.selected, [{ id: 'search-session', binding: { provider: c.id, model: 'glm-5.3' } }]);
    assert.deepEqual(await f.service.models(c.id), models, 'Settings and the native picker share the same advertised names');
  } finally { await f.close(); }
});

test("all supported connection kinds register stable owned routes and custom protocols remain explicit", async () => {
  const f = await fixture();
  try {
    let revision = 0;
    for (const kind of CONNECTION_KINDS) {
      const [name, baseURL, protocol] = CONNECTION_DEFAULTS[kind];
      const value = ConnectionSchema.parse({ id: `kiokuko-${kind}`, kind, name, baseURL, protocol,
        models: ["custom", "infron", "ollama", "nous"].includes(kind) ? [model] : [] });
      await f.service.save(value, revision++);
      if (kind === "chatgpt") {
        assert.deepEqual(await f.service.models(value.id), []);
        continue; // Account-scoped catalog is exercised through sign-in below.
      }
      if (kind !== "ollama") await f.store.modify(credentialKey(value), async () => kind === "codex"
        ? { type: "oauth", access: "fixture-token", refresh: "fixture-refresh", expires: Date.now() + 60_000 }
        : { type: "api_key", key: "fixture-key" });
      const models = await f.service.models(value.id);
      assert.ok(models.every((m) => m.provider === value.id));
      assert.ok(models.length > 0, `${kind} has a usable shipped or explicitly registered catalog`);
    }
    assert.deepEqual(f.routes(), CONNECTION_KINDS.map((kind) => `kiokuko-${kind}`));
    assert.equal(CONNECTION_KINDS.includes("orcarouter" as any), false);
    for (const [protocol, api] of [["chat-completions", "openai-completions"], ["responses", "openai-responses"], ["messages", "anthropic-messages"]]) {
      const profile = connectionProfile(ConnectionSchema.parse({ ...connection("http://localhost:8080", "custom", "kiokuko-protocol"), protocol }));
      assert.equal(profile.api, api);
      assert.equal(profile.piProvider!.getModels()[0]!.api, api);
      assert.partialDeepStrictEqual(profile, { maxRequestImages: 50, requestImageBudgetCount: 20, maxImageBytes: 1048576, imageOffloadCountQuantum: 10 });
    }
    assert.throws(() => ConnectionSchema.parse({ ...connection("http://localhost:8080"), protocol: "responses" }));
    assert.doesNotMatch(JSON.stringify(await f.service.list()), /fixture-token|fixture-refresh|fixture-key/);
  } finally { await f.close(); }
});

test("a partial Web mount releases acquired routes and request hooks before a retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "models-mount-"));
  const previous = process.env.DSH_AUTH_CREDENTIALS;
  process.env.DSH_AUTH_CREDENTIALS = join(dir, "credentials.json");
  let released = 0, fail = true;
  const llm = {};
  const services: Record<string, unknown> = {
    profileContext: { name: "web", dir }, llm,
    connection: { fetch: { register: () => () => released++ } },
    commands: { register: () => { if (fail) throw new Error("registration failed"); return () => released++ } },
  };
  const ctx = { get: (name: string) => services[name], on: () => () => released++ } as any;
  try {
    await assert.rejects(mountKiokukoModels(ctx), /registration failed/);
    assert.equal(released, 2);
    fail = false;
    const close = await mountKiokukoModels(ctx);
    await close();
    assert.equal(released, 5);
  } finally {
    if (previous === undefined) delete process.env.DSH_AUTH_CREDENTIALS; else process.env.DSH_AUTH_CREDENTIALS = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test("profile connections and shared CLI authentication remain separate; no secrets in HTTP or selections", async () => {
  const f = await fixture();
  try {
    assert.deepEqual((await f.service.list()).connections, []);
    await f.service.save(connection("http://127.0.0.1:8080"), 0);
    assert.deepEqual(f.routes(), ["kiokuko-infron"]);
    assert.deepEqual(await f.service.models("kiokuko-infron"), []);
    const cli = new CredentialFile(f.store.path);
    await cli.modify("infron", async () => ({
      type: "api_key",
      key: "private-test-key",
    }));
    assert.equal((await f.service.models("kiokuko-infron")).length, 1);
    const response = await modelsResponse(
      f.service,
      new Request("http://localhost/api/kiokuko.models"),
    );
    assert.doesNotMatch(await response.text(), /private-test-key/);
    assert.doesNotMatch(
      await readFile(join(f.dir, "models.json"), "utf8"),
      /private-test-key/,
    );
    await f.service.select("kiokuko-infron", model.id, "current", "chat-a");
    assert.equal(f.defaults.length, 0);
    assert.equal(f.selected.length, 1);
    await f.service.select("kiokuko-infron", model.id, "default");
    assert.equal(f.defaults.length, 1);
    await assert.rejects(
      f.service.save(
        { ...connection("http://127.0.0.1:8080"), serviceTier: "flex" },
        0,
      ),
      /changed/,
    );
    await f.service.logout("kiokuko-infron");
    assert.equal(await cli.read("infron"), undefined);
    assert.equal((await stat(f.store.path)).mode & 0o777, 0o600);
  } finally {
    await f.close();
  }
  assert.equal(f.disposed(), true);
});
test("shared credential lock serializes concurrent token refresh and preserves unrelated providers", async () => {
  const f = await fixture();
  try {
    await f.store.modify("openai-codex", async () => ({
      type: "oauth",
      access: "old",
      refresh: "old",
      expires: 0,
    }));
    const cli = new CredentialFile(f.store.path);
    let calls = 0;
    await Promise.all(
      [f.store, cli].map((store) =>
        store.modify("openai-codex", async (current) => {
          if (current?.type === "oauth" && current.expires === 0) {
            calls++;
            await new Promise((r) => setTimeout(r, 20));
            return {
              type: "oauth",
              access: "new",
              refresh: "new",
              expires: 9999999999999,
            };
          }
          return current;
        }),
      ),
    );
    assert.equal(calls, 1);
    await cli.modify("deepseek", async () => ({
      type: "api_key",
      key: "other",
    }));
    await f.store.delete("openai-codex");
    assert.equal((await cli.read("deepseek"))?.type, "api_key");
  } finally {
    await f.close();
  }
});
test("actual registered PiAiAdapter freezes Infron tier at preparation and native retry; other providers are clean", async () => {
  const bodies: any[] = [],
    headers: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    bodies.push(body);
    headers.push(req.headers);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const part = body.messages.some((m: any) => m.role === "tool")
      ? { content: "Tool complete" }
      : { content: "Connected" };
    res.end(
      "data: " +
        JSON.stringify({
          id: "chat-1",
          object: "chat.completion.chunk",
          created: 1,
          model: model.id,
          provider: { service_tier: "standard" },
          choices: [
            {
              index: 0,
              delta: { role: "assistant", ...part },
              finish_reason: null,
            },
          ],
        }) +
        "\n\ndata: " +
        JSON.stringify({
          id: "chat-1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }) +
        "\n\ndata: [DONE]\n\n",
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as any).port,
    f = await fixture();
  try {
    const c = connection(`http://127.0.0.1:${port}/v1`);
    await f.service.save(c, 0);
    await f.service.setKey(c.id, "test-key");
    const signal = new AbortController().signal;
    f.service.bindRequest(signal, { provider: c.id, model: model.id }, 1, 0);
    const prepared = await f.adapter().prepareCall(c.id, model.id, signal);
    await f.service.save({ ...c, serviceTier: "flex" }, 1);
    const options = {
      provider: c.id,
      model: model.id,
      messages: [
        createUserMessage({
          content: [{ type: "text" as const, text: "hello" }],
          source: { kind: "user" as const },
        }),
      ],
      signal,
    };
    const first = await collect(prepared.stream(options));
    assert.ok(first.some((c) => c.type === "finish"));
    assert.equal(bodies[0].provider.service_tier, "standard");
    assert.equal(bodies[0].extra_body, undefined);
    f.service.bindRequest(signal, options, 1, 0);
    await collect(f.adapter().stream(options));
    assert.equal(
      bodies[1].provider.service_tier,
      "standard",
      "native retry re-preparation keeps its original route generation",
    );
    f.service.bindRequest(signal, options, 1, 1);
    await collect(f.adapter().stream(options));
    assert.equal(bodies[2].provider.service_tier, "flex");
    const status = (await f.service.list()).connections[0]!;
    assert.equal(status.lastRequestedTier, "flex");
    assert.equal(
      status.actualTier,
      "standard",
      "reported fallback differs from requested tier",
    );
    const other = connection(c.baseURL, "custom", "kiokuko-custom");
    await f.service.save(other, 2);
    await f.service.setKey(other.id, "other-key");
    await collect(f.adapter().stream({ ...options, provider: other.id }));
    assert.equal(bodies[3].provider, undefined);
    assert.ok(headers.every((h) => h.authorization?.startsWith("Bearer ")));
    assert.ok(headers.every((h) => h["user-agent"]));
  } finally {
    await f.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const rows: T[] = [];
  for await (const row of source) rows.push(row);
  return rows;
}

for (const kind of ["infron", "nous"] as const) {
  test(`${kind} saved gateway models expose exact thinking levels without refresh and preserve overrides`, async (t) => {
    const f = await fixture();
    try {
      const c = ConnectionSchema.parse({
        ...connection(CONNECTION_DEFAULTS[kind][1], kind, `kiokuko-${kind}`),
        models: [
          { ...model, id: "deepseek/deepseek-v4.1-flash" },
          { ...model, id: "z-ai/glm-5.3-flash" },
          { ...model, id: "openai/gpt-6-luna", reasoningEfforts: false },
          { ...model, id: "synthetic/unlisted" },
          { ...model, id: "synthetic/declared", reasoning: true, reasoningEfforts: { high: "custom-high" } },
        ],
      });
      // Simulate a config written before reasoning adoption existed.
      await f.config.write({ version: 1, revision: 1, connections: [c] }, 0);
      await f.service.close();
      const restored = new KiokukoModelsService({ llm: f.llm, config: f.config, credentials: f.store });
      t.after(() => restored.close());
      t.mock.method(globalThis, "fetch", async () => { throw new Error("startup must stay offline"); });
      await restored.start();
      await restored.setKey(c.id, "synthetic-key");
      const models = await restored.models(c.id) as import("@deepseek-ai/dsh-llm").LlmResolvedModelInfo[];
      assert.deepEqual(models.find(m => m.id === c.models[0]!.id)?.reasoning?.efforts.map(e => e.id), ["off", "low", "high", "max"]);
      assert.deepEqual(models.find(m => m.id === c.models[1]!.id)?.reasoning?.efforts.map(e => e.id), ["low", "high", "max"]);
      assert.equal(models.find(m => m.id === c.models[2]!.id)?.reasoning, undefined);
      assert.equal(models.find(m => m.id === c.models[3]!.id)?.reasoning, undefined);
      assert.deepEqual(models.find(m => m.id === c.models[4]!.id)?.reasoning?.efforts.map(e => e.id), ["high"]);
      const before = await f.config.read();
      assert.equal(before.connections[0]!.models[0]!.reasoning, false, "startup does not silently rewrite the config");
      const listed = (await restored.list()).connections[0]!;
      assert.equal(listed.models[0]!.reasoning, true, "settings and native picker agree");
      assert.equal(c.models[0]!.reasoning, false, "caller input stays untouched");
      await restored.save({ ...c, name: "Renamed gateway" }, 1);
      assert.ok((await restored.models(c.id) as import("@deepseek-ai/dsh-llm").LlmResolvedModelInfo[])[0]!.reasoning, "saving legacy rows retains adoption");
    } finally { await f.close(); }
  });
}

for (const kind of ["infron", "nous"] as const) test(`${kind} refresh adopts the shared catalog's thinking levels and keeps an explicit declaration`, async (t) => {
  const f = await fixture();
  try {
    const legacy = {
      id: "synthetic/legacy-reasoner",
      name: "Legacy reasoner",
      contextWindow: 65536,
      maxTokens: 8192,
      reasoning: true,
      image: false,
    };
    const c = ConnectionSchema.parse({
      ...connection("http://127.0.0.1:1/v1", kind),
      models: [legacy],
    });
    await f.service.save(c, 0);
    await f.service.setKey(c.id, "synthetic-key");
    f.discover(async () => [
      { id: "openai/gpt-6-luna", name: "GPT-6 Luna", contextWindow: 1_050_000, maxTokens: 128_000 },
      { id: "synthetic/unlisted-model", name: "Unlisted", contextWindow: 32768, maxTokens: 4096 },
      { id: legacy.id, name: legacy.name, contextWindow: 65536, maxTokens: 8192 },
    ]);
    t.mock.method(globalThis, "fetch", async () => {
      throw new Error("listing read is advisory");
    });
    await f.service.refresh(c.id);
    const stored = (await f.service.list()).connections[0]!.models;
    const luna = stored.find((m) => m.id === "openai/gpt-6-luna")!;
    assert.equal(luna.reasoning, true);
    assert.deepEqual(luna.reasoningEfforts, {
      off: "none",
      minimal: null,
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "max",
    });
    const unlisted = stored.find((m) => m.id === "synthetic/unlisted-model")!;
    assert.equal(unlisted.reasoning, false);
    assert.equal(unlisted.reasoningEfforts, undefined);
    const kept = stored.find((m) => m.id === legacy.id)!;
    assert.equal(kept.reasoning, true);
    assert.equal(kept.reasoningEfforts, undefined, "a legacy boolean row stays readable and unchanged");
  } finally {
    await f.close();
  }
});

for (const kind of ["infron", "nous"] as const) {
  test(`${kind} model selection exposes thinking levels and dispatches the selected effort`, async () => {
    const bodies: any[] = [];
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        "data: " +
          JSON.stringify({
            id: "chat-1",
            object: "chat.completion.chunk",
            created: 1,
            model: model.id,
            provider: { service_tier: "standard" },
            choices: [{ index: 0, delta: { role: "assistant", content: "Declared" }, finish_reason: null }],
          }) +
          "\n\ndata: " +
          JSON.stringify({
            id: "chat-1",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }) +
          "\n\ndata: [DONE]\n\n",
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port,
      f = await fixture();
    try {
      const c = ConnectionSchema.parse({
        ...connection(`http://127.0.0.1:${port}/v1`),
        kind,
        id: `kiokuko-${kind}-transport`,
        models: [{ ...model, id: "deepseek/deepseek-v4.1-flash" }],
      });
      await f.service.save(c, 0);
      await f.service.setKey(c.id, "synthetic-key");
      const info = (await f.adapter().listModels(c.id))[0]! as import("@deepseek-ai/dsh-llm").LlmResolvedModelInfo;
      assert.deepEqual(info.reasoning?.efforts.map((effort) => effort.id), ["off", "low", "high", "max"]);
      const options = {
        provider: c.id,
        model: info.id,
        messages: [createUserMessage({ content: [{ type: "text" as const, text: "hello" }], source: { kind: "user" as const } })],
      };
      await collect(f.adapter().stream({ ...options, reasoningEffort: "high" as any }));
      assert.deepEqual(bodies[0].reasoning, { effort: "high" });
      assert.equal(bodies[0].reasoning_effort, undefined);
      if (kind === "infron") assert.deepEqual(bodies[0].provider, { service_tier: "standard" });
      await collect(f.adapter().stream({ ...options, reasoningEffort: "off" as any }));
      assert.deepEqual(bodies[1].reasoning, { effort: "none" }, "off sends the catalog's declared wire value");
      if (kind === "infron") assert.deepEqual(bodies[1].provider, { service_tier: "standard" });
    } finally {
      await f.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
}

test("custom Responses and Messages send their actual protocol bodies and complete streamed output", async () => {
  const requests: Array<{path:string;body:any;headers:any}> = [];
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    requests.push({path:req.url!,body:JSON.parse(text),headers:req.headers});
    res.writeHead(200, {"content-type":"text/event-stream"});
    const item = {id:"msg_fixture",type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"PROTOCOL CONNECTED",annotations:[]}]};
    const events = req.url!.endsWith("/responses") ? [
      {type:"response.created",response:{id:"resp_fixture"}},
      {type:"response.output_item.added",output_index:0,item:{...item,content:[]}},
      {type:"response.output_text.delta",output_index:0,content_index:0,delta:"PROTOCOL CONNECTED"},
      {type:"response.output_item.done",output_index:0,item},
      {type:"response.completed",response:{id:"resp_fixture",status:"completed",output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}}},
    ] : [
      {type:"message_start",message:{id:"msg_fixture",type:"message",role:"assistant",model:model.id,content:[],usage:{input_tokens:1,output_tokens:0}}},
      {type:"content_block_start",index:0,content_block:{type:"text",text:""}},
      {type:"content_block_delta",index:0,delta:{type:"text_delta",text:"PROTOCOL CONNECTED"}},
      {type:"content_block_stop",index:0},
      {type:"message_delta",delta:{stop_reason:"end_turn",stop_sequence:null},usage:{output_tokens:1}},
      {type:"message_stop"},
    ];
    res.end(events.map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const f = await fixture();
  try {
    const baseURL = `http://127.0.0.1:${(server.address() as any).port}/v1`;
    for (const [revision,protocol] of ["responses","messages"].entries()) {
      const c = ConnectionSchema.parse({...connection(baseURL,"custom",`kiokuko-${protocol}`),protocol});
      await f.service.save(c, revision);
      await f.service.setKey(c.id,"protocol-key");
      const chunks = await collect(f.adapter().stream({provider:c.id,model:model.id,messages:[createUserMessage({content:[{type:"text",text:"hello"}],source:{kind:"user"}})]}));
      assert.ok(chunks.some(chunk=>chunk.type==="finish"));
      assert.match(JSON.stringify(chunks),/PROTOCOL CONNECTED/);
    }
    assert.deepEqual(requests.map(r=>new URL(r.path,"http://localhost").pathname),["/v1/responses","/v1/messages"]);
    assert.ok(Array.isArray(requests[0]!.body.input));
    assert.ok(Array.isArray(requests[1]!.body.messages));
    assert.equal(requests[0]!.headers.authorization,"Bearer protocol-key");
    assert.equal(requests[1]!.headers["x-api-key"],"protocol-key");
    assert.ok(requests.every(r=>r.body.provider===undefined&&r.body.extra_body===undefined));
  } finally {
    await f.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(()=>resolve()));
  }
});

test("failed config saves roll back live registrations and secrets never enter a failure response", async (t) => {
  const f = await fixture();
  try {
    const original = f.config.write.bind(f.config);
    const failing = t.mock.method(f.config, "write", async () => {
      throw new Error("write denied private-canary");
    });
    await assert.rejects(
      f.service.save(connection("http://127.0.0.1:8080"), 0),
      /write denied/,
    );
    assert.deepEqual((await f.service.list()).connections, []);
    assert.deepEqual(f.routes(), []);
    failing.mock.restore();
    f.config.write = original;
    await f.service.save(connection("http://127.0.0.1:8080"), 0);
    t.mock.method(f.store, "modify", async () => {
      throw new Error("write denied private-canary");
    });
    const response = await modelsResponse(
      f.service,
      new Request("http://localhost/api/kiokuko.models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          op: "key",
          id: "kiokuko-infron",
          key: "private-canary",
        }),
      }),
    );
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /private-canary/);
    const crossSite = await modelsResponse(
      f.service,
      new Request("http://internal/api/kiokuko.models", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://evil.test",
          host: "localhost",
        },
        body: "{}",
      }),
    );
    assert.equal(crossSite.status, 403);
  } finally {
    await f.close();
  }
});

test("shared Nous device OAuth supports cancellation, re-login, CLI visibility and logout without token disclosure", async (t) => {
  const f = await fixture();
  let authorized = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith("/device/code"))
        return Response.json({
          device_code: "device-fixture",
          user_code: "USER-CODE",
          verification_uri: "https://example.com/login",
          verification_uri_complete: "https://example.com/login?code=USER-CODE",
          expires_in: 600,
          interval: 1,
        });
      assert.ok(url.endsWith("/oauth/token"));
      return authorized
        ? Response.json({
            access_token: "secret-access-canary",
            refresh_token: "secret-refresh-canary",
            expires_in: 3600,
          })
        : Response.json({ error: "authorization_pending" }, { status: 400 });
    },
  );
  try {
    const c = connection("http://127.0.0.1:8080", "nous", "kiokuko-nous");
    await f.service.save(c, 0);
    const cancelled = f.service.startLogin(c.id);
    await until(() => f.service.authStatus(cancelled).events.length > 0);
    f.service.cancel(cancelled);
    await until(() => f.service.authStatus(cancelled).status === "cancelled");
    assert.equal(await f.store.read("nous"), undefined);
    authorized = true;
    const next = f.service.startLogin(c.id);
    await until(() => f.service.authStatus(next).status === "success");
    assert.equal(
      (await new CredentialFile(f.store.path).read("nous"))?.type,
      "oauth",
    );
    assert.doesNotMatch(
      JSON.stringify(f.service.authStatus(next)),
      /secret-access-canary|secret-refresh-canary/,
    );
    assert.doesNotMatch(
      JSON.stringify(await f.service.list()),
      /secret-access-canary|secret-refresh-canary/,
    );
    await f.service.logout(c.id);
    assert.equal(
      await new CredentialFile(f.store.path).read("nous"),
      undefined,
    );
  } finally {
    await f.close();
  }
});
test("discovery adopts an id-only listing with the adapter defaults and keeps disclosed capacities", async () => {
  const f = await fixture();
  try {
    const c = ConnectionSchema.parse({
      id: "kiokuko-gateway",
      kind: "custom",
      name: "Gateway",
      baseURL: "https://gateway.example/v1",
      protocol: "chat-completions",
      models: [],
    });
    await f.service.save(c, 0);
    await assert.rejects(f.service.refresh(c.id), /signed out/);
    await f.service.setKey(c.id, "private-gateway-key");
    f.discover(async (request) => {
      assert.deepEqual(request, {
        baseURL: "https://gateway.example/v1",
        api: "openai-completions",
        apiKey: "private-gateway-key",
      });
      return [
        { id: "gateway-small" },
        {
          id: "gateway-large",
          name: "Gateway Large",
          contextWindow: 200000,
          maxTokens: 8192,
          inputModalities: ["text", "image"],
        },
        {
          id: "gateway-huge",
          name: "Gateway Huge",
          contextWindow: 204800,
          maxTokens: 262144,
        },
        {
          id: "gateway-1m",
          name: "Gateway 1M",
          contextWindow: 1048576,
          maxTokens: 262144,
        },
      ];
    });
    await f.service.refresh(c.id);
    assert.equal(f.asked.length, 1);
    const stored = (await f.config.read()).connections[0]!;
    assert.deepEqual(stored.models, [
      {
        id: "gateway-small",
        name: "gateway-small",
        contextWindow: 262144,
        maxTokens: 31744,
        reasoning: false,
        image: false,
      },
      {
        id: "gateway-large",
        name: "Gateway Large",
        contextWindow: 200000,
        maxTokens: 7168,
        reasoning: false,
        image: true,
      },
      {
        id: "gateway-huge",
        name: "Gateway Huge",
        contextWindow: 204800,
        maxTokens: 203776,
        reasoning: false,
        image: false,
      },
      {
        id: "gateway-1m",
        name: "Gateway 1M",
        contextWindow: 1048576,
        maxTokens: 261120,
        reasoning: false,
        image: false,
      },
    ]);
    // A 1M window stays 1M, and no request asks for the advertised maximum.
    const profile = connectionProfile(stored);
    assert.equal(profile.configuredMaxTokens.get("gateway-1m"), 32768);
    assert.equal(profile.configuredMaxTokens.get("gateway-huge"), 32768);
    assert.equal(profile.configuredMaxTokens.get("gateway-large"), 7168);
    assert.equal(profile.configuredMaxTokens.get("gateway-small"), 31744);
  } finally {
    await f.close();
  }
});

for (const kind of ["infron", "nous"] as const) {
  for (const shape of ["top-level", "architecture"] as const) {
    test(`${kind} ${shape} image listing reaches selection and actual image transport`, async () => {
      const bodies: any[] = [];
      const disclose = (input: string[]) => shape === "top-level"
        ? { input_modalities: input }
        : { architecture: { input_modalities: input } };
      const server = createServer(async (req, res) => {
        if (req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [
            { id: "z-ai/glm-5.3-flash", ...disclose(["text", "image", "video"]) },
            { id: "plain-model", ...disclose(["text"]) },
            { id: "video-only", ...disclose(["text", "video"]) },
          ] }));
          return;
        }
        assert.equal(req.url, "/v1/chat/completions");
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        bodies.push(JSON.parse(Buffer.concat(chunks).toString()));
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end('data: {"id":"media-fixture","choices":[{"index":0,"delta":{"content":"received"},"finish_reason":null}]}\n\ndata: {"id":"media-fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG9sAAAAASUVORK5CYII=", "base64");
      const image: import("@deepseek-ai/dsh-attachment").ImageAttachmentRef = {
        attachmentId: "a".repeat(64) as import("@deepseek-ai/dsh-attachment").AttachmentId,
        mediaType: "image/png", bytes: png.length, width: 1, height: 1,
      };
      let reads = 0;
      const f = await fixture(() => ({ async readImageRequest(ref, target) {
        reads++;
        assert.deepEqual(ref, image);
        const budget = "maxImageBytes" in target
          ? { maxImageBytes: 786432, imageTargetBytes: 786432 } // 20 MiB / 20 images, after base64 overhead
          : { maxBytes: 1048576 };
        assert.deepEqual(target, { width: 1, height: 1, ...budget });
        return { attachment: ref, variantId: "b".repeat(64) as any, data: png,
          mediaType: "image/png", bytes: png.length, width: 1, height: 1,
          depth: "uchar", space: "srgb", hasAlpha: true };
      } }));
      try {
        const c = ConnectionSchema.parse({ ...connection(`http://127.0.0.1:${(server.address() as any).port}/v1`),
          kind, id: `kiokuko-${kind}-media`, models: [] });
        await f.service.save(c, 0);
        await f.service.setKey(c.id, "synthetic-key");
        f.discover(async () => [{ id: "z-ai/glm-5.3-flash" }, { id: "plain-model" }, { id: "video-only" }]);
        await f.service.refresh(c.id);
        const available = await f.service.models(c.id);
        assert.deepEqual(available.map(m => [m.id, m.inputModalities]), [
          ["z-ai/glm-5.3-flash", ["text", "image"]], ["plain-model", ["text"]], ["video-only", ["text"]],
        ], "gateway video disclosure must not advertise unsupported native video input");
        await f.service.select(c.id, "z-ai/glm-5.3-flash", "current", "media-session");
        assert.deepEqual(f.selected, [{ id: "media-session", binding: { provider: c.id, model: "z-ai/glm-5.3-flash" } }]);
        const options = { provider: c.id, model: "z-ai/glm-5.3-flash", messages: [createUserMessage({
          content: [{ type: "text", text: "Describe this image" }, { type: "image", attachment: image }],
          source: { kind: "user" },
        })] };
        const result = await collect(f.adapter().stream(options));
        assert.ok(result.some(chunk => chunk.type === "finish"));
        assert.equal(reads, 1);
        assert.equal(bodies.length, 1);
        assert.equal(bodies[0].model, "z-ai/glm-5.3-flash");
        const parts = bodies[0].messages.flatMap((m: any) => Array.isArray(m.content) ? m.content : []);
        assert.deepEqual(parts.filter((part: any) => part.type === "image_url").map((part: any) => part.image_url.url),
          [`data:image/png;base64,${png.toString("base64")}`]);
        await assert.rejects(collect(f.adapter().stream({ ...options, model: "plain-model" })),
          (error: any) => error.code === "UNSUPPORTED_CONTENT");
        assert.equal(reads, 1, "text-only rejection precedes attachment reads");
        assert.equal(bodies.length, 1, "text-only rejection sends no network request");
      } finally {
        await f.close();
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      }
    });
  }
}

test("an Infron refresh stores image capability the gateway listing publishes", async () => {
  const requests: Array<{ url: string | undefined; authorization: string | string[] | undefined }> = [];
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/models") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not a listing request" }));
      return;
    }
    requests.push({ url: req.url, authorization: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        data: [
          { id: "z-ai/glm-5.3-flash", input_modalities: ["text", "image", "video"] },
          { id: "z-ai/glm-5-turbo", input_modalities: ["text"] },
          { id: "plain-model" },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const f = await fixture();
  try {
    const c = ConnectionSchema.parse({
      id: "kiokuko-infron",
      kind: "infron",
      name: "Infron",
      baseURL: `http://127.0.0.1:${(server.address() as any).port}/v1`,
      protocol: "chat-completions",
      models: [],
    });
    await f.service.save(c, 0);
    await f.service.setKey(c.id, "fixture-key");
    f.discover(async (request) => {
      assert.equal(request.provider, undefined, "a moved base URL is interrogated, not answered from the catalog");
      assert.equal(request.baseURL, c.baseURL);
      assert.equal(request.apiKey, "fixture-key");
      return [
        { id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 1_000_000, maxTokens: 131_100 },
        { id: "z-ai/glm-5-turbo", name: "GLM 5 Turbo" },
        { id: "plain-model", name: "Plain Model" },
      ];
    });
    await f.service.refresh(c.id);
    assert.deepEqual(requests, [
      { url: "/v1/models", authorization: "Bearer fixture-key" },
    ]);
    const stored = (await f.config.read()).connections[0]!;
    assert.deepEqual(stored.models.map((m) => [m.id, m.image]), [
      ["z-ai/glm-5.3-flash", true],
      ["z-ai/glm-5-turbo", false],
      ["plain-model", false],
    ]);
    assert.deepEqual(
      connectionProfile(stored).piProvider!.getModels().map((m) => [m.id, m.input]),
      [
        ["z-ai/glm-5.3-flash", ["text", "image"]],
        ["z-ai/glm-5-turbo", ["text"]],
        ["plain-model", ["text"]],
      ],
      "the stored capability must reach the request path in the Pi provider's own spelling",
    );
  } finally {
    await f.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("an Infron listing refusal keeps a registered image capability and adopts new rows text-only", async () => {
  const listings: Array<string | undefined> = [];
  const server = createServer(async (req, res) => {
    listings.push(req.url);
    res.writeHead(500);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const f = await fixture();
  try {
    const id = "z-ai/glm-5.3-flash";
    const c = ConnectionSchema.parse({
      id: "kiokuko-infron",
      kind: "infron",
      name: "Infron",
      baseURL: `http://127.0.0.1:${(server.address() as any).port}/v1`,
      protocol: "chat-completions",
      models: [{ id, name: "GLM 5.3 Flash", contextWindow: 1_000_000, maxTokens: 131_072, reasoning: false, image: true }],
    });
    await f.service.save(c, 0);
    await f.service.setKey(c.id, "fixture-key");
    f.discover(async () => [{ id }, { id: "second-model", name: "Second" }]);
    await f.service.refresh(c.id);
    const stored = (await f.config.read()).connections[0]!;
    assert.deepEqual(stored.models.map((m) => [m.id, m.image]), [
      [id, true],
      ["second-model", false],
    ]);
    assert.deepEqual(listings, ["/v1/models"]);
  } finally {
    await f.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("request budgets remain bounded with missing or invalid adapter capacity metadata", () => {
  for (const missing of [undefined, null, NaN, Infinity, -1, 0, 1.5, "204800", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(requestMaxTokens(missing, missing), 32768);
    assert.equal(requestMaxTokens(missing, 1024), 1024);
    assert.equal(requestMaxTokens(512, missing), 512);
    assert.equal(requestMaxTokens(missing, missing, 128), 128);
  }
  for (const invalid of [NaN, Infinity, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => requestMaxTokens(32768, 1048576, invalid), /positive safe integer/);
  assert.equal(requestMaxTokens(4096, 2048, 8192), 2048);
});

test("managed adapter calls enforce the request budget on the wire without changing model capacities", async () => {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    requests.push(JSON.parse(raw));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ id: "budget", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const f = await fixture();
  try {
    const c = ConnectionSchema.parse({ ...connection(`http://127.0.0.1:${(server.address() as any).port}/v1`),
      models: [{ ...model, maxTokens: 262144 }, { ...model, id: "small-output", maxTokens: 4096 }] });
    await f.service.save(c, 0);
    await f.service.setKey(c.id, "budget-fixture-key");
    const saved = await f.config.read();
    const options = { provider: c.id, model: model.id,
      messages: [createUserMessage({ content: [{ type: "text", text: "hello" }], source: { kind: "user" } })] };
    const prepared = await f.adapter().prepareCall(c.id, model.id);
    for (const request of [options, { ...options, maxTokens: 225150 }, { ...options, maxTokens: 128 }]) {
      await collect(f.adapter().stream(request));
      await collect(prepared.stream(request));
    }
    await collect(f.adapter().stream({ ...options, model: "small-output" }));
    assert.deepEqual(requests.map(r => r.max_completion_tokens ?? r.max_tokens), [32768, 32768, 32768, 32768, 128, 128, 4096]);
    assert.equal(prepared.model.context?.contextWindow, model.contextWindow);
    assert.deepEqual(await f.config.read(), saved, "request budgeting never rewrites advertised capacities");
    assert.equal("maxTokens" in options, false, "caller-owned options remain unchanged");
    for (const maxTokens of [0, -1, NaN, Infinity, 1.5]) {
      await assert.rejects(collect(f.adapter().stream({ ...options, maxTokens })), /positive safe integer/);
      assert.throws(() => prepared.stream({ ...options, maxTokens }), /positive safe integer/);
    }
    assert.equal(requests.length, 7, "invalid caller budgets never reach the provider");
    await f.service.save({ ...c, models: [{ ...model, maxTokens: 1024 }] }, saved.revision);
    await collect(prepared.stream(options));
    await collect(f.adapter().stream(options));
    assert.deepEqual(requests.slice(-2).map(r => r.max_completion_tokens ?? r.max_tokens), [32768, 1024],
      "a prepared call retains its budget generation while new calls use the edited limit");
  } finally {
    await f.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

for (const [ceiling, expectedCap] of [
  ["max_model_len=max_total_tokens=204800", 203776],
  ["max_model_len=204800", 203776],
  ["max_model_len=16384", 15360],
] as const) test(`a streamed provider rejection (${ceiling}) lowers only that model's output cap`, async () => {
  let detail = `max_completion_tokens=227398 cannot be greater than ${ceiling}. Please request fewer output tokens.`;
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    requests.push(JSON.parse(text));
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: detail } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const f = await fixture();
  const chat = () =>
    collect(
      f.adapter().stream({
        provider: "kiokuko-infron",
        model: model.id,
        messages: [
          createUserMessage({
            content: [{ type: "text", text: "hello" }],
            source: { kind: "user" },
          }),
        ],
      }),
    );
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
      c = ConnectionSchema.parse({
        id: "kiokuko-infron",
        kind: "infron",
        name: "Infron",
        baseURL: url,
        protocol: "chat-completions",
        models: [{ ...model, contextWindow: 1048576, maxTokens: 262144 }, { ...model, id: "untouched-model" }],
      });
    await f.service.save(c, 0);
    const other = connection(url, "custom", "kiokuko-other");
    await f.service.save(other, 1);
    await f.service.setKey(c.id, "private-infron-key");
    const failed = async () => {
      const count = requests.length;
      const chunks = await chat();
      const finish = chunks.find(chunk => chunk.type === "finish");
      assert.equal(finish?.reason.kind, "error");
      assert.ok(finish?.reason.kind === "error");
      assert.ok(finish.reason.failure.message.includes(detail), "the original provider failure reaches the caller");
      assert.equal(requests.length, count + 1, "learning never retries the failed call");
    };
    await failed();
    const document = await f.config.read();
    const stored = document.connections.find(value => value.id === c.id)!;
    assert.equal(stored.models[0]!.maxTokens, expectedCap);
    assert.equal(stored.models[0]!.contextWindow, 1048576);
    assert.deepEqual(stored.models[1], c.models[1]);
    assert.deepEqual(document.connections.find(value => value.id === other.id), other);
    // The same or a higher ceiling is not an upward rewrite.
    await failed();
    assert.equal(requests[1].max_completion_tokens ?? requests[1].max_tokens, Math.min(expectedCap, 32768),
      "the next bare adapter call uses the learned cap within the request budget");
    assert.equal((await f.adapter().resolveModel(c.id, model.id)).defaultMaxTokens, Math.min(expectedCap, 32768),
      "the native caller's default output budget also stays below the learned cap");
    assert.deepEqual(await f.config.read(), document);
    detail = "max_completion_tokens cannot be greater than max_model_len=262144";
    await failed();
    assert.deepEqual(await f.config.read(), document);
    detail = "max_completion_tokens is invalid; no deployment limit was disclosed";
    await failed();
    assert.deepEqual(await f.config.read(), document);
  } finally {
    await f.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a standard endpoint is discovered as its catalog route and an edited one over the wire", async () => {
  const f = await fixture();
  try {
    const openai = ConnectionSchema.parse({
      id: "kiokuko-openai",
      kind: "openai",
      name: "OpenAI API",
      baseURL: "https://api.openai.com/v1",
      protocol: "responses",
      models: [],
    });
    await f.service.save(openai, 0);
    await f.service.setKey(openai.id, "private-openai-key");
    f.discover(async () => [
      { id: "gpt-5", name: "GPT-5", contextWindow: 400000, maxTokens: 128000 },
    ]);
    await f.service.refresh(openai.id);
    assert.deepEqual(f.asked[0], {
      provider: "openai",
      baseURL: "https://api.openai.com/v1",
      api: "openai-responses",
      apiKey: "private-openai-key",
    });
    await f.service.save(
      { ...openai, baseURL: "https://proxy.example/v1" },
      (await f.config.read()).revision,
    );
    await f.service.refresh(openai.id);
    assert.deepEqual(f.asked[1], {
      baseURL: "https://proxy.example/v1",
      api: "openai-responses",
      apiKey: "private-openai-key",
    });
  } finally {
    await f.close();
  }
});

test("a failed discovery keeps the saved connection and reports a bounded cause to the browser", async () => {
  const f = await fixture();
  try {
    const c = ConnectionSchema.parse({
      id: "kiokuko-gateway",
      kind: "custom",
      name: "Gateway",
      baseURL: "https://gateway.example/v1",
      protocol: "chat-completions",
      models: [model],
    });
    await f.service.save(c, 0);
    await f.service.setKey(c.id, "private-gateway-key");
    f.discover(async () => {
      throw Object.assign(
        new Error(
          "https://gateway.example/v1/models answered 401; check the API key",
        ),
        { code: "DISCOVERY_FAILED" },
      );
    });
    await assert.rejects(
      f.service.refresh(c.id),
      /Model discovery failed: .*answered 401/,
    );
    assert.deepEqual((await f.config.read()).connections[0]!.models, [model]);
    const response = await modelsResponse(
      f.service,
      new Request("http://localhost/api/kiokuko.models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "refresh", id: c.id }),
      }),
    );
    assert.equal(response.status, 400);
    assert.match(
      ((await response.json()) as { error: string }).error,
      /Model discovery failed: .*answered 401/,
    );
    f.discover(async () => {
      throw Object.assign(new Error("no model discovery is registered"), {
        code: "NO_DISCOVERY",
      });
    });
    await assert.rejects(
      f.service.refresh(c.id),
      /Model discovery is unavailable in this profile/,
    );
  } finally {
    await f.close();
  }
});

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    assert.ok(Date.now() < deadline, "operation must settle");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('plugin shutdown aborts and drains an active provider stream before releasing its registration',async()=>{
  let requested!:()=>void;
  const received=new Promise<void>(resolve=>{requested=resolve});
  const server=createServer(async(req,res)=>{for await(const _part of req){}res.writeHead(200,{'content-type':'text/event-stream'});res.flushHeaders();requested()});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const f=await fixture();
  try{
    const c=connection(`http://127.0.0.1:${(server.address() as {port:number}).port}/v1`);
    await f.service.save(c,0);await f.service.setKey(c.id,'fixture-key');
    let settled=false;
    const streaming=collect(f.adapter().stream({provider:c.id,model:model.id,messages:[createUserMessage({content:[{type:'text',text:'hello'}],source:{kind:'user'}})]})).finally(()=>{settled=true});
    await received;await f.service.close();await streaming;
    assert.equal(settled,true);assert.equal(f.disposed(),true);
    await assert.rejects(collect(f.adapter().stream({provider:c.id,model:model.id,messages:[]})));
  }finally{await f.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))}
})


test("model wrapper delegates alpha.3 image budgets and preserves the alpha.2 fallback", async () => {
  const f = await fixture();
  try {
    const value = connection("http://127.0.0.1:41001", "ollama", "kiokuko-images");
    await f.service.save(value, 0);
    const adapter = f.adapter() as LlmAdapter & { imageRequestTarget: (id:string, model:string, image:any) => unknown; routes: Map<string, any> };
    const route = adapter.routes.get(value.id);
    const image = { width:2048, height:1024, bytes:900000, id:'fixture-image', mediaType:'image/png' };
    const target = {width:512, height:256, maxImageBytes:120000, imageTargetBytes:60000};
    const calls:unknown[]=[];
    route.adapter.imageRequestTarget = (provider:string, model:string, received:unknown) => {
      calls.push([provider, model, received]); return target;
    };
    assert.strictEqual(adapter.imageRequestTarget(value.id, 'fixture', image), target);
    assert.deepEqual(calls, [[route.underlying, 'fixture', image]]);
    delete route.adapter.imageRequestTarget;
    // alpha.2 has no prototype capability; this models its older shape explicitly.
    const prior = route.adapter.imageRequestTarget;
    route.adapter.imageRequestTarget = undefined;
    assert.deepEqual(adapter.imageRequestTarget(value.id, 'fixture', image), {width:2048,height:1024,maxBytes:900000,maxImageBytes:900000,imageTargetBytes:900000});
    route.adapter.imageRequestTarget = prior;
  } finally { await f.close(); }
});

test("model listing with no credential stays empty and a stored key enables the same route", async () => {
  const f = await fixture();
  try {
    const value = connection("http://127.0.0.1:41002", "custom", "kiokuko-key-state");
    await f.service.save(value, 0);
    assert.deepEqual(await f.service.models(value.id), []);
    await f.store.modify(credentialKey(value), async () => ({type:'api_key',key:'fixture-key'}));
    const models = await f.service.models(value.id);
    assert.ok(models.some(m => m.id === model.id && m.provider === value.id));
    assert.doesNotMatch(JSON.stringify(await f.service.list()), /fixture-key/);
  } finally { await f.close(); }
});

test('a saved provider is restored on CLI startup without a Web connection or credential mutation', async () => {
  const f = await fixture(), c = connection('http://127.0.0.1:8123', 'custom', 'kiokuko-saved-cli')
  let close: (() => Promise<void>) | undefined
  try {
    await f.service.save(c, 0)
    await f.service.close()
    const before = await readFile(f.config.path, 'utf8')
    const ctx = { get: (name: string) => (({profileContext:{name:'dsh-cli',dir:f.dir},llm:f.llm} as Record<string, unknown>)[name]), on:()=>()=>{} } as any
    // Use the normal profile filename written by Kiokuko Models.
    await new ModelsConfigStore(join(f.dir, 'kiokuko-models.json')).write(JSON.parse(before), 0)
    close = await mountKiokukoModels(ctx)
    assert.ok(f.routes().includes(c.id), 'saved native provider must exist before resuming the CLI conversation')
    await f.llm.resolveCallConfig({provider:c.id,model:model.id})
    assert.equal(await readFile(f.config.path, 'utf8'), before)
    assert.deepEqual(await f.store.list(), [])
  } finally { await close?.(); await f.close() }
})

test('the bundle gives saved model registration an independent lifecycle from Kiokuko execution', async () => {
  const { parse } = await import('yaml')
  const rows = parse(await readFile(new URL('../../../dsh/cordis.patch.yml', import.meta.url), 'utf8')).flatMap((row:any)=>row.insert??[])
  assert.ok(rows.some((row:any)=>row.id==='kiokuko-models'&&row.name==='kiokuko-dsh/models'), 'a failed execution plugin must not remove the model provider used by saved conversations')
})

test('saved provider registration survives a sibling execution plugin startup failure', async () => {
  const f = await fixture(), c = connection('http://127.0.0.1:8123', 'custom', 'kiokuko-saved-after-failure')
  const { Context } = await import('@deepseek-ai/cordis')
  const models = await import('../../../src/dsh/models/index.js')
  const ctx = new Context()
  try {
    await f.service.save(c, 0); await f.service.close()
    await new ModelsConfigStore(join(f.dir, 'kiokuko-models.json')).write(await f.config.read(), 0)
    ctx.provide('profileContext', {name:'dsh-cli',dir:f.dir} as never)
    ctx.provide('llm', f.llm as never)
    ctx.provide('commands', {} as never)
    await ctx.plugin(models)
    await assert.rejects(async () => { await ctx.plugin({name:'failed-execution-fixture',async apply(){throw new Error('synthetic execution startup failure')}}) }, /synthetic execution startup failure/)
    assert.ok(f.routes().includes(c.id))
    await f.llm.resolveCallConfig({provider:c.id,model:model.id})
  } finally { await ctx.fiber.dispose(); await f.close() }
})

test("ChatGPT plan connections accept only the official Responses endpoint", () => {
  const c = { id: "kiokuko-chatgpt", kind: "chatgpt", name: "ChatGPT", baseURL: "https://api.openai.com/v1", protocol: "responses" };
  assert.ok(ConnectionSchema.safeParse(c).success);
  assert.equal(ConnectionSchema.safeParse({...c, protocol: "chat-completions"}).success, false);
  assert.equal(ConnectionSchema.safeParse({...c, baseURL: "https://proxy.example/v1"}).success, false);
});

test("ChatGPT DevKit login discovers plan models, streams a DSH chat and disconnects", async t => {
  // Exercise the actual SDK, loopback callback and DSH adapter without a personal login.
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const issuer = "https://auth.openai.com";
  const clientId = "fixture_registration";
  const key = await crypto.subtle.generateKey({name:"AES-GCM", length:256}, false, ["encrypt","decrypt"]);
  const f = await fixture(undefined, (storageDir, openBrowser) => createChatGPT({
    appId: "fixture", appName: "Kiokuko DSH", redirectPort: 0, storageDir, openBrowser,
    credentialEncryption: {
      id:"test-aes", isAvailable: () => true,
      async encrypt(text) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        return Buffer.concat([iv, Buffer.from(await crypto.subtle.encrypt({name:"AES-GCM",iv}, key, Buffer.from(text)))]);
      },
      async decrypt(bytes) {
        return Buffer.from(await crypto.subtle.decrypt({name:"AES-GCM",iv:Uint8Array.from(bytes.subarray(0,12))},key,Uint8Array.from(bytes.subarray(12)))).toString();
      },
    },
  }));
  const fetchCallback = globalThis.fetch;
  let nonce = "", requests = 0, revoked = false;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/.well-known/openid-configuration")) return Response.json({issuer, authorization_endpoint:issuer+"/authorize", token_endpoint:issuer+"/token", jwks_uri:issuer+"/keys", revocation_endpoint:issuer+"/revoke"});
    if (url === issuer+"/keys") return Response.json({ keys:[{...await exportJWK(publicKey), kid:"test", alg:"RS256"}] });
    if (url === issuer+"/token") return Response.json({id_token:await new SignJWT({nonce}).setIssuedAt().setIssuer(issuer).setSubject("fixture").setAudience(clientId).setExpirationTime("1h").setProtectedHeader({alg:"RS256",kid:"test"}).sign(privateKey),
      token_type:"Bearer",scope:"openid offline_access chatgpt.tokens.use.direct",access_token:"only-inside-sdk",refresh_token:"fixture-refresh",expires_in:3600});
    if (url === issuer+"/revoke") { revoked = true; return new Response(null,{status:200}); }
    assert.equal(new Headers(init?.headers).get("authorization"),"Bearer only-inside-sdk");
    if (url === "https://api.openai.com/v1/models") return Response.json({models:[
      {slug:"gpt-6-luna",display_name:"My plan model",visibility:"list"},
      {slug:"hidden",display_name:"Hidden",visibility:"hide"}]});
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(init?.redirect,"error");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.store,false);
    assert.equal(body.max_output_tokens,undefined);
    assert.equal(body.model,"gpt-6-luna");
    assert.match(JSON.stringify(body.input), /hello/);
    requests++;
    const item = {id:"msg_fixture",type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"SIGNED IN",annotations:[]}]};
    const events = [
      {type:"response.created",response:{id:"resp_fixture"}},
      {type:"response.output_item.added",output_index:0,item:{...item,content:[]}},
      {type:"response.output_text.delta",output_index:0,content_index:0,delta:"SIGNED IN"},
      {type:"response.output_item.done",output_index:0,item},
      {type:"response.completed",response:{id:"resp_fixture",status:"completed",output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}},
    ];
    return new Response(events.map(e => "event: "+e.type+"\ndata: "+JSON.stringify(e)+"\n\n").join(""), {headers:{"content-type":"text/event-stream"}});
  });
  try {
    const id = "kiokuko-chatgpt";
    await f.service.save({id,kind:"chatgpt",name:"ChatGPT",baseURL:"https://api.openai.com/v1",protocol:"responses"},0);
    const run = f.service.startLogin(id);
    await t.waitFor(() => assert.ok(f.service.authStatus(run).events.length > 0, f.service.authStatus(run).error), {timeout:5000});
    const event = f.service.authStatus(run).events[0]!;
    assert.equal(event.type,"auth_url");
    const authorization = new URL(event.url);
    nonce = authorization.searchParams.get("nonce")!;
    assert.equal(authorization.searchParams.get("agent_name_hint"),"Kiokuko DSH");
    const callback = new URL(authorization.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state",authorization.searchParams.get("state")!);
    callback.searchParams.set("client_id", clientId);
    callback.searchParams.set("code","fixture-code");
    assert.equal((await fetchCallback(callback)).status,200);
    await t.waitFor(() => assert.notEqual(f.service.authStatus(run).status, "pending"),{timeout:5000});
    assert.equal(f.service.authStatus(run).status,"success",f.service.authStatus(run).error);
    assert.deepEqual((await f.service.models(id)).map(m => m.id), ["gpt-6-luna"]);
    await f.service.select(id,"gpt-6-luna","current","chat");
    const chunks = await collect(f.adapter().stream({provider:id,model:"gpt-6-luna",messages:[createUserMessage({content:[{type:"text",text:"hello"}],source:{kind:"user"}})]}));
    assert.match(JSON.stringify(chunks), /SIGNED IN/);
    assert.equal(requests,1);
    assert.deepEqual(await f.store.list(),[]);
    assert.doesNotMatch(JSON.stringify(await f.service.list()),/only-inside-sdk|fixture-refresh/);
    await f.service.logout(id);
    assert.equal(revoked,true);
    assert.deepEqual(await f.service.models(id),[]);
  } finally { await f.close(); }
});
