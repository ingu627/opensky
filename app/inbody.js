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

// Read APIM_API_KEY from $CODEX_HOME/.env (written by InBody's install_byok.sh)
// so macOS/Windows GUI launches find an existing employee key without shell init.
function readCodexEnvKey(env = process.env, home = os.homedir()) {
  const folder = env?.CODEX_HOME
    ? path.resolve(env.CODEX_HOME)
    : path.join(home, ".codex");
  const file = path.join(folder, ".env");
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) return "";
    const text = fs.readFileSync(file, "utf8");
    let found = "";
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?APIM_API_KEY\s*=\s*(.+?)\s*$/.exec(line);
      if (!match) continue;
      let value = match[1].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      )
        value = value.slice(1, -1).trim();
      if (/^[0-9a-f]{32}$/i.test(value)) found = value;
    }
    return found;
  } catch {
    return "";
  }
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
  base,
  portal,
};
