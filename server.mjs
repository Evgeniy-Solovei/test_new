import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { classify } from "./mock-ai.mjs";

const AI_TIMEOUT_MS = 300;
const MAX_BODY_BYTES = 64 * 1024;
const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readRequestText(request) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("body_too_large");
    chunks.push(chunk);
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("invalid_json");
  }

  if (!isPlainObject(payload)) throw new Error("invalid_payload");
  if (typeof payload.text !== "string" || payload.text.trim() === "") {
    throw new Error("invalid_text");
  }
  return payload.text;
}

/**
 * Accepts only a JSON object with an allowed topic and a non-blank draft.
 * Any other provider output is treated as unusable and goes to manual review.
 */
function parseModelResult(raw) {
  if (typeof raw !== "string") return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;
  if (!ALLOWED_TOPICS.has(parsed.topic)) return null;
  if (typeof parsed.draft !== "string" || parsed.draft.trim() === "") return null;

  return { topic: parsed.topic, draft: parsed.draft.trim() };
}

async function getTriage(text) {
  const controller = new AbortController();
  let timer;

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("ai_timeout"));
    }, AI_TIMEOUT_MS);
  });

  const attempt = (async () => {
    const raw = await classify(text, { signal: controller.signal });
    return parseModelResult(raw);
  })();

  try {
    // Race also covers a provider that ignores the abort signal.
    return await Promise.race([attempt, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function handleTriage(request, response) {
  let text;
  try {
    text = await readRequestText(request);
  } catch {
    return json(response, 400, { status: "invalid_input" });
  }

  const result = await getTriage(text);
  if (result === null) {
    return json(response, 200, {
      status: "manual_review",
      topic: null,
      draft: null,
    });
  }

  return json(response, 200, {
    status: "ready",
    topic: result.topic,
    draft: result.draft,
  });
}

export function createTriageServer() {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(html);
      return;
    }

    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }

    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  createTriageServer().listen(Number(process.env.PORT || 3000), "127.0.0.1");
}
