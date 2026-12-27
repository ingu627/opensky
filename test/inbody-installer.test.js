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

test("installer package version stays synced with root package.json", () => {
  const rootPkg = require("../package.json");
  const installerPkg = require("../packages/inbody-installer/package.json");
  assert.equal(installerPkg.version, rootPkg.version);
  assert.equal(installerPkg.dependencies, undefined);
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
