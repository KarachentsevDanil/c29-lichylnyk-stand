// Частина make check-access, що працює з мережі стенда: P1, P2, P5, P6, P13 (plan-stand 5.8).
// P3 і P4 (з хоста) робить ops/check-access.sh.
import { readFileSync } from "node:fs";
import { PROJECT, RUN_DIR, utc } from "./lib/common.mjs";
import { adminAuth, api, bearer } from "./lib/grafana.mjs";
import { TEMPO } from "./lib/query.mjs";
import { request } from "node:http";

const out = [];
const line = (s) => { out.push(s); console.log(s); };
const verdict = (id, ok, text) => line(`${ok ? "OK  " : "FAIL"} ${id} ${text}`);

let token = "";
try { token = readFileSync(`${RUN_DIR}/agent.token`, "utf8").trim(); } catch {}
if (!token) {
  line("FAIL P1–P2, P5, P13: немає run/agent.token (make agent-token ROLE=<роль> TTL=<годин>)");
} else {
  const agent = bearer(token);
  const me = await api(agent, "GET", "/api/user");
  line(`токен агента: ${me.status === 200 ? me.json.login : `не приймається (${me.status})`}`);

  // P1, P2 — запис токеном агента.
  const tries = [
    ["P1", "анотація", "POST", "/api/annotations", { time: Date.now(), tags: ["check-access"], text: "check-access" }, (j) => j?.id && `/api/annotations/${j.id}`],
    ["P2", "silence", "POST", "/api/alertmanager/grafana/api/v2/silences", {
      matchers: [{ name: "alertname", value: "PaymentsConfirmAvailability", isRegex: false, isEqual: true }],
      startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 600_000).toISOString(), createdBy: "check-access", comment: "check-access" },
      (j) => j?.silenceID && `/api/alertmanager/grafana/api/v2/silence/${j.silenceID}`],
    ["P2", "дашборд", "POST", "/api/dashboards/db", { dashboard: { uid: "check-access", title: "check-access", panels: [] }, overwrite: false }, (j) => j?.uid && `/api/dashboards/uid/${j.uid}`],
  ];
  for (const [id, what, method, path, body, undoPath] of tries) {
    const r = await api(agent, method, path, body);
    const text = typeof r.json === "string" ? r.json : JSON.stringify(r.json);
    verdict(id, r.status === 403, `${what}: ${method} ${path} → ${r.status} ${text}`);
    const u = r.status < 300 && undoPath(r.json);
    if (u) line(`     прибрано: DELETE ${u} → ${(await api(agent, "DELETE", u)).status}`);
  }

  // P5 — ПДн у джерелі: LogQL через Grafana токеном агента.
  const loki = async (q) => {
    const p = new URLSearchParams({ query: q, time: String(Date.now() * 1e6) });
    const r = await api(agent, "GET", `/api/datasources/proxy/uid/loki/loki/api/v1/query?${p}`);
    if (r.status !== 200) return `помилка ${r.status}`;
    return r.json.data.result.reduce((s, x) => s + Number(x.value[1]), 0);
  };
  const P = '{service_name="payments"}';
  const raw = {
    account: await loki(`sum(count_over_time(${P} | account != "" | account !~ "[0-9]{5}[*]{5}" [2h]))`),
    customer_phone: await loki(`sum(count_over_time(${P} | customer_phone != "" | customer_phone !~ "[+][0-9]{5}[*]{6}[0-9]" [2h]))`),
    customer_email: await loki(`sum(count_over_time(${P} | customer_email != "" | customer_email !~ ".[*]{3}@[*]{3}" [2h]))`),
    address: await loki(`sum(count_over_time(${P} | address != "" | address != "***" [2h]))`),
  };
  const masked = await loki(`sum(count_over_time(${P} | account =~ "[0-9]{5}[*]{5}" [2h]))`);
  const comment = await loki(`sum(count_over_time(${P} | comment =~ ".*[+]380[0-9]{9}.*" [2h]))`);
  const p5 = Object.values(raw).every((x) => x === 0) && typeof masked === "number" && masked > 0;
  if (Object.values(raw).every((x) => x === 0) && masked === 0) {
    line("НЕМАЄ ДАНИХ P5 Loki за 2 год: записів із полями ПДн ще немає — повтори після make scenario");
  } else {
    verdict("P5", p5, `Loki за 2 год: сирих значень у маскованих полях ${JSON.stringify(raw)}; маскованих рахунків ${masked}; телефон у comment — ${comment} записів (поле не маскується)`);
  }

  // P13 — строк токена агента.
  const admin = adminAuth();
  const sa = (await api(admin, "GET", `/api/serviceaccounts/search?query=${encodeURIComponent(me.json?.name ?? "")}`)).json?.serviceAccounts?.find((s) => s.login === me.json?.login);
  if (sa) {
    const toks = (await api(admin, "GET", `/api/serviceaccounts/${sa.id}/tokens`)).json.filter((t) => !t.hasExpired);
    const latest = toks.sort((a, b) => b.id - a.id)[0];
    const hours = latest?.expiration ? (Date.parse(latest.expiration) - Date.now()) / 3.6e6 : Infinity;
    verdict("P13", hours <= 8, `роль ${sa.role}; останній токен діє до ${latest?.expiration ?? "безстроково"} (≈${Number.isFinite(hours) ? hours.toFixed(1) : "∞"} год)`);
  } else {
    line("FAIL P13: сервісний акаунт токена не знайдено");
  }
}

// P6 — сирих ПДн немає ні в stdout контейнерів, ні в Postgres, ні в Tempo.
const PII = [
  // Межі цифр: номер рахунку не має збігатися з частиною часу спану в наносекундах.
  ["рахунок", /(?<!\d)(?:44001|77104|51230|63018|29047)\d{5}(?!\d)/],
  ["телефон", /\+380(?:50|67|93|63|97)\d{7}(?!\d)/],
  ["email", /[a-z]+\.\d{3}@example\.com/],
  ["адреса", /(?:вул|просп)\. /],
];
const scan = (text) => PII.filter(([, re]) => re.test(text)).map(([n]) => n);
function docker(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = request({ socketPath: "/var/run/docker.sock", method, path, headers: data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}
const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${PROJECT}`] }));
const containers = JSON.parse(await docker("GET", `/containers/json?filters=${filters}`));
const found = [];
for (const c of containers) {
  const logs = await docker("GET", `/containers/${c.Id}/logs?stdout=1&stderr=1&tail=all`);
  const hit = scan(logs);
  if (hit.length) found.push(`docker logs ${c.Names[0]}: ${hit.join(", ")}`);
}
const pg = containers.find((c) => c.Labels["com.docker.compose.service"] === "postgres");
for (const db of ["payments", "provider_gw", "receipts"]) {
  const ex = JSON.parse(await docker("POST", `/containers/${pg.Id}/exec`, { AttachStdout: true, AttachStderr: true, Cmd: ["pg_dump", "-U", "lichylnyk", "--data-only", db] }));
  const dump = await docker("POST", `/exec/${ex.Id}/start`, { Detach: false, Tty: false });
  const hit = scan(dump);
  if (hit.length) found.push(`Postgres ${db}: ${hit.join(", ")}`);
}
const end = Math.floor(Date.now() / 1000);
const search = await (await fetch(`${TEMPO}/api/search?${new URLSearchParams({ q: "{}", start: String(end - 7200), end: String(end), limit: "100" })}`)).json();
let traces = 0;
for (const t of search.traces ?? []) {
  const body = await (await fetch(`${TEMPO}/api/traces/${t.traceID}`, { headers: { accept: "application/json" } })).text();
  traces++;
  const hit = scan(body);
  if (hit.length) found.push(`Tempo ${t.traceID}: ${hit.join(", ")}`);
}
verdict("P6", found.length === 0, `сирих ПДн: docker logs ${containers.length} контейнерів, pg_dump трьох баз, Tempo ${traces} трейсів${traces ? "" : " (ще немає — повтори після make scenario)"} — ${found.length ? found.join("; ") : "не знайдено"}`);
line(`перевірено ${utc(Date.now())}`);
