const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction, runInNewContext } = require("node:vm");
const asar = require("@electron/asar");

const {
  InBodyAI,
  inbodyModels,
  inbodyQuota,
  readCodexEnvKey,
  base,
  portal,
} = require("../app/inbody");
const { checkKey } = require("../app/connections");
const { endpoint } = require("../app/local-services");
const {
  availableKey,
  credentials,
  defaults,
  modelSettings,
  readKey,
  saveConfig,
  takeProviderEnvironment,
} = require("../app/providers");
const { Updates } = require("../app/updates");
const { trouble } = require("../app/trouble");
const { translate } = require("../app/i18n");
const { INBODY_BRAND, INBODY_THEME } = require("../app/inbody-theme");
const { selectProvider } = require("../app/headless/cli");
const ai = require("../app/ai");
const {
  buildConfig,
  verifyCorporatePackage,
} = require("../scripts/pack-inbody");

const sampleKey = "0123456789abcdef0123456789abcdef";
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};

const sse = (...events) =>
  events
    .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join("") + "data: [DONE]\n\n";
const completed = (...output) => ({
  type: "response.completed",
  response: { status: "completed", output },
});
const assistantMessage = (text) => ({
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text }],
});
const desktopCall = (steps, id = "call_apim_1") => ({
  type: "function_call",
  id: "fc_1",
  status: "completed",
  call_id: id,
  name: "desktop",
  arguments: JSON.stringify({ steps }),
});
const reasoningItem = {
  type: "reasoning",
  id: "rs_apim_1",
  encrypted_content: "enc_payload_sample",
  summary: [],
};

// Simulates the real Azure APIM codex-via-apim-v1 (Rev80) gateway contract:
// api-key header auth (no Bearer fallback), x-stainless-* block, GPT-6 request
// rules, zero-cost /models & /quota, and streaming Responses SSE.
async function startMockApim(t, validKey = sampleKey) {
  const log = [];
  let turn = 0;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const headers = req.headers;
    log.push({
      method: req.method,
      url: req.url,
      headers: { ...headers },
      body: raw ? JSON.parse(raw) : null,
    });
    // APIM blocks OpenAI SDK x-stainless-* headers with 403 sdk_not_allowed.
    if (
      Object.keys(headers).some((h) =>
        h.toLowerCase().startsWith("x-stainless-"),
      )
    ) {
      res.writeHead(403, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: {
            message: "Direct SDK access is not permitted.",
            code: "sdk_not_allowed",
          },
        }),
      );
    }
    // APIM subscriptionKeyParameterNames has header="api-key", bearer=null.
    if (headers["api-key"] !== validKey) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          statusCode: 401,
          message: "Access denied due to missing subscription key.",
        }),
      );
    }
    if (req.url === "/codex/openai/v1/models" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(
        JSON.stringify({
          object: "list",
          data: [
            {
              id: "gpt-6.3-astra",
              display_name: "GPT-6.3-Astra",
              daily_call_cost: 4.0,
              quota_basis: "weighted_calls",
              capabilities: {
                chat_completion: true,
                responses: true,
                reasoning: true,
              },
            },
            {
              id: "gpt-6.1-terra",
              display_name: "GPT-6.1-Terra",
              daily_call_cost: 0.5,
              quota_basis: "weighted_calls",
              capabilities: {
                chat_completion: true,
                responses: true,
                reasoning: true,
              },
            },
            {
              id: "gpt-6-luna",
              display_name: "GPT-6-Luna",
              daily_call_cost: 0.0,
              quota_basis: "fallback_only",
              capabilities: {
                chat_completion: true,
                responses: true,
                reasoning: true,
              },
            },
            {
              id: "text-embedding-3-small",
              capabilities: { responses: false },
            },
          ],
        }),
      );
    }
    if (
      req.url.startsWith("/codex/openai/v1/models/") &&
      req.method === "GET"
    ) {
      const id = decodeURIComponent(
        req.url.slice("/codex/openai/v1/models/".length),
      );
      if (
        [
          "gpt-6.1-terra",
          "gpt-6.2-sol",
          "gpt-6.3-astra",
          "gpt-6-sol",
          "gpt-6-luna",
        ].includes(id)
      ) {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
        });
        return res.end(
          JSON.stringify({ id, object: "model", owned_by: "inbody-ai" }),
        );
      }
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ error: { code: "model_not_found" } }));
    }
    if (req.url === "/codex/openai/v1/quota" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(
        JSON.stringify({
          dayKey: "2026-12-27",
          fallbackModel: "gpt-6-luna",
          premium: {
            calls: {
              used: 12.5,
              rawUsed: 15,
              limit: 200,
              remaining: 187.5,
              exhausted: false,
            },
          },
          routing: { automaticFallbackForPremiumRequests: false },
        }),
      );
    }
    if (req.url === "/codex/openai/v1/responses" && req.method === "POST") {
      const body = JSON.parse(raw);
      // Enforce GPT-6 contract from APIM Rev80 policy (J) & (B-3).
      if (
        body.temperature !== undefined ||
        body.top_p !== undefined ||
        body.top_logprobs !== undefined
      ) {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            error: { message: "Unsupported sampling parameter" },
          }),
        );
      }
      if (body.tools?.some((tool) => !tool.description?.trim())) {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({ error: { message: "Empty tool description" } }),
        );
      }
      turn++;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "x-codex-daily-calls-limit": "200",
        "x-codex-daily-calls-remaining": "187.0",
        "x-codex-fallback-applied": "false",
        "x-codex-call-cost": "0.50",
      });
      if (turn === 1) {
        return res.end(
          sse(
            completed(
              reasoningItem,
              desktopCall([{ action: "scroll", effect: "none", dy: 400 }]),
            ),
          ),
        );
      }
      return res.end(
        sse(
          { type: "response.output_text.delta", delta: "Scrolled " },
          { type: "response.output_text.delta", delta: "down." },
          completed(assistantMessage("Scrolled down.")),
        ),
      );
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const rewrite = (url, init) => {
    assert(url.startsWith(base), "unexpected destination: " + url);
    return fetch(origin + new URL(url).pathname, init);
  };
  return { log, rewrite };
}

test("InBodyAI executes multi-turn Responses API tool calls over the APIM contract", async (t) => {
  const { log, rewrite } = await startMockApim(t);
  const done = [],
    errors = [],
    statuses = [],
    acts = [];
  let frames = 0;
  const bot = new InBodyAI(
    sampleKey,
    {
      model: defaults.inbody,
      preferences: "Answer in Korean.",
      arm() {},
      cancel() {},
      status: (text) => statuses.push(text),
      frame: async () => "data:image/jpeg;base64,frame" + ++frames,
      act: async (steps) => {
        acts.push(steps);
        return "Executed";
      },
      error: (message) => errors.push(message),
      done: (answer) => done.push(answer),
    },
    rewrite,
  );
  await bot.ask("Scroll the report");
  assert.deepEqual(errors, []);
  assert.deepEqual(acts, [[{ action: "scroll", effect: "none", dy: 400 }]]);
  assert.deepEqual(done, ["Scrolled down."]);
  assert(statuses.includes("Scrolled "));
  assert.equal(log.length, 2);

  for (const entry of log) {
    assert.equal(entry.url, "/codex/openai/v1/responses");
    assert.equal(entry.headers["api-key"], sampleKey);
    assert.equal(entry.headers.authorization, undefined);
    assert.equal(entry.body.model, "gpt-6.1-terra");
    assert.equal(entry.body.stream, true);
    assert.equal(entry.body.store, false);
    assert.equal(entry.body.parallel_tool_calls, false);
    assert.deepEqual(entry.body.reasoning, { effort: "low" });
    assert.match(entry.body.prompt_cache_key, /^opensky-/);
    assert(entry.body.prompt_cache_key.length >= 8);
    assert.equal(entry.body.tools[0].name, "desktop");
    assert(entry.body.tools[0].description.length > 0);
  }
  // Both rounds share one sticky session cache key; closing rotates it.
  const firstKey = log[0].body.prompt_cache_key;
  assert.equal(log[1].body.prompt_cache_key, firstKey);
  assert.deepEqual(log[1].body.input.slice(1, 4), [
    reasoningItem,
    desktopCall([{ action: "scroll", effect: "none", dy: 400 }]),
    {
      type: "function_call_output",
      call_id: "call_apim_1",
      output: "Executed",
    },
  ]);
  assert(!JSON.stringify(log[1].body.input).includes("frame1"));
  assert(JSON.stringify(log[1].body.input).includes("frame2"));
  bot.close();
  assert.notEqual(bot.cacheKey, firstKey);
});

test("InBodyAI keeps speech local with Whisper and never sends audio to APIM", async (t) => {
  const { log, rewrite } = await startMockApim(t);
  const done = [];
  const bot = new InBodyAI(
    sampleKey,
    {
      model: defaults.inbody,
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: async () => "Executed",
      error: assert.fail,
      done: (answer) => done.push(answer),
    },
    async (url, init) => {
      if (url === endpoint("whisper") + "/inference")
        return Response.json({ text: "Summarize this window" });
      return rewrite(url, init);
    },
  );
  await bot.ask(null, "data:audio/wav;base64,YXVkaW8=");
  assert.deepEqual(done, ["Scrolled down."]);
  assert(!JSON.stringify(log).includes("YXVkaW8="));
  assert(!JSON.stringify(log).includes("input_audio"));
});

test("InBody AI key check, model listing and quota use api-key with zero backend cost", async (t) => {
  const { log, rewrite } = await startMockApim(t);
  await checkKey("inbody", "gpt-6.1-terra", sampleKey, rewrite);
  await assert.rejects(
    checkKey("inbody", "gpt-6.1-terra", "wrong-key", rewrite),
    /didn’t accept this key/,
  );
  await assert.rejects(
    checkKey("inbody", "nonexistent-model", sampleKey, rewrite),
    /can’t use that model/,
  );

  const models = await inbodyModels(sampleKey, rewrite);
  assert.deepEqual(
    models.map((m) => m.id),
    ["gpt-6.3-astra", "gpt-6.1-terra", "gpt-6-luna"],
  );
  assert.equal(models[1].dailyCallCost, 0.5);
  assert.deepEqual(
    await inbodyModels("", () => assert.fail("no request without a key")),
    [],
  );

  const quota = await inbodyQuota(sampleKey, rewrite);
  assert.deepEqual(quota, {
    dayKey: "2026-12-27",
    used: 12.5,
    limit: 200,
    remaining: 187.5,
    exhausted: false,
    fallback: false,
    fallbackModel: "gpt-6-luna",
  });
  assert.equal(await inbodyQuota("", assert.fail), null);

  // Every request sent api-key and never Authorization.
  for (const entry of log) assert.equal(entry.headers.authorization, undefined);
});

test("InBodyAI rejects redirects and maps 401, 403, 429 and 500 cleanly without leaking keys", async () => {
  const tr = (text, values) => translate("ko", text, values);
  for (const [status, expectedKind] of [
    [401, "key"],
    [403, "key"],
    [429, "limit"],
    [500, "failed"],
  ]) {
    const errors = [];
    const bot = new InBodyAI(
      sampleKey,
      {
        model: defaults.inbody,
        preferences: "",
        arm() {},
        cancel() {},
        status() {},
        frame: async () => "data:image/jpeg;base64,AA==",
        act: assert.fail,
        done: assert.fail,
        error: (message) => errors.push(message),
      },
      async (url, init) => {
        assert.equal(init.redirect, "error");
        return new Response("sensitive " + sampleKey, { status });
      },
    );
    await bot.ask("Check screen");
    assert.equal(errors.length, 1);
    assert(!errors[0].includes(sampleKey));
    const page = trouble(errors[0], {
      connection: "inbody",
      platform: "darwin",
      tr,
    });
    assert.equal(page.id, expectedKind);
    assert.match(page.title + page.text, /InBody AI|다시|키/);
  }
});

test("InBody AI key recognition, isolation, precedence and mixup guards", () => {
  assert.equal(ai.recognize(sampleKey).service, "InBody AI");
  assert.equal(
    ai.recognize("  " + sampleKey.toUpperCase() + "\n").service,
    "InBody AI",
  );
  assert.equal(ai.serviceName("inbody"), "InBody AI");
  assert.equal(ai.modelName("gpt-6-sol"), "GPT-6 Sol");
  assert.equal(ai.modelName("gpt-6-luna"), "GPT-6 Luna");
  assert.equal(portal, "https://developer.weareinbodyai.com");

  const env = { APIM_API_KEY: sampleKey, PATH: "/usr/bin" };
  const taken = takeProviderEnvironment(env);
  assert.equal(taken.APIM_API_KEY, sampleKey);
  assert.equal(env.APIM_API_KEY, undefined);
  assert.equal(env.PATH, "/usr/bin");

  // Fallback priority keeps existing services first, detects APIM_API_KEY when alone.
  assert.equal(availableKey({}, { APIM_API_KEY: sampleKey }), "inbody");
  assert.equal(
    availableKey({}, { APIM_API_KEY: sampleKey, OPENAI_API_KEY: "sk-proj-x" }),
    "api",
  );

  const prefs = {
    provider: "inbody",
    model: defaults.inbody,
    key: sampleKey,
    preferences: "",
  };
  const saved = saveConfig({}, prefs, storage, {});
  assert.equal(readKey("inbody", saved, storage, {}), sampleKey);
  assert.deepEqual(credentials(saved, taken).inbody, {
    saved: true,
    env: "APIM_API_KEY",
  });
  assert(!JSON.stringify(credentials(saved, taken)).includes(sampleKey));

  // Reject keys from other services.
  for (const [bad, pattern] of [
    ["sk-or-v1-sample", /OpenRouter/],
    ["sk-proj-sample", /OpenAI/],
    ["vck_sample", /Vercel/],
    ["AIzaSySample", /Google/],
    ["sk-tr-v1-sample", /TrustedRouter/],
  ])
    assert.throws(
      () => saveConfig({}, { ...prefs, key: bad }, storage, {}),
      pattern,
    );

  assert.throws(
    () => saveConfig({}, { ...prefs, key: "" }, storage, {}),
    /Enter your InBody AI API key/,
  );
  const removed = saveConfig(
    saved,
    { ...prefs, key: "", remove: true },
    storage,
    {},
  );
  assert.equal(readKey("inbody", removed, storage, {}), "");
});

test("Switch AI offers one-click InBody AI when APIM_API_KEY is set", async () => {
  const env = { APIM_API_KEY: sampleKey };
  const initial = { provider: "chatgpt", models: { inbody: "gpt-6.1-terra" } };
  const payloads = [];
  const panel = { addEventListener() {}, querySelector() {}, append() {} };
  const ui = {
    panel,
    window: panel,
    $: () => panel,
    fail: assert.fail,
    h() {},
    tip() {},
    reason: (e) => e.message,
    tr: (s, args) => s.replace("{variable}", args?.variable),
    opens: (title, detail, onclick) => ({ title, detail, onclick }),
    prefs: {
      ...initial,
      models: modelSettings(initial, env),
      credentials: credentials(initial, env),
    },
    sky: {
      async invoke(name, payload) {
        if (name === "settings") return new Promise(() => {});
        payloads.push(JSON.parse(JSON.stringify(payload)));
        return { provider: "inbody", model: payload.model };
      },
    },
  };
  const getRow = runInNewContext(
    readFileSync(require.resolve("../app/settings"), "utf8") +
      `\npage = "switch";
      applyPrefs = (saved) => Object.assign(prefs, saved);
      go = (next) => (page = next);
      () => pages.switch().find((entry) => entry?.title === "InBody AI");`,
    ui,
  );
  const row = getRow();
  assert.equal(row?.detail, "Key from APIM_API_KEY");
  await row.onclick();
  assert.deepEqual(payloads, [
    { connection: "inbody", model: "gpt-6.1-terra" },
  ]);
  assert.equal(ui.prefs.provider, "inbody");
  assert.equal(getRow(), undefined);
});

test("CLI auto-detects APIM_API_KEY and supports --provider inbody", () => {
  const detected = selectProvider({}, { APIM_API_KEY: sampleKey });
  assert.equal(detected.id, "inbody");
  assert.equal(detected.key, sampleKey);
  assert.equal(detected.model, "gpt-6.1-terra");
  assert.equal(detected.Client, InBodyAI);

  const explicit = selectProvider(
    { provider: "inbody", model: "gpt-6.3-astra" },
    { APIM_API_KEY: sampleKey },
  );
  assert.equal(explicit.model, "gpt-6.3-astra");

  assert.throws(
    () => selectProvider({ provider: "inbody" }, {}),
    /Set APIM_API_KEY to use inbody\./,
  );
});

test("corporate builds disable upstream GitHub auto-updates completely", async () => {
  let fetched = 0;
  const prompts = [];
  const updates = new Updates({
    disabled: true,
    app: { getVersion: () => "0.9.18", isPackaged: true },
    request: async () => {
      fetched++;
      return Response.json([]);
    },
    ask: async (prompt) => {
      prompts.push(prompt);
      return false;
    },
    busy: () => false,
    beforeRestart() {},
  });
  assert.equal(updates.shouldTell(undefined), false);
  updates.schedule(true);
  assert.equal(updates.enabled, false);
  await updates.check(false);
  assert.equal(fetched, 0);
  assert.equal(prompts.length, 0);
  await updates.check(true);
  assert.equal(fetched, 0);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].title, /managed by your organization/);
  assert.match(prompts[0].text, /0\.9\.18/);
});

test("InBody corporate builder config isolates appId, disables public publish and verifies packages", async (t) => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"),
  );
  const config = buildConfig();
  assert.equal(config.appId, "com.inbody.ai.desktop");
  assert.equal(config.productName, "InBody AI");
  assert.notEqual(config.appId, pkg.build.appId);
  assert.equal(config.icon, "assets/inbody/icon.png");
  assert.equal(config.mac.icon, "assets/inbody/icon.png");
  assert.equal(config.dmg.background, "packaging/inbody/dmg-background.png");
  assert.equal(config.win.icon, "packaging/inbody/icon.ico");
  assert.equal(config.nsis.shortcutName, "InBody AI");
  assert.equal(config.publish, undefined);
  assert.equal(config.directories.output, "dist-inbody");
  assert.equal(config.afterPack, "./scripts/verify-package.js");
  assert.equal(config.extraMetadata.openskyCorporate.provider, "inbody");
  assert.equal(
    config.extraMetadata.openskyCorporate.disablePublicUpdates,
    true,
  );
  assert.equal(config.extraMetadata.openskyCorporate.gateway, base);

  // Verify unpacked macOS package structure and rejection of tampered metadata.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-inbody-verify-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "src");
  const out = path.join(dir, "out");
  const contents = path.join(out, "mac-arm64", "InBody AI.app", "Contents");
  const resources = path.join(contents, "Resources");
  fs.mkdirSync(path.join(src, "assets", "inbody"), { recursive: true });
  fs.mkdirSync(resources, { recursive: true });
  for (const name of ["icon.svg", "icon.png", "tray.png", "wordmark.svg"])
    fs.writeFileSync(path.join(src, "assets", "inbody", name), "brand");
  fs.writeFileSync(path.join(resources, "icon.icns"), "icns");
  fs.writeFileSync(
    path.join(src, "package.json"),
    JSON.stringify({
      name: "opensky",
      productName: "InBody AI",
      version: pkg.version,
      openskyCorporate: config.extraMetadata.openskyCorporate,
    }),
  );
  fs.writeFileSync(
    path.join(contents, "Info.plist"),
    `<dict><key>CFBundleIdentifier</key><string>${config.appId}</string><key>CFBundleDisplayName</key><string>InBody AI</string></dict>`,
  );
  const archive = path.join(resources, "app.asar");
  await asar.createPackage(src, archive);
  t.after(() => asar.uncache(archive));
  const verified = verifyCorporatePackage(out, config, "darwin");
  assert.equal(verified.packaged.openskyCorporate.provider, "inbody");

  fs.writeFileSync(
    path.join(contents, "Info.plist"),
    `<dict><key>CFBundleIdentifier</key><string>app.opensky.desktop</string></dict>`,
  );
  assert.throws(() => verifyCorporatePackage(out, config, "darwin"), /appId/);
});

test("readCodexEnvKey safely reads APIM_API_KEY from $CODEX_HOME/.env", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-codex-env-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(readCodexEnvKey({ CODEX_HOME: dir }, dir), "");

  // Ignores comments, placeholders, other vars, and keeps last valid 32-hex key.
  const otherKey = "fedcba9876543210fedcba9876543210";
  const envFile = path.join(dir, ".env");
  fs.writeFileSync(
    envFile,
    [
      "# APIM_API_KEY=" + sampleKey,
      "OTHER_SECRET=not-for-opensky",
      "APIM_API_KEY=placeholder-not-hex",
      `export APIM_API_KEY="${sampleKey}"`,
      `APIM_API_KEY='${otherKey}'`,
    ].join("\n"),
  );
  assert.equal(readCodexEnvKey({ CODEX_HOME: dir }, dir), otherKey);

  // Rejects symlinks to prevent reading unintended files.
  const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-codex-link-"));
  t.after(() => fs.rmSync(linkDir, { recursive: true, force: true }));
  fs.symlinkSync(envFile, path.join(linkDir, ".env"));
  assert.equal(readCodexEnvKey({ CODEX_HOME: linkDir }, linkDir), "");

  // Rejects oversized .env files (> 64 KB).
  fs.writeFileSync(envFile, "A".repeat(70000) + "\nAPIM_API_KEY=" + sampleKey);
  assert.equal(readCodexEnvKey({ CODEX_HOME: dir }, dir), "");
});

test("readCodexEnvKey falls back safely to $CODEX_HOME/config.toml for InBody providers", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-codex-toml-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cfgFile = path.join(dir, "config.toml");
  // Standard ChatGPT Desktop config using env_http_headers with custom var name.
  fs.writeFileSync(
    cfgFile,
    [
      'model = "gpt-6.1-terra"',
      'model_provider = "azure"',
      "",
      "[model_providers.azure]",
      'name = "InBody ChatGPT Enterprise"',
      'base_url = "https://api.weareinbodyai.com/codex/openai/v1"',
      'env_http_headers = { "api-key" = "INBODY_CUSTOM_KEY" }',
      'wire_api = "responses"',
    ].join("\n"),
  );
  assert.equal(
    readCodexEnvKey({ CODEX_HOME: dir, INBODY_CUSTOM_KEY: sampleKey }, dir),
    sampleKey,
  );
  assert.equal(readCodexEnvKey({ CODEX_HOME: dir }, dir), "");

  // Legacy Windows config.toml storing api-key inline in http_headers.
  const legacyKey = "abcdef0123456789abcdef0123456789";
  fs.writeFileSync(
    cfgFile,
    [
      'model_provider = "azure"',
      "[model_providers.azure]",
      'base_url = "https://inbodyairesourcemanagement.azure-api.net/codex/openai/v1"',
      `http_headers = { "api-key" = "${legacyKey}" }`,
    ].join("\n"),
  );
  assert.equal(readCodexEnvKey({ CODEX_HOME: dir }, dir), legacyKey);

  // .env still takes precedence over config.toml.
  fs.writeFileSync(path.join(dir, ".env"), `APIM_API_KEY=${sampleKey}\n`);
  assert.equal(readCodexEnvKey({ CODEX_HOME: dir }, dir), sampleKey);
  fs.rmSync(path.join(dir, ".env"));

  // Never read keys from unrelated or non-HTTPS hosts.
  fs.writeFileSync(
    cfgFile,
    [
      'model_provider = "azure"',
      "[model_providers.azure]",
      'base_url = "https://evil.example.com/codex/openai/v1"',
      `http_headers = { "api-key" = "${legacyKey}" }`,
    ].join("\n"),
  );
  assert.equal(readCodexEnvKey({ CODEX_HOME: dir }, dir), "");

  fs.writeFileSync(
    cfgFile,
    [
      'model_provider = "azure"',
      "[model_providers.azure]",
      'base_url = "http://api.weareinbodyai.com/codex/openai/v1"',
      `http_headers = { "api-key" = "${legacyKey}" }`,
    ].join("\n"),
  );
  assert.equal(readCodexEnvKey({ CODEX_HOME: dir }, dir), "");

  // Reject symlinked config.toml.
  const linkDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "opensky-codex-toml-link-"),
  );
  t.after(() => fs.rmSync(linkDir, { recursive: true, force: true }));
  fs.writeFileSync(
    cfgFile,
    [
      "[model_providers.azure]",
      'base_url = "https://api.weareinbodyai.com/codex/openai/v1"',
      `http_headers = { "api-key" = "${legacyKey}" }`,
    ].join("\n"),
  );
  fs.symlinkSync(cfgFile, path.join(linkDir, "config.toml"));
  assert.equal(readCodexEnvKey({ CODEX_HOME: linkDir }, linkDir), "");
});

test("InBody corporate Presence switches Dock, tray, taskbar and menu branding", async () => {
  const file = require.resolve("../app/presence");
  const load = createRequire(file);
  const loadPresence = (electron, platform) => {
    const mod = { exports: {} };
    compileFunction(
      readFileSync(file, "utf8"),
      ["require", "module", "process", "__dirname"],
      { filename: file },
    )(
      (name) => (name === "electron" ? electron : load(name)),
      mod,
      { platform, execPath: "Opensky.exe" },
      path.dirname(file),
    );
    return mod.exports.Presence;
  };

  let dockIcon, trayIcon, tooltip;
  const sent = [];
  const app = new EventEmitter();
  app.setActivationPolicy = () => {};
  app.dock = {
    isVisible: () => true,
    setIcon: (img) => (dockIcon = img),
    setMenu() {},
    hide() {},
    show: async () => {},
  };
  const MacPresence = loadPresence(
    {
      app,
      ipcMain: new EventEmitter(),
      Menu: { buildFromTemplate: (items) => items },
      nativeImage: {
        createFromPath: (f) => ({
          file: f,
          resize: () => ({ file: f }),
          isEmpty: () => false,
        }),
      },
      Tray: class extends EventEmitter {
        constructor(img) {
          super();
          trayIcon = img;
        }
        setToolTip(t) {
          tooltip = t;
        }
        destroy() {}
      },
      screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    },
    "darwin",
  );
  const presence = new MacPresence({
    state: () => ({ tr: (s) => s, keys: [], text: "Ready" }),
    choose() {},
    tr: (s) => s,
    corporate: true,
  });
  await presence.apply("both");
  assert.match(dockIcon.file, /assets[\\/]inbody[\\/]icon\.png$/);
  assert.match(trayIcon.file, /assets[\\/]inbody[\\/]tray\.png$/);
  assert.equal(tooltip, "InBody AI");

  presence.createMenu = () => {
    presence.menu = {
      isDestroyed: () => false,
      isVisible: () => false,
      webContents: {
        isLoading: () => false,
        send: (ch, data) => sent.push([ch, data]),
      },
    };
  };
  presence.popup();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "menu:items");
  assert.equal(sent[0][1].corporate, true);
});

test("InBody corporate visual assets match required dimensions and formats", () => {
  const pngDims = (relPath) => {
    const buf = fs.readFileSync(path.join(__dirname, "..", relPath));
    assert.deepEqual(
      buf.subarray(0, 8),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      relPath + " must be a valid PNG",
    );
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  };
  assert.deepEqual(pngDims("assets/inbody/icon.png"), {
    width: 1024,
    height: 1024,
  });
  assert.deepEqual(pngDims("assets/inbody/tray.png"), {
    width: 36,
    height: 36,
  });
  assert.deepEqual(pngDims("packaging/inbody/dmg-background.png"), {
    width: 540,
    height: 380,
  });
  assert.deepEqual(pngDims("packaging/inbody/dmg-background@2x.png"), {
    width: 1080,
    height: 760,
  });

  // Validate multi-resolution Windows ICO header (7 PNG frames: 16..256px).
  const ico = fs.readFileSync(
    path.join(__dirname, "../packaging/inbody/icon.ico"),
  );
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 7);
});

test("InBody corporate theme passes every WCAG contrast rule and replaces Opensky brand text", () => {
  const tokens = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../design/tokens.json"), "utf8"),
  );
  const parse = (name) => {
    const raw = INBODY_THEME[`--color-${name}`] || tokens.color[name].$value;
    const [r, g, b, a = 255] = raw
      .slice(1)
      .match(/../g)
      .map((n) => parseInt(n, 16));
    return { rgb: [r, g, b], alpha: a / 255 };
  };
  const lum = ([r, g, b]) =>
    [r, g, b]
      .map((n) => n / 255)
      .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
      .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
  const over = ({ rgb, alpha }, below) =>
    rgb.map((n, i) => n * alpha + below[i] * (1 - alpha));

  for (const [text, background, least] of tokens.contrast.pairs) {
    for (const behind of [
      [255, 255, 255],
      [0, 0, 0],
    ]) {
      const back = over(parse(background), behind);
      const [low, high] = [lum(over(parse(text), back)), lum(back)].sort(
        (a, b) => a - b,
      );
      const ratio = (high + 0.05) / (low + 0.05);
      assert.ok(
        ratio >= least,
        `InBody theme ${text} on ${background} is ${ratio.toFixed(2)}:1 (needs ${least}:1)`,
      );
    }
  }

  assert.equal(
    translate("ko", "Ask Opensky…", undefined, INBODY_BRAND),
    "InBody AI에 요청하세요…",
  );
  assert.equal(
    translate("ko", "Opensky is ready", undefined, INBODY_BRAND),
    "InBody AI가 준비되었습니다",
  );
  assert.equal(
    translate("en", "Set up Opensky", undefined, INBODY_BRAND),
    "Set up InBody AI",
  );
  // Default brand stays untouched for upstream users.
  assert.equal(translate("ko", "Ask Opensky…"), "Opensky에 요청하세요…");
});
