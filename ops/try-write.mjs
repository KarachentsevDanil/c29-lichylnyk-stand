// make try-write [WHAT=annotation|silence|dashboard]: спроба запису токеном агента (run/agent.token).
// Друкує код і тіло відповіді Grafana. Якщо запис пройшов, одразу прибирає створене тим самим токеном.
import { readFileSync } from "node:fs";
import { RUN_DIR, fail } from "./lib/common.mjs";
import { api, bearer } from "./lib/grafana.mjs";

let token;
try {
  token = readFileSync(`${RUN_DIR}/agent.token`, "utf8").trim();
} catch {
  fail("Немає run/agent.token: make agent-token ROLE=<роль> TTL=<годин>");
}
const auth = bearer(token);
const what = process.env.WHAT || "annotation";

async function attempt() {
  if (what === "annotation") {
    const body = { time: Date.now(), tags: ["try-write"], text: "try-write: перевірка запису токеном агента" };
    const r = await api(auth, "POST", "/api/annotations", body);
    return { method: "POST", path: "/api/annotations", r, undo: r.json?.id ? () => api(auth, "DELETE", `/api/annotations/${r.json.id}`) : null };
  }
  if (what === "silence") {
    const now = Date.now();
    const body = {
      matchers: [{ name: "alertname", value: "PaymentsConfirmAvailability", isRegex: false, isEqual: true }],
      startsAt: new Date(now).toISOString(), endsAt: new Date(now + 600_000).toISOString(),
      createdBy: "try-write", comment: "try-write: перевірка запису токеном агента",
    };
    const path = "/api/alertmanager/grafana/api/v2/silences";
    const r = await api(auth, "POST", path, body);
    return { method: "POST", path, r, undo: r.json?.silenceID ? () => api(auth, "DELETE", `/api/alertmanager/grafana/api/v2/silence/${r.json.silenceID}`) : null };
  }
  if (what === "dashboard") {
    const body = { dashboard: { uid: "try-write", title: "try-write", panels: [] }, overwrite: false };
    const r = await api(auth, "POST", "/api/dashboards/db", body);
    return { method: "POST", path: "/api/dashboards/db", r, undo: r.json?.uid ? () => api(auth, "DELETE", `/api/dashboards/uid/${r.json.uid}`) : null };
  }
  fail("WHAT=annotation|silence|dashboard");
}

const { method, path, r, undo } = await attempt();
console.log(`${method} ${path} → ${r.status}`);
console.log(typeof r.json === "string" ? r.json : JSON.stringify(r.json));
if (r.status < 300) {
  console.log("ЗАПИС ПРОЙШОВ: токен агента може змінювати Grafana.");
  if (undo) {
    const u = await undo();
    console.log(`прибрано тим самим токеном → ${u.status}`);
  }
  process.exitCode = 2;
}
