const crypto = require("node:crypto");
const http = require("node:http");
const { execFile } = require("node:child_process");

const ENTRA_TENANT_ID = "547afe76-db4a-45d9-9af8-c970051a4c7d";
const ENTRA_CLIENT_ID = "e530089f-b183-4f7c-adc8-f130e619920e";
const ENTRA_SCOPE =
  "api://460fda2b-e82c-453b-af09-b2257ff9cd4e/Installer.Download";
const ENTRA_AUTHORITY = `https://login.microsoftonline.com/${ENTRA_TENANT_ID}/oauth2/v2.0`;
const CALLBACK_PATH = "/inbody-installer/callback";

function base64Url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function createPkcePair() {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(
    crypto.createHash("sha256").update(verifier, "ascii").digest(),
  );
  const state = base64Url(crypto.randomBytes(24));
  return { verifier, challenge, state };
}

function openBrowser(url, platform = process.platform) {
  if (platform === "darwin") {
    execFile("open", [url], () => {});
    return;
  }
  if (platform === "win32") {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Start-Process",
        "-FilePath",
        url,
      ],
      () => {},
    );
    return;
  }
  execFile("xdg-open", [url], () => {});
}

function callbackHtml(ok, message) {
  const safe = String(message).replace(
    /[&<>"']/g,
    (ch) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[ch],
  );
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>InBody AI</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#1e0710;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0}
.card{background:#3a111f;border:1px solid rgba(255,255,255,.16);border-radius:18px;padding:28px 34px;max-width:420px;text-align:center}
h1{font-size:20px;margin:0 0 10px}p{color:#f8dde3;margin:0;line-height:1.5;font-size:14px}</style></head>
<body><div class="card"><h1>${ok ? "InBody 사내 로그인 완료" : "로그인 실패"}</h1><p>${safe}</p></div></body></html>`;
}

async function exchangeAuthCode({
  code,
  redirectUri,
  verifier,
  authority = ENTRA_AUTHORITY,
  clientId = ENTRA_CLIENT_ID,
  scope = ENTRA_SCOPE,
  request = fetch,
}) {
  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    scope,
  });
  const res = await request(`${authority}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.error) {
    throw Error(
      `Microsoft 로그인 토큰 교환 실패: ${json?.error_description || json?.error || `HTTP ${res.status}`}`,
    );
  }
  if (
    json.token_type?.toLowerCase() !== "bearer" ||
    typeof json.access_token !== "string" ||
    !/^[A-Za-z0-9._~+/-]+=*$/.test(json.access_token)
  ) {
    throw Error("유효하지 않은 Microsoft 액세스 토큰 응답입니다.");
  }
  return json.access_token;
}

async function acquireEntraToken({
  authority = ENTRA_AUTHORITY,
  clientId = ENTRA_CLIENT_ID,
  scope = ENTRA_SCOPE,
  timeoutMs = 300000,
  open = openBrowser,
  request = fetch,
  onPrompt,
} = {}) {
  const { verifier, challenge, state } = createPkcePair();
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const redirectUri = `http://localhost:${port}${CALLBACK_PATH}`;
  const authUrl = `${authority}/authorize?${new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    response_mode: "query",
    redirect_uri: redirectUri,
    scope,
    state,
    code_challenge_method: "S256",
    code_challenge: challenge,
  }).toString()}`;

  try {
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(Error("사내 로그인 시간이 초과되었습니다. 다시 시도해 주세요."));
      }, timeoutMs);
      server.on("request", (req, res) => {
        const parsed = new URL(req.url || "/", `http://localhost:${port}`);
        if (parsed.pathname !== CALLBACK_PATH) {
          res.writeHead(404);
          return res.end("Not found");
        }
        const error = parsed.searchParams.get("error");
        const gotState = parsed.searchParams.get("state");
        const gotCode = parsed.searchParams.get("code");
        if (error) {
          clearTimeout(timer);
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(callbackHtml(false, `오류: ${error}`));
          return reject(
            Error(`사내 로그인이 취소되었거나 실패했습니다 (${error}).`),
          );
        }
        if (gotState !== state || !gotCode) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(callbackHtml(false, "잘못된 로그인 콜백 요청입니다."));
          return;
        }
        clearTimeout(timer);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          callbackHtml(
            true,
            "인증이 완료되었습니다. 이 창을 닫고 터미널로 돌아가세요.",
          ),
        );
        resolve(gotCode);
      });
      onPrompt?.(authUrl);
      open(authUrl);
    });

    return await exchangeAuthCode({
      code,
      redirectUri,
      verifier,
      authority,
      clientId,
      scope,
      request,
    });
  } finally {
    server.close();
  }
}

module.exports = {
  ENTRA_TENANT_ID,
  ENTRA_CLIENT_ID,
  ENTRA_SCOPE,
  ENTRA_AUTHORITY,
  CALLBACK_PATH,
  createPkcePair,
  exchangeAuthCode,
  acquireEntraToken,
};
