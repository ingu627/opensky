const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { OpenAI } = require("./openai");
const { validModel } = require("./providers");

// InBody AI Gateway (Azure Front Door -> APIM codex-via-apim-v1 -> Microsoft Foundry).
// Uses the OpenAI Responses API with subscription key auth in the `api-key` header.
const base = "https://api.weareinbodyai.com/codex/openai/v1";
const portal = "https://developer.weareinbodyai.com";

const hexKey = /^[0-9a-f]{32}$/i;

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

// Read an InBody APIM subscription key from $CODEX_HOME/config.toml (written by
// InBody's ChatGPT/Codex desktop setup on Windows) only when the provider's
// base_url explicitly targets an InBody APIM gateway over HTTPS.
function readCodexConfigKey(env = process.env, home = os.homedir()) {
  const folder = env?.CODEX_HOME
    ? path.resolve(env.CODEX_HOME)
    : path.join(home, ".codex");
  const file = path.join(folder, "config.toml");
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) return "";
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
        if (modelProvider) {
          preferredProvider = unquoteTomlString(modelProvider[1]);
        }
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
        if (hexKey.test(envVal)) return envVal;
      }
      const inlineKey = String(p.headers["api-key"] || "").trim();
      if (hexKey.test(inlineKey)) return inlineKey;
    }
    return "";
  } catch {
    return "";
  }
}

// Read APIM_API_KEY from $CODEX_HOME/.env (written by InBody's install_byok.sh)
// or fall back to $CODEX_HOME/config.toml (written by Windows ChatGPT/Codex
// desktop setup) so macOS/Windows GUI launches find an existing employee key.
function readCodexEnvKey(env = process.env, home = os.homedir()) {
  const folder = env?.CODEX_HOME
    ? path.resolve(env.CODEX_HOME)
    : path.join(home, ".codex");
  const file = path.join(folder, ".env");
  try {
    const info = fs.lstatSync(file);
    if (info.isFile() && !info.isSymbolicLink() && info.size <= 65536) {
      const text = fs.readFileSync(file, "utf8");
      let found = "";
      for (const line of text.split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?APIM_API_KEY\s*=\s*(.+?)\s*$/.exec(
          line,
        );
        if (!match) continue;
        let value = match[1].trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        )
          value = value.slice(1, -1).trim();
        if (hexKey.test(value)) found = value;
      }
      if (found) return found;
    }
  } catch {
    // Fall through to $CODEX_HOME/config.toml when .env is absent.
  }
  return readCodexConfigKey(env, home);
}

async function inbodyModels(key, request = fetch) {
  if (!key) return [];
  const response = await request(base + "/models", {
    headers: { "api-key": key },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("InBody AI model list unavailable.");
  const data = (await response.json())?.data;
  if (!Array.isArray(data)) throw Error("InBody AI model list unavailable.");
  const seen = new Set();
  const models = [];
  for (const model of data) {
    const id = model?.id;
    if (
      !validModel("inbody", id) ||
      seen.has(id) ||
      model.capabilities?.responses === false
    )
      continue;
    seen.add(id);
    models.push({
      id,
      displayName:
        typeof model.display_name === "string" ? model.display_name : id,
      dailyCallCost:
        typeof model.daily_call_cost === "number" ? model.daily_call_cost : 1,
      quotaBasis:
        typeof model.quota_basis === "string"
          ? model.quota_basis
          : "weighted_calls",
    });
  }
  return models;
}

// Zero-cost quota lookup backed by APIM's GET /quota policy fragment.
async function inbodyQuota(key, request = fetch) {
  if (!key) return null;
  const response = await request(base + "/quota", {
    headers: { "api-key": key },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("InBody AI quota unavailable.");
  const body = await response.json();
  const calls = body?.premium?.calls ?? {};
  return {
    dayKey: typeof body?.dayKey === "string" ? body.dayKey : "",
    used: Number(calls.used) || 0,
    limit: Number(calls.limit) || 0,
    remaining: Number(calls.remaining) || 0,
    exhausted: Boolean(calls.exhausted),
    fallback: Boolean(body?.routing?.automaticFallbackForPremiumRequests),
    fallbackModel:
      typeof body?.fallbackModel === "string" ? body.fallbackModel : "",
  };
}

class InBodyAI extends OpenAI {
  static label = "InBody AI";
  static base = base;
  static portal = portal;
  static endpoint = base + "/responses";
  static authHeader = "api-key";

  constructor(...args) {
    super(...args);
    // Enables APIM sticky region routing, self-heal and Azure prompt caching.
    this.cacheKey = "opensky-" + randomUUID();
  }

  payload(messages, dialogue) {
    return {
      ...super.payload(messages, dialogue),
      prompt_cache_key: this.cacheKey,
    };
  }

  close() {
    super.close();
    this.cacheKey = "opensky-" + randomUUID();
  }
}

module.exports = {
  InBodyAI,
  inbodyModels,
  inbodyQuota,
  readCodexEnvKey,
  readCodexConfigKey,
  base,
  portal,
};
