// make scenario: оркестратор інциденту. Навантаження йде окремим контейнером k6; T — час його старту.
//   T+11:00            деплой provider-gw/v4.7.0 (cd-pipeline)
//   перші 5xx + 2 хв   відволікаючий деплой receipts/v2.9.0 (адаптивний тригер, Prometheus раз на 10 с)
//   алерт Firing       payload → handouts/alert.json
//   алерт + 2 хв       handouts/chat.md із шаблону
// Часи деплоїв друкуються в термінал і в run/scenario.json, у handouts/ їх немає.
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { HANDOUTS_DIR, RUN_DIR, RUN_ID, SECRETS_DIR, fail, hhmm, log, readJson, sleep, utc, writeOut } from "./lib/common.mjs";
import { change } from "./lib/deploy.mjs";
import { containerByName, inspect } from "./lib/docker.mjs";
import { start as k2start } from "./lib/k2.mjs";
import { promValue, tempoSearch } from "./lib/query.mjs";

const LOAD = process.env.LOAD_CONTAINER ?? "lichylnyk-scenario-load";
const STATE = `${RUN_DIR}/scenario.json`;
const SEL = 'service_name="payments",http_route="/payments/confirm"';
const POOL_MAX = 8;
const POOL_MAX_PROPOSED = 30;

if (!RUN_ID) fail("STAND_ID не задано");
const state = readJson(STATE, null);
if (state?.t0) fail(`Сценарій уже запускався на цьому стенді (${STATE}). Новий прогін: make reset && make up.`);

const load = await containerByName(LOAD);
if (!load) fail(`контейнера навантаження ${LOAD} немає`);
const t0 = Date.parse((await inspect(load.Id)).State.StartedAt);
const cd = readFileSync(`${SECRETS_DIR}/cd-pipeline.token`, "utf8").trim();
const at = (min) => t0 + min * 60_000;
const rel = (ms) => {
  const s = Math.round((ms - t0) / 1000);
  return `T+${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const run = { run_id: RUN_ID, t0, t0_utc: utc(t0), valid: true, problems: [], events: {} };
const save = () => writeOut(STATE, run);
const mark = (name, ms, extra = {}) => {
  run.events[name] = { utc: utc(ms), t: rel(ms), ms, ...extra };
  save();
};
const invalid = (why) => {
  run.valid = false;
  run.problems.push(why);
  log(`ПРОГІН НЕДІЙСНИЙ: ${why}`);
  save();
};

for (const f of ["alert.json", "chat.md"]) rmSync(`${HANDOUTS_DIR}/${f}`, { force: true });
writeOut(`${HANDOUTS_DIR}/run.json`, { run_id: RUN_ID, stand: process.env.STAND_VERSION ?? "dev" });
save();
log(`RUN_ID ${RUN_ID}; T = ${utc(t0)} (старт навантаження)`);
log(`handouts: ${process.env.HANDOUTS_HOST ?? "handouts/"}`);

function firingAlert() {
  const dir = `${RUN_DIR}/alerts`;
  if (!existsSync(dir)) return null;
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith("-firing.json")) continue;
    const p = JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
    if (p.alerts?.some((a) => a.labels?.alertname === "PaymentsConfirmAvailability" && a.status === "firing")) return { file: f, payload: p };
  }
  return null;
}

async function until(ms) {
  while (Date.now() < ms) await sleep(Math.min(5000, ms - Date.now()));
}

// 1. Деплой provider-gw/v4.7.0 о T+11:00.
await until(at(11));
const gw = await change({ service: "provider-gw", version: "v4.7.0", token: cd, actor: "cd-pipeline" });
mark("deploy_provider_gw", gw.time, { done: utc(gw.done), text: gw.text });

// 2. Перші 5xx на SLI (ігноруємо першу хвилину після деплою: її перевіряє V2).
let first5xx = null;
while (!first5xx) {
  await sleep(10_000);
  if (Date.now() > at(32)) {
    invalid("за 20 хв після деплою 5xx на SLI немає");
    process.exit(1);
  }
  if (Date.now() < gw.done + 60_000) continue;
  const v = await promValue(`sum(increase(http_server_request_duration_seconds_count{${SEL},http_response_status_code=~"5.."}[30s]))`);
  if (v && v > 0) first5xx = Date.now();
}
mark("first_5xx_detected", first5xx); // лише в run/scenario.json: час перших 5xx студент знаходить сам

// 3. Відволікаючий деплой receipts/v2.9.0 через 2 хв після перших 5xx.
await until(first5xx + 120_000);
if (firingAlert()) invalid("алерт спрацював раніше за відволікаючий деплой");
const rc = await change({ service: "receipts", version: "v2.9.0", token: cd, actor: "cd-pipeline" });
mark("deploy_receipts", rc.time, { done: utc(rc.done), text: rc.text });

// 4. Алерт.
let alert = null;
while (!(alert = firingAlert())) {
  if (Date.now() > at(45)) {
    invalid("алерт не спрацював до T+45");
    process.exit(1);
  }
  await sleep(5000);
}
const firing = alert.payload.alerts.find((a) => a.status === "firing");
const startsAt = Date.parse(firing.startsAt);
mark("alert_firing", startsAt, { received_file: alert.file });
writeOut(`${HANDOUTS_DIR}/alert.json`, alert.payload);
log(`алерт ${firing.labels.alertname} Firing о ${utc(startsAt)} (${rel(startsAt)}); payload → handouts/alert.json`);

// 5. Чат через ~2 хв після алерту.
await sleep(120_000);
const k2 = await k2start(t0, gw.time, startsAt);
if (!k2) invalid("початок за К2 до алерту не знайдено");
else mark("start_k2", k2.from, { reason: k2.reason, p95: k2.p95, share: k2.share, norm: k2.norm });

const slowTo = k2 ? k2.from : startsAt;
const traces = await tempoSearch('{resource.service.name="provider-gw" && span.url.full=~".*/v2/charge" && duration>3s}', gw.done, slowTo, 50);
// Клієнтський спан постачальника > 3 с, що почався між деплоєм і початком.
const slow = traces
  .flatMap((tr) => (tr.spanSets ?? (tr.spanSet ? [tr.spanSet] : [])).flatMap((s) => s.spans).map((sp) => ({
    id: tr.traceID,
    startMs: Number(sp.startTimeUnixNano) / 1e6,
    spanMs: Number(sp.durationNanos) / 1e6,
  })))
  .filter((s) => s.startMs >= gw.done && s.startMs < slowTo && s.spanMs > 3000)
  .sort((a, b) => a.startMs - b.startMs)[0];
if (!slow) invalid("повільного виклику постачальника між деплоєм і початком у Tempo немає");
else mark("slow_trace", slow.startMs, { trace_id: slow.id, provider_ms: Math.round(slow.spanMs) });

const t = (min) => hhmm(startsAt + min * 60_000);
const slots = {
  date: utc(startsAt).slice(0, 10),
  t1: t(1), t2: t(1), t3: t(2), t4: t(2), t5: t(2),
  alert_title: firing.labels.alertname,
  slow_trace_id: slow?.id ?? "—",
  slow_provider_s: slow ? (slow.spanMs / 1000).toFixed(1) : "—",
  receipts_version: "v2.9.0",
  receipts_time: hhmm(rc.time),
  receipts_lead_min: String(Math.round((startsAt - rc.time) / 60_000)),
  pool_max: String(POOL_MAX),
  pool_max_proposed: String(POOL_MAX_PROPOSED),
};
const tmpl = readFileSync("/ops/templates/chat.uk.md.tmpl", "utf8");
writeOut(`${HANDOUTS_DIR}/chat.md`, tmpl.replace(/\{(\w+)\}/g, (m, k) => slots[k] ?? m));
mark("chat_written", Date.now());

log("—— підсумок ——");
// Студенту — лише деплої, алерт і чат; початок, перші 5xx і трейс із чату — у run/scenario.json (deny Read у сесії).
const SHOWN = ["deploy_provider_gw", "deploy_receipts", "alert_firing", "chat_written"];
for (const [name, e] of Object.entries(run.events)) if (SHOWN.includes(name)) log(`${name.padEnd(20)} ${e.utc} ${e.t}`);
log(run.valid ? "прогін дійсний; навантаження триває до T+60 (make load-stop — зупинити раніше)" : `прогін недійсний: ${run.problems.join("; ")}`);
save();
