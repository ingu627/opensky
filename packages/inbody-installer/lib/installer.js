const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const PRODUCT_NAME = "InBody AI";
const APP_BUNDLE = "InBody AI.app";
const DEFAULT_GATEWAY = "https://api.weareinbodyai.com/codex/openai/v1";
const PORTAL_URL = "https://developer.weareinbodyai.com";
const INBODY_DOWNLOAD_ORIGIN = "https://api.weareinbodyai.com";
const DEFAULT_BASE_URL =
  process.env.INBODY_AI_DOWNLOAD_URL ||
  `${INBODY_DOWNLOAD_ORIGIN}/downloads/ai-desktop`;

function targetKey(platform = process.platform, arch = process.arch) {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64"))
    return `darwin-${arch}`;
  if (platform === "win32" && (arch === "x64" || arch === "arm64"))
    return `win32-${arch}`;
  if (platform === "linux" && arch === "x64") return "linux-x64";
  throw Error(`지원하지 않는 플랫폼입니다: ${platform}-${arch}`);
}

function assertSafeUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Error(`올바르지 않은 다운로드 URL입니다: ${raw}`);
  }
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw Error(`보안상 HTTPS 주소만 허용됩니다: ${raw}`);
  }
  return url;
}

function assertSafeFileName(name) {
  if (
    typeof name !== "string" ||
    !name ||
    path.basename(name) !== name ||
    name.includes("..") ||
    /[/\\]/.test(name)
  ) {
    throw Error(`안전하지 않은 아티팩트 파일명입니다: ${name}`);
  }
  return name;
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const read = fs.readSync(fd, buf, 0, buf.length, null);
      if (!read) break;
      hash.update(read === buf.length ? buf : buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function verifyChecksum(filePath, expectedSha256) {
  if (!expectedSha256) return true;
  const actual = sha256File(filePath);
  if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw Error(
      `SHA-256 무결성 검증 실패 (expected ${expectedSha256}, actual ${actual})`,
    );
  }
  return true;
}

function selectArtifact(manifest, key, preferredFormat) {
  let resolvedKey = key;
  let entry = manifest?.artifacts?.[resolvedKey];
  // Windows on ARM64 runs the x64 package, which bundles native ARM64 servers.
  if (
    (!entry || typeof entry !== "object") &&
    key === "win32-arm64" &&
    manifest?.artifacts?.["win32-x64"]
  ) {
    resolvedKey = "win32-x64";
    entry = manifest.artifacts["win32-x64"];
  }
  if (!entry || typeof entry !== "object") {
    throw Error(
      `manifest.json에 현재 환경(${key})용 설치 파일이 없습니다. 지원 목록: ${Object.keys(
        manifest?.artifacts || {},
      ).join(", ")}`,
    );
  }
  const order = preferredFormat
    ? [preferredFormat]
    : resolvedKey.startsWith("darwin-")
      ? ["zip", "dmg"]
      : resolvedKey.startsWith("win32-")
        ? ["exe", "zip"]
        : ["appimage", "tar.gz"];
  for (const kind of order) {
    if (entry[kind]?.file) {
      return {
        kind,
        file: assertSafeFileName(entry[kind].file),
        sha256: entry[kind].sha256 || "",
        size: Number(entry[kind].size) || 0,
      };
    }
  }
  throw Error(`${key}용 설치 패키지 포맷을 찾을 수 없습니다.`);
}

function isInBodyDownloadUrl(raw) {
  try {
    const url = new URL(raw);
    return (
      url.origin === INBODY_DOWNLOAD_ORIGIN &&
      url.pathname.startsWith("/downloads/")
    );
  } catch {
    return false;
  }
}

function authRequestHeaders(url, accessToken) {
  if (!accessToken) return {};
  const parsed = assertSafeUrl(url);
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
  if (parsed.origin !== INBODY_DOWNLOAD_ORIGIN && !loopback) {
    throw Error(
      `인증 토큰은 허용된 사내 다운로드 호스트(${INBODY_DOWNLOAD_ORIGIN})로만 전송됩니다.`,
    );
  }
  return { Authorization: `Bearer ${accessToken}` };
}

async function fetchManifest(source, request = fetch) {
  if (source.from) {
    const file = path.join(path.resolve(source.from), "manifest.json");
    if (!fs.existsSync(file))
      throw Error(`manifest.json을 찾을 수 없습니다: ${file}`);
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  const base = assertSafeUrl(source.baseUrl || DEFAULT_BASE_URL);
  const manifestUrl = new URL(
    "manifest.json",
    base.href.endsWith("/") ? base.href : base.href + "/",
  );
  const headers = authRequestHeaders(manifestUrl.href, source.accessToken);
  const res = await request(manifestUrl.href, {
    headers,
    redirect: source.accessToken ? "error" : "follow",
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401 || res.status === 403) {
    throw Error(
      `사내 인증이 필요합니다 (HTTP ${res.status}). 브라우저에서 InBody 회사 계정으로 로그인하세요.`,
    );
  }
  if (!res.ok) {
    throw Error(
      `manifest.json 다운로드 실패 (HTTP ${res.status}): ${manifestUrl.href}`,
    );
  }
  return res.json();
}

async function downloadFile(
  url,
  destPath,
  { request = fetch, accessToken = "", onProgress } = {},
) {
  const safe = assertSafeUrl(url);
  const headers = authRequestHeaders(safe.href, accessToken);
  const res = await request(safe.href, {
    headers,
    redirect: accessToken ? "error" : "follow",
    signal: AbortSignal.timeout(300000),
  });
  if (res.status === 401 || res.status === 403) {
    throw Error(`패키지 다운로드 인증 실패 (HTTP ${res.status}).`);
  }
  if (!res.ok)
    throw Error(`패키지 다운로드 실패 (HTTP ${res.status}): ${safe.href}`);
  const total = Number(res.headers.get("content-length")) || 0;
  const out = fs.createWriteStream(destPath);
  let received = 0;
  try {
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        out.write(Buffer.from(value));
        received += value.byteLength;
        onProgress?.(received, total);
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      out.write(buf);
      received = buf.length;
      onProgress?.(received, total || received);
    }
    await new Promise((resolve, reject) => {
      out.end(resolve);
      out.on("error", reject);
    });
  } catch (error) {
    out.destroy();
    fs.rmSync(destPath, { force: true });
    throw error;
  }
  return received;
}

function defaultMacInstallDir(home = os.homedir()) {
  try {
    fs.accessSync("/Applications", fs.constants.W_OK);
    return "/Applications";
  } catch {
    const userApps = path.join(home, "Applications");
    fs.mkdirSync(userApps, { recursive: true });
    return userApps;
  }
}

function replaceAppBundle(sourceApp, installDir) {
  fs.mkdirSync(installDir, { recursive: true });
  const target = path.join(installDir, APP_BUNDLE);
  const backup = path.join(installDir, `.${APP_BUNDLE}.backup-${process.pid}`);
  fs.rmSync(backup, { recursive: true, force: true });
  let movedOld = false;
  try {
    if (fs.existsSync(target)) {
      fs.renameSync(target, backup);
      movedOld = true;
    }
    execFileSync("ditto", [sourceApp, target], { stdio: "pipe" });
    if (movedOld) fs.rmSync(backup, { recursive: true, force: true });
    return target;
  } catch (error) {
    fs.rmSync(target, { recursive: true, force: true });
    if (movedOld && fs.existsSync(backup)) fs.renameSync(backup, target);
    throw error;
  }
}

function findAppBundle(rootDir) {
  const direct = path.join(rootDir, APP_BUNDLE);
  if (fs.existsSync(direct)) return direct;
  for (const name of fs.readdirSync(rootDir)) {
    if (name.endsWith(".app")) return path.join(rootDir, name);
  }
  throw Error(`압축/이미지 내부에서 ${APP_BUNDLE}을 찾을 수 없습니다.`);
}

function installMacArtifact(artifactPath, { installDir, launch = true } = {}) {
  const destDir = installDir
    ? path.resolve(installDir)
    : defaultMacInstallDir();
  const ext = path.extname(artifactPath).toLowerCase();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "inbody-ai-install-"));
  let mounted = "";
  try {
    let appSource;
    if (ext === ".zip") {
      execFileSync("ditto", ["-xk", artifactPath, work], { stdio: "pipe" });
      appSource = findAppBundle(work);
    } else if (ext === ".dmg") {
      mounted = path.join(work, "mnt");
      fs.mkdirSync(mounted, { recursive: true });
      execFileSync(
        "hdiutil",
        [
          "attach",
          "-readonly",
          "-nobrowse",
          "-mountpoint",
          mounted,
          artifactPath,
        ],
        { stdio: "pipe" },
      );
      appSource = findAppBundle(mounted);
    } else {
      throw Error(`macOS에서 지원하지 않는 패키지 형식입니다: ${ext}`);
    }
    const installedPath = replaceAppBundle(appSource, destDir);
    if (launch) {
      execFileSync("open", ["-a", installedPath], { stdio: "ignore" });
    }
    return installedPath;
  } finally {
    if (mounted) {
      try {
        execFileSync("hdiutil", ["detach", mounted, "-quiet"], {
          stdio: "ignore",
        });
      } catch {}
    }
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function installWindowsArtifact(artifactPath, { silent = false } = {}) {
  const ext = path.extname(artifactPath).toLowerCase();
  if (ext !== ".exe") {
    throw Error(`Windows 자동 설치는 Setup.exe 형식이 필요합니다: ${ext}`);
  }
  execFileSync(artifactPath, silent ? ["/S"] : [], { stdio: "inherit" });
  return path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "Programs",
    PRODUCT_NAME,
    `${PRODUCT_NAME}.exe`,
  );
}

function codexEnvPath(env = process.env, home = os.homedir()) {
  const dir = env.CODEX_HOME
    ? path.resolve(env.CODEX_HOME)
    : path.join(home, ".codex");
  return path.join(dir, ".env");
}

function isInBodyGatewayUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    const allowedHost =
      host === "api.weareinbodyai.com" ||
      /^inbodyairesourcemanagement(?:-[a-z0-9-]+)?\.azure-api\.net$/.test(host);
    return allowedHost && parsed.pathname.startsWith("/codex/");
  } catch {
    return false;
  }
}

function unquoteTomlString(raw) {
  const value = String(raw || "").trim();
  if (value.startsWith('"')) {
    const match = /^"((?:[^"\\]|\\.)*)"/.exec(value);
    return match ? match[1].replace(/\\(["\\])/g, "$1") : "";
  }
  if (value.startsWith("'")) {
    const match = /^'([^']*)'/.exec(value);
    return match ? match[1] : "";
  }
  return "";
}

function parseTomlInlineMap(raw) {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return {};
  const body = raw.slice(start + 1, end);
  const entries = {};
  const pair =
    /(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/g;
  for (let match = pair.exec(body); match; match = pair.exec(body)) {
    const key = (match[1] || match[2] || match[3] || "").toLowerCase();
    const val = (match[4] ?? match[5] ?? "").replace(/\\(["\\])/g, "$1").trim();
    if (key) entries[key] = val;
  }
  return entries;
}

function readCodexConfigApimKey(env = process.env, home = os.homedir()) {
  const dir = env.CODEX_HOME
    ? path.resolve(env.CODEX_HOME)
    : path.join(home, ".codex");
  const file = path.join(dir, "config.toml");
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536)
      return { key: "", source: "" };
    const text = fs.readFileSync(file, "utf8");
    let preferredProvider = "";
    let section = "";
    const providers = Object.create(null);
    const ensure = (id) =>
      (providers[id] ??= { baseUrl: "", envHeaders: {}, headers: {} });
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const header = /^\[\s*([^\]]+?)\s*\](?:\s*#.*)?$/.exec(line);
      if (header) {
        section = header[1].trim();
        continue;
      }
      if (!section) {
        const modelProvider = /^model_provider\s*=\s*(.+)$/.exec(line);
        if (modelProvider)
          preferredProvider = unquoteTomlString(modelProvider[1]);
        continue;
      }
      const providerSection =
        /^model_providers\.([A-Za-z0-9_-]+)(?:\.(env_http_headers|http_headers))?$/.exec(
          section,
        );
      if (!providerSection) continue;
      const target = ensure(providerSection[1]);
      const subtable = providerSection[2];
      if (subtable) {
        const kv = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=\s*(.+)$/.exec(
          line,
        );
        if (!kv) continue;
        const k = (kv[1] || kv[2] || kv[3] || "").toLowerCase();
        const v = unquoteTomlString(kv[4]);
        if (k && v) {
          if (subtable === "env_http_headers") target.envHeaders[k] = v;
          else target.headers[k] = v;
        }
        continue;
      }
      const baseMatch = /^base_url\s*=\s*(.+)$/.exec(line);
      if (baseMatch) {
        target.baseUrl = unquoteTomlString(baseMatch[1]);
        continue;
      }
      const envMap = /^env_http_headers\s*=\s*(\{.*\})(?:\s*#.*)?$/.exec(line);
      if (envMap) {
        Object.assign(target.envHeaders, parseTomlInlineMap(envMap[1]));
        continue;
      }
      const hdrMap = /^http_headers\s*=\s*(\{.*\})(?:\s*#.*)?$/.exec(line);
      if (hdrMap) {
        Object.assign(target.headers, parseTomlInlineMap(hdrMap[1]));
      }
    }
    const order = Object.keys(providers);
    if (preferredProvider && Object.hasOwn(providers, preferredProvider)) {
      order.sort((a, b) =>
        a === preferredProvider ? -1 : b === preferredProvider ? 1 : 0,
      );
    }
    for (const id of order) {
      const p = providers[id];
      if (!isInBodyGatewayUrl(p.baseUrl)) continue;
      const envName = p.envHeaders["api-key"];
      if (envName && /^[A-Z_][A-Z0-9_]*$/i.test(envName)) {
        const envVal = String(env?.[envName] || "").trim();
        if (/^[0-9a-f]{32}$/i.test(envVal))
          return { key: envVal, source: "env" };
      }
      const inlineKey = String(p.headers["api-key"] || "").trim();
      if (/^[0-9a-f]{32}$/i.test(inlineKey))
        return { key: inlineKey, source: file };
    }
    return { key: "", source: "" };
  } catch {
    return { key: "", source: "" };
  }
}

function readExistingApimKey(env = process.env, home = os.homedir()) {
  if (env.APIM_API_KEY && /^[0-9a-f]{32}$/i.test(env.APIM_API_KEY.trim())) {
    return { key: env.APIM_API_KEY.trim(), source: "env" };
  }
  const file = codexEnvPath(env, home);
  try {
    const info = fs.lstatSync(file);
    if (info.isFile() && !info.isSymbolicLink() && info.size <= 65536) {
      const text = fs.readFileSync(file, "utf8");
      let found = "";
      for (const line of text.split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?APIM_API_KEY\s*=\s*(.+?)\s*$/.exec(line);
        if (!m) continue;
        let val = m[1].trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        )
          val = val.slice(1, -1).trim();
        if (/^[0-9a-f]{32}$/i.test(val)) found = val;
      }
      if (found) return { key: found, source: file };
    }
  } catch {
    // Fall through to $CODEX_HOME/config.toml.
  }
  return readCodexConfigApimKey(env, home);
}

function saveApimKeyToCodexEnv(key, env = process.env, home = os.homedir()) {
  const trimmed = String(key || "").trim();
  if (!/^[0-9a-f]{32}$/i.test(trimmed)) {
    throw Error("InBody APIM 구독 키는 32자리 16진수 문자열이어야 합니다.");
  }
  const file = codexEnvPath(env, home);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const existing = [];
  if (fs.existsSync(file)) {
    const info = fs.lstatSync(file);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw Error(`보안상 심볼릭 링크 .env 파일은 수정할 수 없습니다: ${file}`);
    }
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      if (/^\s*(?:export\s+)?APIM_API_KEY\s*=/.test(line)) continue;
      if (line.length > 0) existing.push(line);
    }
  }
  existing.push(`APIM_API_KEY=${trimmed}`);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, existing.join("\n") + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}

async function validateApimKey(
  key,
  { gateway = DEFAULT_GATEWAY, request = fetch } = {},
) {
  const res = await request(`${gateway}/models/gpt-6.1-terra`, {
    headers: { "api-key": key },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 401)
    throw Error("InBody AI 게이트웨이가 이 키를 거부했습니다. (HTTP 401)");
  if (res.status === 403)
    throw Error(
      "접근이 차단되었습니다(HTTP 403). 사내 네트워크(VPN) 연결 상태 또는 구독 권한을 확인해 주세요.",
    );
  if (!res.ok)
    throw Error(`InBody AI 게이트웨이 응답 오류 (HTTP ${res.status})`);
  return true;
}

function findInstalledApp(platform = process.platform, home = os.homedir()) {
  if (platform === "darwin") {
    for (const dir of ["/Applications", path.join(home, "Applications")]) {
      const candidate = path.join(dir, APP_BUNDLE);
      if (fs.existsSync(candidate)) return candidate;
    }
    return "";
  }
  if (platform === "win32") {
    const local =
      process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const candidate = path.join(
      local,
      "Programs",
      PRODUCT_NAME,
      `${PRODUCT_NAME}.exe`,
    );
    return fs.existsSync(candidate) ? candidate : "";
  }
  return "";
}

module.exports = {
  PRODUCT_NAME,
  APP_BUNDLE,
  DEFAULT_GATEWAY,
  PORTAL_URL,
  INBODY_DOWNLOAD_ORIGIN,
  DEFAULT_BASE_URL,
  targetKey,
  assertSafeUrl,
  assertSafeFileName,
  isInBodyDownloadUrl,
  authRequestHeaders,
  sha256File,
  verifyChecksum,
  selectArtifact,
  fetchManifest,
  downloadFile,
  defaultMacInstallDir,
  installMacArtifact,
  installWindowsArtifact,
  codexEnvPath,
  readExistingApimKey,
  saveApimKeyToCodexEnv,
  validateApimKey,
  findInstalledApp,
};
