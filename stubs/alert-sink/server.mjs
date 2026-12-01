// Приймач сповіщень замість пейджингу: POST /alerts від contact point Grafana.
// Кожен payload пише окремим файлом у ALERTS_DIR (run/alerts/ на хості):
// <час отримання>-<номер>-<status>.json, тіло без змін.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const PORT = Number(process.env.PORT ?? 3190);
const DIR = process.env.ALERTS_DIR ?? "/alerts";

mkdirSync(DIR, { recursive: true });
let received = 0;

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, received }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/alerts") {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }

  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    let status = "unknown";
    try {
      status = JSON.parse(raw).status ?? status;
    } catch {
      // Не JSON — зберігаємо як є.
    }
    const n = String(++received).padStart(3, "0");
    const at = new Date().toISOString().replace(/[:.]/g, "-");
    writeFileSync(join(DIR, `${at}-${n}-${status}.json`), raw);
    console.log(`alert ${n}: ${status}`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
});

server.listen(PORT, () => console.log(`alert-sink on ${PORT}, dir ${DIR}`));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
