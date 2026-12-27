// End-to-end Electron smoke test for the InBody AI corporate build flow:
// Korean UI, InBody visual branding (Dock, Setup, Bar), corporate setup card,
// $CODEX_HOME/.env & APIM_API_KEY env isolation, 32-hex key auto-recognition,
// zero-cost api-key validation, live /models & /quota, and managed updates.
process.on("uncaughtException", (e) => {
  console.error(e);
  process.exitCode = 1;
});
setTimeout(() => {
  console.error("InBody smoke timeout");
  process.exit(1);
}, 60000).unref();

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");
const {
  app,
  BrowserWindow,
  nativeImage,
  safeStorage,
  shell,
  systemPreferences,
} = require("electron");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-inbody-smoke-"));
const codexDir = path.join(dir, "codex-home");
fs.mkdirSync(codexDir, { recursive: true });
app.setPath("userData", dir);
app.getPreferredSystemLanguages = () => ["ko-KR"];

// Inject corporate metadata in-memory exactly as the packaged app.asar has it.
const pkg = require("../package.json");
const corporateConfig = require("../packaging/inbody/config.json");
pkg.openskyCorporate = corporateConfig.extraMetadata.openskyCorporate;

const envKey = "abcdef0123456789abcdef0123456789";
const pastedKey = "0123456789abcdef0123456789abcdef";

for (const name of [
  "APIM_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "AI_GATEWAY_API_KEY",
  "DEEPSEEK_API_KEY",
  "TRUSTEDROUTER_API_KEY",
  "OPENSKY_CUSTOM_API_KEY",
  "OPENSKY_CUSTOM_BASE_URL",
  "HYPRLAND_INSTANCE_SIGNATURE",
  "WAYLAND_DISPLAY",
  "OPENSKY_WAYLAND_LOCAL",
])
  delete process.env[name];
// Exercise the real GUI fallback path: APIM_API_KEY discovered from $CODEX_HOME/.env.
process.env.CODEX_HOME = codexDir;
fs.writeFileSync(path.join(codexDir, ".env"), `APIM_API_KEY=${envKey}\n`, {
  mode: 0o600,
});
process.env.OPENSKY_WHISPER_PORT = "8179";

const shotDir = process.env.OPENSKY_INBODY_SHOTS || "";
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
async function snap(win, name, delayMs = 350) {
  if (!shotDir) return;
  await wait(delayMs);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(shotDir, name + ".png"), img.toPNG());
}

let dockImage;
if (process.platform === "darwin") {
  app.whenReady().then(() => {
    const setIcon = app.dock.setIcon.bind(app.dock);
    app.dock.setIcon = (image) => {
      dockImage = image;
      setIcon(image);
    };
  });
}

shell.opened = [];
shell.openExternal = async (url) => {
  shell.opened.push(url);
};

if (process.platform === "darwin") {
  systemPreferences.getMediaAccessStatus = () => "granted";
  systemPreferences.isTrustedAccessibilityClient = () => true;
  systemPreferences.askForMediaAccess = async () => true;
}
if (process.platform === "win32")
  systemPreferences.getMediaAccessStatus = () => "granted";
if (process.platform === "linux")
  Object.assign(safeStorage, {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (text) => Buffer.from(text).map((byte) => byte ^ 0x5a),
    decryptString: (data) =>
      Buffer.from(data)
        .map((byte) => byte ^ 0x5a)
        .toString(),
  });

const requests = [];
const mockApim = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  requests.push({
    method: req.method,
    url: req.url,
    apiKey: req.headers["api-key"],
    auth: req.headers.authorization,
    stainless: Object.keys(req.headers).filter((h) =>
      h.toLowerCase().startsWith("x-stainless-"),
    ),
    body: raw ? JSON.parse(raw) : null,
  });
  if (![envKey, pastedKey].includes(req.headers["api-key"])) {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ statusCode: 401 }));
  }
  if (req.url === "/codex/openai/v1/models" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        object: "list",
        data: [
          {
            id: "gpt-6.3-astra",
            daily_call_cost: 4.0,
            capabilities: { responses: true },
          },
          {
            id: "gpt-6.1-terra",
            daily_call_cost: 0.5,
            capabilities: { responses: true },
          },
          {
            id: "gpt-6-luna",
            daily_call_cost: 0.0,
            capabilities: { responses: true },
          },
        ],
      }),
    );
  }
  if (req.url === "/codex/openai/v1/quota" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        dayKey: "2026-12-28",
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
  if (req.url.startsWith("/codex/openai/v1/models/") && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ id: "gpt-6.1-terra", object: "model" }));
  }
  if (req.url === "/codex/openai/v1/responses" && req.method === "POST") {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    const event = {
      type: "response.completed",
      response: {
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              { type: "output_text", text: "InBody AI 게이트웨이 응답 확인." },
            ],
          },
        ],
      },
    };
    return res.end(
      `event: response.completed\ndata: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`,
    );
  }
  res.writeHead(404);
  res.end();
});

let apimOrigin = "";
const realFetch = global.fetch;
global.fetch = (url, init) => {
  const target = String(url);
  if (target.startsWith("https://api.weareinbodyai.com/")) {
    return realFetch(apimOrigin + new URL(target).pathname, init);
  }
  if (target.includes("github.com")) {
    throw Error("Corporate build must never contact GitHub: " + target);
  }
  return realFetch(url, init);
};

async function runSmoke() {
  mockApim.listen(0, "127.0.0.1");
  await once(mockApim, "listening");
  apimOrigin = "http://127.0.0.1:" + mockApim.address().port;

  require("../app/main");
  assert.equal(
    process.env.APIM_API_KEY,
    undefined,
    "APIM_API_KEY must never enter process.env",
  );

  await app.whenReady();
  const until = async (fn, label, seconds = 10) => {
    for (let i = 0; i < seconds * 40; i++) {
      if (await fn()) return;
      await wait(25);
    }
    throw Error("Timeout waiting for " + label);
  };
  const find = (name) =>
    BrowserWindow.getAllWindows().find(
      (w) =>
        !w.isDestroyed() && w.webContents.getURL().endsWith(`/${name}.html`),
    );

  await until(() => find("setup")?.isVisible(), "setup window");
  const setupWin = find("setup");
  const runSetup = (code) => setupWin.webContents.executeJavaScript(code, true);
  const barWin = find("bar");
  const runBar = (code) => barWin.webContents.executeJavaScript(code, true);

  // 0. Verify macOS Dock icon & Welcome screen InBody visual branding.
  if (process.platform === "darwin") {
    await until(() => !!dockImage, "corporate macOS Dock icon");
    const expectedDock = nativeImage.createFromPath(
      require.resolve("../assets/inbody/icon.png"),
    );
    assert(
      dockImage.toBitmap().equals(expectedDock.toBitmap()),
      "Dock icon must use assets/inbody/icon.png in corporate builds",
    );
  }
  assert.equal(await runSetup("document.title"), "InBody AI");
  assert.equal(
    await runSetup(
      'getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim()',
    ),
    "#971b2f",
  );
  assert(
    await runSetup('view.textContent.includes("InBody AI 설정하기")'),
    "Welcome screen should show InBody AI brand name",
  );
  assert(
    !(await runSetup('view.textContent.includes("Opensky")')),
    "Welcome screen must not leak Opensky brand name",
  );
  assert.match(
    await runSetup('view.querySelector(".sample img")?.getAttribute("src")'),
    /assets\/inbody\/icon\.svg$/,
  );
  await snap(setupWin, "01-setup-welcome");

  // 1. Corporate AI selection screen renders in Korean with official InBody wordmark.
  await runSetup('go("ai")');
  await until(
    () => runSetup('view.textContent.includes("InBody AI 사용")'),
    "corporate InBody AI primary card",
  );
  assert.match(
    await runSetup(
      'view.querySelector(".way.big img.brand-mark")?.getAttribute("src")',
    ),
    /assets\/inbody\/wordmark\.svg$/,
  );
  assert(
    await runSetup('view.textContent.includes("사내 AI")'),
    "corporate badge should appear",
  );
  assert(
    await runSetup('view.textContent.includes("InBody AI 유지")'),
    "$CODEX_HOME/.env key should pre-configure InBody AI",
  );
  await snap(setupWin, "02-setup-ai");
  console.log(
    "Corporate Korean AI screen renders official InBody wordmark and $CODEX_HOME/.env detection",
  );

  // 2. Key screen exposes 1-click APIM_API_KEY connect + portal link + 32-hex recognition.
  await runSetup('view.querySelector(".way.big").click()');
  await until(() => runSetup('step === "key"'), "key screen");
  await until(
    () => runSetup('view.textContent.includes("APIM_API_KEY")'),
    "APIM_API_KEY one-click chip",
  );
  assert(
    !(await runSetup(
      `JSON.stringify(prefs).includes(${JSON.stringify(envKey)})`,
    )),
    "APIM_API_KEY must never reach the renderer",
  );
  await snap(setupWin, "03-setup-key");

  // Clicking the InBody AI portal chip opens developer.weareinbodyai.com.
  await runSetup(
    '[...view.querySelectorAll(".chips button")].find((b) => b.textContent === "InBody AI").click()',
  );
  await until(
    () => shell.opened.includes("https://developer.weareinbodyai.com"),
    "InBody developer portal link",
  );

  // 2a. Clicking the 1-click APIM_API_KEY chip validates env key and connects.
  await runSetup(
    '[...view.querySelectorAll(".chips button")].find((b) => b.textContent.includes("APIM_API_KEY")).click()',
  );
  await until(() => runSetup('step !== "key"'), "APIM_API_KEY env connect");
  assert.equal(await runSetup("prefs.provider"), "inbody");
  assert.equal(await runSetup("prefs.model"), "gpt-6.1-terra");
  assert.equal(requests.at(-1).apiKey, envKey);
  console.log("One-click APIM_API_KEY environment connection passed");

  // 2b. Pasting a 32-hex APIM subscription key overrides env key and encrypts on disk.
  await runSetup('go("key")');
  await until(() => runSetup('step === "key"'), "return to key screen");
  await runSetup(
    `{const f=view.querySelector(".field");f.value=${JSON.stringify(pastedKey)};f.oninput()}`,
  );
  await until(
    () => runSetup('view.querySelector(".tag")?.textContent === "InBody AI"'),
    "InBody AI key recognition",
  );
  assert.equal(await runSetup('view.querySelector(".field").type'), "password");
  assert(
    await runSetup('view.textContent.includes("GPT-6.1 Terra")'),
    "GPT-6.1 Terra should be suggested",
  );
  await runSetup('$("next").click()');
  await until(() => runSetup('step !== "key"'), "InBody key check completion");
  assert.equal(await runSetup("prefs.provider"), "inbody");
  assert.equal(await runSetup("prefs.model"), "gpt-6.1-terra");
  assert.equal(requests.at(-1).apiKey, pastedKey);
  assert(
    !(await runSetup(
      `JSON.stringify(prefs).includes(${JSON.stringify(pastedKey)})`,
    )),
    "Saved key must stay in main process",
  );
  const savedDisk = fs.readFileSync(path.join(dir, "preferences.json"), "utf8");
  assert(!savedDisk.includes(pastedKey), "Saved key must be encrypted on disk");
  console.log(
    "InBody 32-hex key recognition, validation and encryption passed",
  );

  // 2c. Ready screen renders the large InBody icon above burgundy-rose clouds.
  await runSetup('go("ready")');
  await until(() => runSetup('step === "ready"'), "ready screen");
  assert.match(
    await runSetup('view.querySelector("img.logo")?.getAttribute("src")'),
    /assets\/inbody\/icon\.svg$/,
  );
  assert(
    await runSetup('view.textContent.includes("InBody AI가 준비되었습니다")'),
    "Ready screen should use InBody AI brand name",
  );
  assert(
    !(await runSetup('view.textContent.includes("Opensky")')),
    "Ready screen must not leak Opensky brand name",
  );
  await snap(setupWin, "04-setup-ready", 1500);

  // 3. Finish setup and verify Bar icon, Settings -> Your AI quota, More models & Managed Updates.
  await runSetup('setTimeout(() => sky.invoke("setup", "finish")); 0');
  await until(() => !find("setup"), "setup window to close");
  await until(() => barWin.isVisible(), "bar after setup finish");

  assert.equal(await runBar("document.title"), "InBody AI");
  assert.equal(
    await runBar('document.getElementById("prompt").placeholder'),
    "InBody AI에 요청하세요…",
  );
  assert.equal(
    await runBar(
      'getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim()',
    ),
    "#971b2f",
  );
  assert.match(
    await runBar('document.querySelector("#command img")?.getAttribute("src")'),
    /assets\/inbody\/icon\.svg$/,
  );
  await snap(barWin, "05-bar-idle");

  await runBar('openSettings("ai")');
  await until(
    () => runBar('$("settings").textContent.includes("187.5 / 200")'),
    "live InBody AI daily quota readout",
  );
  await snap(barWin, "06-settings-ai");

  await runBar('openSettings("models")');
  await until(
    () => runBar('$("settings").textContent.includes("GPT-6.3 Astra")'),
    "live APIM model list in Settings",
  );
  assert(
    await runBar('$("settings").textContent.includes("4×")'),
    "model call weight should be shown",
  );
  assert(
    await runBar('$("settings").textContent.includes("GPT-6 Luna")'),
    "fallback model listed from APIM",
  );
  await snap(barWin, "07-settings-models");

  await runBar('openSettings("updates")');
  await until(
    () =>
      runBar(
        '$("settings").textContent.includes("업데이트는 회사에서 관리합니다.")',
      ),
    "managed updates message in Korean",
  );
  assert(
    await runBar('$("settings").textContent.includes("InBody AI")'),
    "corporate brand name should appear in Updates",
  );
  assert(
    !(await runBar('$("settings").textContent.includes("Opensky")')),
    "Updates page must not leak Opensky brand name",
  );
  assert.equal(
    await runBar('!!$("settings").querySelector("[role=switch]")'),
    false,
    "public auto-update toggle must be hidden in corporate builds",
  );
  await snap(barWin, "08-settings-updates");
  console.log(
    "Live APIM quota, model catalog weights, branding, and managed updates passed",
  );

  // Verify every request to APIM obeyed the codex-via-apim-v1 contract.
  assert(
    requests.length >= 4,
    "expected env key check, pasted key check, quota and model list",
  );
  for (const r of requests) {
    assert.equal(r.auth, undefined, "must never send Authorization header");
    assert.deepEqual(r.stainless, [], "must never send x-stainless-* headers");
    assert([envKey, pastedKey].includes(r.apiKey), "must send api-key header");
  }
  console.log("All InBody APIM corporate GUI smoke checks passed");
}

runSmoke()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    mockApim.close();
    fs.rmSync(dir, { recursive: true, force: true });
    app.exit(process.exitCode || 0);
  });
