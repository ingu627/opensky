const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const execFileAsync = promisify(execFile);

const installer = require("../packages/inbody-installer/lib/installer");
const entraAuth = require("../packages/inbody-installer/lib/entra-auth");
const { parseArgs } = require("../packages/inbody-installer/bin/inbody-ai");
const {
  classifyArtifact,
  writeReleaseManifest,
} = require("../scripts/pack-inbody");

const sampleKey = "0123456789abcdef0123456789abcdef";

test("installer targets, URL validation, and filename safety guards", () => {
  assert.equal(installer.targetKey("darwin", "arm64"), "darwin-arm64");
  assert.equal(installer.targetKey("darwin", "x64"), "darwin-x64");
  assert.equal(installer.targetKey("win32", "x64"), "win32-x64");
  assert.equal(installer.targetKey("win32", "arm64"), "win32-arm64");
  assert.throws(() => installer.targetKey("freebsd", "x64"), /지원하지 않는/);

  assert.equal(
    installer.assertSafeUrl("https://api.weareinbodyai.com/downloads/").href,
    "https://api.weareinbodyai.com/downloads/",
  );
  assert.equal(
    installer.assertSafeUrl("http://127.0.0.1:8080/manifest.json").hostname,
    "127.0.0.1",
  );
  assert.throws(
    () => installer.assertSafeUrl("http://downloads.example.com/app.zip"),
    /HTTPS/,
  );

  assert.equal(
    installer.assertSafeFileName("InBody-AI-0.9.18-mac-arm64.zip"),
    "InBody-AI-0.9.18-mac-arm64.zip",
  );
  for (const bad of ["../evil.zip", "dir/file.zip", "dir\\file.zip", ""]) {
    assert.throws(() => installer.assertSafeFileName(bad), /안전하지 않은/);
  }
});

test("installer package metadata uses @inbodyai scope, valid semver, and zero dependencies", () => {
  const installerPkg = require("../packages/inbody-installer/package.json");
  assert.equal(installerPkg.name, "@inbodyai/ai-desktop");
  assert.match(installerPkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(installerPkg.dependencies, undefined);
  assert.equal(
    installerPkg.publishConfig.registry,
    "https://pkgs.dev.azure.com/inbodyai-devops/_packaging/inbodyai-devops/npm/registry/",
  );
  assert.equal(
    installer.DEFAULT_BASE_URL,
    "https://api.weareinbodyai.com/downloads/ai-desktop",
  );
});

test("Entra PKCE browser auth verifies state, exchanges S256 verifier, and binds token host", async (t) => {
  // Host-bound auth refuses sending Bearer tokens to unrelated hosts.
  assert.equal(
    installer.isInBodyDownloadUrl(
      "https://api.weareinbodyai.com/downloads/ai-desktop",
    ),
    true,
  );
  assert.equal(
    installer.isInBodyDownloadUrl("https://evil.example.com/downloads/"),
    false,
  );
  assert.deepEqual(
    installer.authRequestHeaders(
      "https://api.weareinbodyai.com/downloads/ai-desktop/manifest.json",
      "tok_abc",
    ),
    { Authorization: "Bearer tok_abc" },
  );
  assert.throws(
    () =>
      installer.authRequestHeaders(
        "https://evil.example.com/downloads/manifest.json",
        "tok_abc",
      ),
    /허용된 사내 다운로드 호스트/,
  );

  // Full PKCE OAuth flow against local mock token endpoint.
  let tokenForm = "";
  const tokenServer = createServer(async (req, res) => {
    for await (const chunk of req) tokenForm += chunk;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        token_type: "Bearer",
        access_token: "eyJ0eXAiOiJKV1Qi.sample.token",
      }),
    );
  });
  tokenServer.listen(0, "127.0.0.1");
  await once(tokenServer, "listening");
  t.after(() => tokenServer.close());

  const authority = `http://127.0.0.1:${tokenServer.address().port}`;
  const got = await entraAuth.acquireEntraToken({
    authority,
    open: (authUrl) => {
      const parsed = new URL(authUrl);
      assert.equal(
        parsed.searchParams.get("client_id"),
        entraAuth.ENTRA_CLIENT_ID,
      );
      assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
      const redirect = parsed.searchParams.get("redirect_uri");
      const state = parsed.searchParams.get("state");
      // First send a mismatched CSRF state (must be ignored/400), then valid callback.
      fetch(`${redirect}?state=wrong&code=bad`).then(() =>
        fetch(
          `${redirect}?state=${encodeURIComponent(state)}&code=valid_code_123`,
        ),
      );
    },
  });
  assert.equal(got, "eyJ0eXAiOiJKV1Qi.sample.token");
  const formParams = new URLSearchParams(tokenForm);
  assert.equal(formParams.get("code"), "valid_code_123");
  assert.equal(formParams.get("grant_type"), "authorization_code");
  assert.ok(formParams.get("code_verifier").length >= 40);
});

test("standalone macOS install.sh and Windows install.ps1 satisfy syntax and security contracts", async () => {
  const shPath = path.join(__dirname, "../packaging/inbody/install.sh");
  const psPath = path.join(__dirname, "../packaging/inbody/install.ps1");
  const sh = fs.readFileSync(shPath, "utf8");
  const psRaw = fs.readFileSync(psPath);
  const ps = psRaw.toString("utf8");
  if (process.platform !== "win32") {
    await execFileAsync("bash", ["-n", shPath]);
  }
  // Windows PowerShell 5.1 `irm ... | iex` breaks if a script starts with a UTF-8 BOM
  // or a top-level param(...) block (turning comma-separated params into "$BaseUrl False False").
  assert.ok(
    !psRaw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
    "install.ps1 must not contain a UTF-8 BOM",
  );
  assert.ok(
    !/^\s*param\s*\(/m.test(ps),
    "install.ps1 must not have a top-level param(...) block for irm | iex safety",
  );
  assert.ok(
    !/[^\x00-\x7f]/.test(ps),
    "install.ps1 must stay pure ASCII for Windows PowerShell 5.1 irm | iex encoding safety",
  );
  assert.match(ps, /SecurityProtocolType\]::Tls12/);
  assert.match(ps, /AllowAutoRedirect\s*=\s*\$false/);
  assert.match(ps, /UserAgent\.ParseAdd/);
  assert.match(ps, /TcpListener/);
  assert.match(ps, /config\.toml/);
  assert.match(ps, /win32-x64/);
  assert.ok(
    !/HttpListener/.test(ps),
    "install.ps1 should use TcpListener instead of HttpListener to avoid Windows URLACL issues",
  );
  // Ensure loopback read/write errors from browser preconnects cannot abort OAuth sign-in.
  assert.match(
    ps,
    /try\s*\{[\s\S]*?Read-InBodyLoopbackHeaders[\s\S]*?\}\s*catch/,
  );
  assert.match(ps, /try\s*\{[\s\S]*?Send-InBodyLoopbackHtml[\s\S]*?\}\s*catch/);
  for (const script of [sh, ps]) {
    assert.match(
      script,
      /https:\/\/api\.weareinbodyai\.com\/downloads\/ai-desktop/,
    );
    assert.match(script, /e530089f-b183-4f7c-adc8-f130e619920e/);
    assert.match(script, /Installer\.Download/);
    assert.match(script, /SHA-?256|sha256/i);
  }
});

test("writeReleaseManifest classifies artifacts and verifies SHA-256 end-to-end", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbody-manifest-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(classifyArtifact("InBody-AI-0.9.18-mac-arm64.zip"), {
    target: "darwin-arm64",
    kind: "zip",
  });
  assert.deepEqual(classifyArtifact("InBody-AI-0.9.18-win-x64-Setup.exe"), {
    target: "win32-x64",
    kind: "exe",
  });
  assert.equal(classifyArtifact("latest-mac.yml"), null);

  const zipName = "InBody-AI-0.9.18-mac-arm64.zip";
  const exeName = "InBody-AI-0.9.18-win-x64-Setup.exe";
  fs.writeFileSync(path.join(dir, zipName), Buffer.from("zip-payload-sample"));
  fs.writeFileSync(path.join(dir, exeName), Buffer.from("exe-payload-sample"));

  const manifest = writeReleaseManifest(
    dir,
    { appId: "com.inbody.ai.desktop", productName: "InBody AI" },
    "0.9.18",
  );
  assert.equal(manifest.product, "InBody AI");
  assert.equal(manifest.artifacts["darwin-arm64"].zip.file, zipName);
  assert.equal(manifest.artifacts["win32-x64"].exe.file, exeName);
  assert.ok(fs.existsSync(path.join(dir, "manifest.json")));
  assert.ok(fs.existsSync(path.join(dir, "SHA256SUMS.txt")));

  const selected = installer.selectArtifact(manifest, "darwin-arm64");
  assert.equal(selected.file, zipName);
  // Windows on ARM64 falls back to the win32-x64 package when no separate arm64 entry is published.
  const winArm = installer.selectArtifact(manifest, "win32-arm64");
  assert.equal(winArm.file, exeName);
  assert.equal(
    installer.verifyChecksum(path.join(dir, zipName), selected.sha256),
    true,
  );
  assert.throws(
    () => installer.verifyChecksum(path.join(dir, zipName), "0".repeat(64)),
    /SHA-256/,
  );

  // Serve manifest & artifact over local HTTP and test download + CLI dry-run.
  const server = createServer((req, res) => {
    const target = path.join(dir, path.basename(req.url));
    if (!fs.existsSync(target)) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200);
    fs.createReadStream(target).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const baseUrl = `http://127.0.0.1:${server.address().port}/`;
  const fetched = await installer.fetchManifest({ baseUrl });
  assert.equal(fetched.version, "0.9.18");

  const dl = path.join(dir, "downloaded.zip");
  await installer.downloadFile(baseUrl + zipName, dl);
  assert.equal(installer.verifyChecksum(dl, selected.sha256), true);

  if (["darwin", "win32"].includes(process.platform)) {
    const cli = path.join(
      __dirname,
      "../packages/inbody-installer/bin/inbody-ai.js",
    );
    const { stdout } = await execFileAsync(process.execPath, [
      cli,
      "--base-url",
      baseUrl,
      "--dry-run",
    ]);
    assert.match(stdout, /0\.9\.18/);
  }
});

test("APIM key persistence in ~/.codex/.env preserves other lines and validates format", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbody-env-save-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const envFile = path.join(dir, ".env");
  fs.writeFileSync(
    envFile,
    "OTHER_VAR=keep-me\nAPIM_API_KEY=11111111111111111111111111111111\n",
  );
  const savedPath = installer.saveApimKeyToCodexEnv(sampleKey, {
    CODEX_HOME: dir,
  });
  assert.equal(savedPath, envFile);
  const content = fs.readFileSync(envFile, "utf8");
  assert.match(content, /OTHER_VAR=keep-me/);
  assert.match(content, new RegExp(`APIM_API_KEY=${sampleKey}`));
  assert.ok(!content.includes("11111111111111111111111111111111"));

  const detected = installer.readExistingApimKey({ CODEX_HOME: dir }, dir);
  assert.equal(detected.key, sampleKey);
  assert.equal(detected.source, envFile);

  // Also detects existing InBody APIM key from ChatGPT Desktop config.toml when .env is absent.
  const tomlDir = fs.mkdtempSync(path.join(os.tmpdir(), "inbody-toml-detect-"));
  t.after(() => fs.rmSync(tomlDir, { recursive: true, force: true }));
  const tomlFile = path.join(tomlDir, "config.toml");
  fs.writeFileSync(
    tomlFile,
    [
      'model_provider = "azure"',
      "[model_providers.azure]",
      'base_url = "https://api.weareinbodyai.com/codex/openai/v1"',
      `http_headers = { "api-key" = "${sampleKey}" }`,
    ].join("\n"),
  );
  const fromToml = installer.readExistingApimKey(
    { CODEX_HOME: tomlDir },
    tomlDir,
  );
  assert.equal(fromToml.key, sampleKey);
  assert.equal(fromToml.source, tomlFile);

  assert.throws(
    () => installer.saveApimKeyToCodexEnv("not-hex", { CODEX_HOME: dir }),
    /32자리/,
  );

  // Reject symlinked .env file.
  const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), "inbody-env-link-"));
  t.after(() => fs.rmSync(linkDir, { recursive: true, force: true }));
  fs.symlinkSync(envFile, path.join(linkDir, ".env"));
  assert.throws(
    () => installer.saveApimKeyToCodexEnv(sampleKey, { CODEX_HOME: linkDir }),
    /심볼릭 링크/,
  );

  // Zero-cost validation uses api-key header and rejects 401.
  let seenHeader = "";
  await installer.validateApimKey(sampleKey, {
    request: async (url, init) => {
      seenHeader = init.headers["api-key"];
      assert.equal(init.redirect, "error");
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(seenHeader, sampleKey);

  await assert.rejects(
    installer.validateApimKey("bad", {
      request: async () => new Response("{}", { status: 401 }),
    }),
    /거부/,
  );

  await assert.rejects(
    installer.validateApimKey(sampleKey, {
      request: async () => new Response("blocked", { status: 403 }),
    }),
    /사내 네트워크|VPN/,
  );

  const parsed = parseArgs([
    "--from",
    dir,
    "--no-launch",
    "--skip-key",
    "--dry-run",
  ]);
  assert.equal(parsed.from, dir);
  assert.equal(parsed.launch, false);
  assert.equal(parsed.skipKey, true);
  assert.equal(parsed.dryRun, true);
});
