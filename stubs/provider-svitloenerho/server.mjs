// Заглушка зовнішнього постачальника «Світлоенерго»: POST /v2/charge.
// Затримка детермінована: звичайний виклик 1250–1350 мс, кожен 77-й — 3500–4900 мс.
// Лічильник живе в процесі, тож частка повільних викликів не залежить від версії provider-gw.
// Телеметрії немає: це третя сторона, у трейсі її видно як клієнтський спан provider-gw.
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 3180);
const SLOW_EVERY = 77;

let calls = 0;
let slowCalls = 0;

function nextDelayMs() {
  const n = calls++;
  if (n % SLOW_EVERY === SLOW_EVERY - 1) {
    const k = slowCalls++;
    return 3500 + ((k * 337) % 1401);
  }
  return 1250 + ((n * 37) % 101);
}

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, calls, slow_calls: slowCalls }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/v2/charge") {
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
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    if (!body || typeof body.payment_id !== "string" || !Number.isInteger(body.amount_kop)) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_body" }));
      return;
    }
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "succeeded" }));
    }, nextDelayMs());
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`provider-svitloenerho stub on :${PORT}`);
});

process.on("SIGTERM", () => server.close(() => process.exit(0)));
