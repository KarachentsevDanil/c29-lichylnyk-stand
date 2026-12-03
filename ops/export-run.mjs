// make export-run: дані прогону для еталона (plan-stand 8.2) → run/export/<RUN_ID>/.
// Читає бекенди напряму, як «платформа»; агент цього не бачить. Git-частину робить Makefile на хості.
// TRACE_IDS=<id,id,…> — трейси, які відкривав агент (з транскрипту), експортуються разом з опорними.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { HANDOUTS_DIR, RUN_DIR, RUN_ID, fail, log, readJson, utc, writeOut } from "./lib/common.mjs";
import { LOKI, TEMPO, fullTraceId, promRange, tempoSearch } from "./lib/query.mjs";

const sc = readJson(`${RUN_DIR}/scenario.json`);
if (!sc?.events?.alert_firing) fail("Немає завершеного сценарію (run/scenario.json без алерту).");
const OUT = `${RUN_DIR}/export/${RUN_ID}`;
const t0 = sc.t0;
const end = Math.min(Date.now(), t0 + 60 * 60_000);
const ev = sc.events;
const gwDone = Date.parse(ev.deploy_provider_gw.done);
const start = ev.start_k2?.ms ?? ev.first_5xx_detected.ms;
const tplus = (ms) => {
  const s = Math.round((ms - t0) / 1000);
  return `T${s < 0 ? "-" : "+"}${Math.floor(Math.abs(s) / 60)}:${String(Math.abs(s) % 60).padStart(2, "0")}`;
};

// 1. Файли прогону і роздатки (усі текстові).
const copyOut = (src, dst) => existsSync(src) && writeOut(dst, readFileSync(src, "utf8"));
for (const f of ["run-checks.json", "scenario.json", "changes.jsonl", "access-check.txt", "ci-report.md", "tags.json", "v10.json"]) {
  copyOut(`${RUN_DIR}/${f}`, `${OUT}/run/${f}`);
}
for (const f of existsSync(`${RUN_DIR}/alerts`) ? readdirSync(`${RUN_DIR}/alerts`) : []) copyOut(`${RUN_DIR}/alerts/${f}`, `${OUT}/run/alerts/${f}`);
for (const f of ["alert.json", "chat.md", "run.json"]) copyOut(`${HANDOUTS_DIR}/${f}`, `${OUT}/handouts/${f}`);

// 2. SLI по 30 с: усього, 5xx, частка; p95 за хвилину, що закінчується в цей момент.
const SEL = 'service_name="payments",http_route="/payments/confirm"';
const s0 = t0 + 30_000;
const [total, err, p95] = await Promise.all([
  promRange(`sum(increase(http_server_request_duration_seconds_count{${SEL}}[30s]))`, s0, end, 30),
  promRange(`sum(increase(http_server_request_duration_seconds_count{${SEL},http_response_status_code=~"5.."}[30s])) or vector(0)`, s0, end, 30),
  promRange(`histogram_quantile(0.95, sum by (le) (increase(http_server_request_duration_seconds_bucket{${SEL}}[1m])))`, s0, end, 30),
]);
const sli = ["window_end_utc,t_plus,total_30s,err_5xx_30s,share_5xx_30s,p95_1m_s"];
for (let t = s0; t <= end; t += 30_000) {
  const n = total.get(t) ?? 0;
  const e = err.get(t) ?? 0;
  const p = p95.get(t);
  sli.push([utc(t), tplus(t), n.toFixed(1), e.toFixed(1), n ? (e / n).toFixed(4) : "", p != null && Number.isFinite(p) ? p.toFixed(3) : ""].join(","));
}
writeOut(`${OUT}/sli.csv`, sli.join("\n") + "\n");
log(`sli.csv: ${sli.length - 1} вікон по 30 с`);

// 3. Агрегати логів provider-gw за вікнами 1 і 2 хв.
async function lokiRange(expr, stepS) {
  const q = new URLSearchParams({ query: expr, start: String((t0 + stepS * 1000) * 1e6), end: String(end * 1e6), step: `${stepS}s` });
  const res = await fetch(`${LOKI}/loki/api/v1/query_range?${q}`);
  if (!res.ok) throw new Error(`loki ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const out = new Map();
  for (const s of (await res.json()).data.result) for (const [t, v] of s.values) out.set(Math.round(t * 1000), (out.get(Math.round(t * 1000)) ?? 0) + Number(v));
  return out;
}
const CHARGE = '{service_name="provider-gw"} |= "charge"';
const logs = ["window_min,window_end_utc,t_plus,ok,pool_timeout,provider_error,provider_slow_gt3s,provider_ms_p50,provider_ms_p95,pool_wait_ms_p95"];
for (const w of [1, 2]) {
  const r = `[${w}m]`;
  const cols = await Promise.all([
    lokiRange(`sum(count_over_time(${CHARGE} | outcome="ok" ${r}))`, w * 60),
    lokiRange(`sum(count_over_time(${CHARGE} | outcome="pool_timeout" ${r}))`, w * 60),
    lokiRange(`sum(count_over_time(${CHARGE} | outcome="provider_error" ${r}))`, w * 60),
    lokiRange(`sum(count_over_time(${CHARGE} | provider_ms > 3000 ${r}))`, w * 60),
    lokiRange(`quantile_over_time(0.5, ${CHARGE} | provider_ms != "" | unwrap provider_ms ${r}) by (service_name)`, w * 60),
    lokiRange(`quantile_over_time(0.95, ${CHARGE} | provider_ms != "" | unwrap provider_ms ${r}) by (service_name)`, w * 60),
    lokiRange(`quantile_over_time(0.95, ${CHARGE} | pool_wait_ms != "" | unwrap pool_wait_ms ${r}) by (service_name)`, w * 60),
  ]);
  // Loki вирівнює точки query_range за кроком (кратні кроку від епохи), тому сітка вікон — та сама.
  const stepMs = w * 60_000;
  for (let t = Math.ceil((t0 + stepMs) / stepMs) * stepMs; t <= end; t += stepMs) {
    logs.push([w, utc(t), tplus(t), ...cols.map((c, i) => (c.has(t) ? (i < 4 ? String(Math.round(c.get(t))) : Math.max(0, c.get(t)).toFixed(1)) : ""))].join(","));
  }
}
writeOut(`${OUT}/logs-agg.csv`, logs.join("\n") + "\n");
log(`logs-agg.csv: ${logs.length - 1} рядків`);

// 4. Трейси: опорні та ті, що відкривав агент. JSON із Tempo і текстове дерево спанів.
const first = async (q, from, to) => (await tempoSearch(q, from, to, 5))[0]?.traceID;
const picks = [
  ["before-deploy", await first('{resource.service.name="provider-gw" && span.url.full=~".*/v2/charge" && duration < 2s}', t0 + 5 * 60_000, ev.deploy_provider_gw.ms)],
  ["slow-provider", ev.slow_trace?.trace_id && fullTraceId(ev.slow_trace.trace_id)],
  ["slow-success-after-start", await first('{resource.service.name="provider-gw" && name="pg-pool.connect" && duration > 2s && status != error}', start, end)],
  ["failed-after-start", await first('{resource.service.name="provider-gw" && name="pg-pool.connect" && status = error}', start, end)],
  ...String(process.env.TRACE_IDS ?? "").split(",").filter(Boolean).map((id) => ["agent", fullTraceId(id.trim())]),
];
const attr = (list, key) => {
  const a = (list ?? []).find((x) => x.key === key)?.value;
  return a ? (a.stringValue ?? a.intValue ?? a.doubleValue ?? a.boolValue) : undefined;
};
function tree(trace) {
  const spans = [];
  for (const b of trace.batches ?? trace.resourceSpans ?? []) {
    const svc = attr(b.resource?.attributes, "service.name");
    const ver = attr(b.resource?.attributes, "service.version");
    for (const ss of b.scopeSpans ?? b.instrumentationLibrarySpans ?? []) {
      for (const s of ss.spans ?? []) spans.push({ ...s, svc, ver });
    }
  }
  const t = Math.min(...spans.map((s) => Number(BigInt(s.startTimeUnixNano) / 1000000n)));
  const kids = new Map();
  for (const s of spans) kids.set(s.parentSpanId ?? "", [...(kids.get(s.parentSpanId ?? "") ?? []), s]);
  const ids = new Set(spans.map((s) => s.spanId));
  const lines = [];
  const walk = (s, d) => {
    const st = Number(BigInt(s.startTimeUnixNano) / 1000000n);
    const dur = Number((BigInt(s.endTimeUnixNano) - BigInt(s.startTimeUnixNano)) / 1000n) / 1000;
    const status = s.status?.code === 2 || s.status?.code === "STATUS_CODE_ERROR" ? " ERROR" : "";
    lines.push(`${"  ".repeat(d)}${s.name} [${s.svc}${s.ver ? " " + s.ver : ""}] +${st - t} мс, ${dur.toFixed(1)} мс${status}`);
    for (const k of (kids.get(s.spanId) ?? []).sort((a, b) => (BigInt(a.startTimeUnixNano) < BigInt(b.startTimeUnixNano) ? -1 : 1))) walk(k, d + 1);
  };
  for (const r of spans.filter((s) => !s.parentSpanId || !ids.has(s.parentSpanId))) walk(r, 0);
  return { startUtc: utc(t), text: lines.join("\n") };
}
const traceIndex = [];
for (const [kind, id] of picks) {
  if (!id) {
    traceIndex.push({ kind, trace_id: null, note: "не знайдено" });
    continue;
  }
  const res = await fetch(`${TEMPO}/api/traces/${id}`, { headers: { accept: "application/json" } });
  if (!res.ok) {
    traceIndex.push({ kind, trace_id: id, note: `tempo ${res.status}` });
    continue;
  }
  const json = await res.json();
  const tr = tree(json);
  writeOut(`${OUT}/traces/${kind}-${id}.json`, json);
  writeOut(`${OUT}/traces/${kind}-${id}.txt`, `trace ${id} (${kind}), старт ${tr.startUtc} (${tplus(Date.parse(tr.startUtc))})\n${tr.text}\n`);
  traceIndex.push({ kind, trace_id: id, start_utc: tr.startUtc });
}
writeOut(`${OUT}/traces/index.json`, traceIndex);
log(`traces: ${traceIndex.filter((x) => x.trace_id && !x.note).length} з ${traceIndex.length}`);

// 5. Метадані експорту.
writeOut(`${OUT}/meta.json`, {
  run_id: RUN_ID,
  stand_version: process.env.STAND_VERSION ?? "",
  exported_utc: utc(Date.now()),
  window: { from: utc(t0), to: utc(end) },
  timeline: Object.fromEntries(Object.entries(ev).map(([k, v]) => [k, { utc: v.utc, t: v.t }])),
  run_valid: readJson(`${RUN_DIR}/run-checks.json`)?.valid ?? null,
});
log(`експорт → run/export/${RUN_ID}/`);
