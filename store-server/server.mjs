// A tiny local server for this fork: serves the built app and a named
// document store, so drawings are saved on this PC as plain
// `<name>.excalidraw` files that tools (and agents) can read directly.
//
//   node store-server/server.mjs
//
// Env: PORT (5300), HOST (127.0.0.1), BUILD_DIR (excalidraw-app/build),
// STORE_DIR (../excalidraw-docs next to this repo). No dependencies.
//
// API:
//   GET    /api/docs          -> [{ name, updated, size }]
//   GET    /api/docs/<name>   -> the .excalidraw JSON
//   PUT    /api/docs/<name>   -> save (body: .excalidraw JSON); the previous
//                                version is kept in STORE_DIR/.history/
//   DELETE /api/docs/<name>   -> moves it to .history/
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const PORT = Number(process.env.PORT || 5300);
const HOST = process.env.HOST || "127.0.0.1";
const BUILD_DIR = path.resolve(
  process.env.BUILD_DIR || path.join(repo, "excalidraw-app", "build"),
);
const STORE_DIR = path.resolve(
  process.env.STORE_DIR || path.join(repo, "..", "excalidraw-docs"),
);
const HISTORY_DIR = path.join(STORE_DIR, ".history");
const HISTORY_KEEP = 30;
const HISTORY_EVERY_MS = 5 * 60 * 1000;
const MAX_BODY = 50 * 1024 * 1024;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

/** A document name: lowercase words joined by `-`, `_` or `/` for folders. */
export function cleanName(raw) {
  const name = decodeURIComponent(raw)
    .trim()
    .toLowerCase()
    .replace(/\.excalidraw$/, "")
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/\/+/g, "/")
    .replace(/^[-/]+|[-/]+$/g, "");
  if (
    !name ||
    name
      .split("/")
      .some((part) => !part || part.startsWith(".") || part === "..")
  ) {
    return null;
  }
  return name;
}

const docPath = (name) =>
  path.join(STORE_DIR, ...name.split("/")) + ".excalidraw";

async function listDocs(dir = STORE_DIR, prefix = "") {
  const out = [];
  let entries = [];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...(await listDocs(full, `${prefix}${e.name}/`)));
    } else if (e.name.endsWith(".excalidraw")) {
      const st = await fs.stat(full);
      out.push({
        name: prefix + e.name.slice(0, -".excalidraw".length),
        updated: st.mtime.toISOString(),
        size: st.size,
      });
    }
  }
  return out;
}

async function keepHistory(name, force = false) {
  const from = docPath(name);
  try {
    await fs.access(from);
  } catch {
    return;
  }
  await fs.mkdir(HISTORY_DIR, { recursive: true });
  const flat = name.replace(/\//g, "__");
  // Autosave writes every few seconds: keep at most one copy per
  // HISTORY_EVERY_MS, so the history spans hours, not minutes.
  const mine = (await fs.readdir(HISTORY_DIR))
    .filter((f) => f.startsWith(`${flat}--`))
    .sort();
  if (mine.length && !force) {
    const st = await fs.stat(path.join(HISTORY_DIR, mine[mine.length - 1]));
    if (Date.now() - st.mtimeMs < HISTORY_EVERY_MS) {
      return;
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await fs.copyFile(
    from,
    path.join(HISTORY_DIR, `${flat}--${stamp}.excalidraw`),
  );
  const old = (await fs.readdir(HISTORY_DIR))
    .filter((f) => f.startsWith(`${flat}--`))
    .sort();
  for (const f of old.slice(0, Math.max(0, old.length - HISTORY_KEEP))) {
    await fs.rm(path.join(HISTORY_DIR, f), { force: true });
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const send = (res, code, body, type = "application/json; charset=utf-8") => {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(
    typeof body === "string" || Buffer.isBuffer(body)
      ? body
      : JSON.stringify(body),
  );
};

async function api(req, res, rest) {
  if (rest === "" || rest === "/") {
    if (req.method !== "GET") return send(res, 405, { error: "method" });
    const docs = await listDocs();
    docs.sort((a, b) => b.updated.localeCompare(a.updated));
    return send(res, 200, docs);
  }
  const name = cleanName(rest.replace(/^\//, ""));
  if (!name) return send(res, 400, { error: "bad name" });
  const file = docPath(name);
  if (req.method === "GET") {
    try {
      return send(res, 200, await fs.readFile(file, "utf8"));
    } catch {
      return send(res, 404, { error: "not found" });
    }
  }
  if (req.method === "PUT") {
    const body = await readBody(req);
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return send(res, 400, { error: "not JSON" });
    }
    if (parsed?.type !== "excalidraw" || !Array.isArray(parsed.elements)) {
      return send(res, 400, { error: "not an excalidraw scene" });
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await keepHistory(name);
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(parsed, null, 2));
    await fs.rename(tmp, file);
    return send(res, 200, { name, saved: new Date().toISOString() });
  }
  if (req.method === "DELETE") {
    await keepHistory(name, true);
    await fs.rm(file, { force: true });
    return send(res, 200, { name, deleted: true });
  }
  return send(res, 405, { error: "method" });
}

async function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split("?")[0]);
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.resolve(BUILD_DIR, "." + rel);
  if (!file.startsWith(BUILD_DIR))
    return send(res, 403, "forbidden", "text/plain");
  let target = file;
  try {
    const st = await fs.stat(target);
    if (st.isDirectory()) target = path.join(target, "index.html");
  } catch {
    target = path.join(BUILD_DIR, "index.html"); // the app's own routes
  }
  try {
    const data = await fs.readFile(target);
    const type = TYPES[path.extname(target)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    res.end(data);
  } catch {
    send(res, 404, "not found", "text/plain");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = req.url || "/";
    if (
      url === "/api/docs" ||
      url.startsWith("/api/docs/") ||
      url.startsWith("/api/docs?")
    ) {
      return await api(req, res, url.split("?")[0].slice("/api/docs".length));
    }
    if (req.method !== "GET" && req.method !== "HEAD")
      return send(res, 405, { error: "method" });
    return await serveStatic(req, res, url);
  } catch (err) {
    send(res, 500, { error: String(err?.message || err) });
  }
});

await fs.mkdir(STORE_DIR, { recursive: true });
server.listen(PORT, HOST, () => {
  console.log(
    `excalidraw on http://${HOST}:${PORT}/ ; documents in ${STORE_DIR}`,
  );
});
