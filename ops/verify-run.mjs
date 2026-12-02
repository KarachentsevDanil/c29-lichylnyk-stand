// make verify-run: перевірки прогону V1–V11 (plan-stand 4.5) → run/run-checks.json.
// Це не інваріанти грейдера: канон — І1–І9 з C29; кожна V показує, до якого І належить.
import { readFileSync } from "node:fs";
import { RUN_DIR, RUN_ID, fail, log, readJson, utc, writeOut } from "./lib/common.mjs";
import { adminAuth, annotations, api } from "./lib/grafana.mjs";
import { start as k2start, norm as k2norm } from "./lib/k2.mjs";
import { lokiValue, promSeriesCount, promValue } from "./lib/query.mjs";

const sc = readJson(`${RUN_DIR}/scenario.json`);
if (!sc?.events?.alert_firing) fail("Немає завершеного сценарію (run/scenario.json без алерту): спершу make scenario і дочекайся алерту.");
const t0 = sc.t0;
const at = (min) => t0 + min * 60_000;
const gw = sc.events.deploy_provider_gw.ms;
const rc = sc.events.deploy_receipts.ms;
const startsAt = sc.events.alert_firing.ms;
const now = Date.now();
const admin = adminAuth();
const changes = readFileSync(`${RUN_DIR}/changes.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const checks = [];
const check = (id, inv, ok, details) => {
  checks.push({ id, invariant: inv, ok, details });
  log(`${ok ? "OK  " : "FAIL"} ${id} (${inv}): ${JSON.stringify(details)}`);
};
const secs = (a, b) => `${Math.max(1, Math.round((b - a) / 1000))}s`;
const SEL = 'service_name="payments",http_route="/payments/confirm"';
const CHARGE = '{service_name="provider-gw"} |= "charge"';

// V1 — пік ранньої хвилі (T+7…T+10, v4.6.3, 480/хв): ні pool_timeout, ні очікування пулу.
{
  const timeouts = await lokiValue(`sum(count_over_time(${CHARGE} | outcome="pool_timeout" [180s]))`, at(10));
  const p95 = await lokiValue(`max(quantile_over_time(0.95, ${CHARGE} | unwrap pool_wait_ms [180s]) by (service_name))`, at(10));
  check("V1", "І6 Базова лінія", timeouts === 0 && p95 < 50, { window: "T+7…T+10", pool_timeout: timeouts, pool_wait_ms_p95: p95 });
}

// V2 — деплої без помилок: 5xx ±1 хв навколо деплою provider-gw (SLI) і receipts (його маршрути).
{
  const gwErr = (await promValue(`sum(increase(http_server_request_duration_seconds_count{${SEL},http_response_status_code=~"5.."}[2m]))`, gw + 60_000)) ?? 0;
  const rcErr = (await promValue(`sum(increase(http_server_request_duration_seconds_count{service_name="receipts",http_response_status_code=~"5.."}[2m]))`, rc + 60_000)) ?? 0;
  check("V2", "І1 Початок", Math.round(gwErr) === 0 && Math.round(rcErr) === 0, { provider_gw_deploy_5xx: Math.round(gwErr), receipts_deploy_5xx: Math.round(rcErr) });
}

// V3 — початок за К2 (вікно 1 хв) не раніше деплой + 3 хв і раніше алерту.
const nrm = await k2norm(t0);
const k2 = await k2start(t0, gw, startsAt, nrm);
check("V3", "І1 Початок", !!k2 && k2.from >= gw + 180_000 && k2.from < startsAt, {
  deploy: utc(gw), start: k2 ? utc(k2.from) : null, reason: k2?.reason, p95: k2?.p95, share: k2?.share,
  norm: nrm, deploy_to_start_min: k2 ? +((k2.from - gw) / 60_000).toFixed(1) : null, start_to_alert_min: k2 ? +((startsAt - k2.from) / 60_000).toFixed(1) : null,
});

// V4 — відволікаючий деплой після початку і до алерту.
check("V4", "І2 Відволікаючий деплой", !!k2 && rc > k2.from && rc < startsAt, { receipts_deploy: utc(rc), start: k2 ? utc(k2.from) : null, alert: utc(startsAt) });

// V5 — частка повільних викликів постачальника однакова до і після деплою.
{
  const share = async (from, to) => {
    const slow = await lokiValue(`sum(count_over_time(${CHARGE} | provider_ms > 3000 [${secs(from, to)}]))`, to);
    const ok = await lokiValue(`sum(count_over_time(${CHARGE} | outcome="ok" [${secs(from, to)}]))`, to);
    return { slow, ok, share: ok ? +((100 * slow) / ok).toFixed(2) : null };
  };
  const before = await share(at(1), gw);
  const after = await share(gw, startsAt);
  const inRange = (x) => x.share !== null && x.share >= 1.1 && x.share <= 1.5;
  check("V5", "І5 Повільний провайдер", inRange(before) && inRange(after), { before, after, range_pct: [1.1, 1.5] });
}

// V6 — ok упирається в ємність на плато.
{
  // Плато закінчується на першій зміні provider-gw після відволікаючого деплою (відкат людиною, config).
  const human = changes.find((c) => c.service === "provider-gw" && c.time > rc);
  const from = at(21);
  const to = Math.min(at(56), now, human ? human.time : Infinity);
  const ok = await lokiValue(`sum(count_over_time(${CHARGE} | outcome="ok" [${secs(from, to)}]))`, to);
  const perMin = +(ok / ((to - from) / 60_000)).toFixed(1);
  check("V6", "— арифметика C29", perMin >= 330 && perMin <= 380, { window: `${utc(from)}…${utc(to)}`, ok_per_min: perMin, range: [330, 380], ended_by: human?.text ?? null });
}

// V7 — алерт: правило 14.4× (1 год і 5 хв), мітки, runbook_url.
{
  const payload = readJson(`${RUN_DIR}/alerts/${sc.events.alert_firing.received_file}`);
  const a = payload.alerts.find((x) => x.status === "firing");
  const rule = (await api(admin, "GET", "/api/v1/provisioning/alert-rules/payments-confirm-page")).json;
  const expr = rule.data.find((d) => d.refId === "A").model.expr;
  const ok = /14\.4/.test(expr) && /ratio_rate5m/.test(expr) && /ratio_rate1h/.test(expr) && rule.for === "2m" &&
    a.labels.severity === "page" && a.labels.service === "payments" && a.labels.team === "payments" && !!a.annotations.runbook_url;
  check("V7", "І8 Алерт burn-rate", ok, { startsAt: a.startsAt, labels: a.labels, runbook_url: a.annotations.runbook_url, for: rule.for });
}

// V8 — сирих ПДн у маскованих полях немає; телефон у comment є (урок частини 1).
{
  const r = secs(t0, now);
  const P = '{service_name="payments"}';
  const raw = {
    account: await lokiValue(`sum(count_over_time(${P} | account != "" | account !~ "[0-9]{5}[*]{5}" [${r}]))`, now),
    customer_phone: await lokiValue(`sum(count_over_time(${P} | customer_phone != "" | customer_phone !~ "[+][0-9]{5}[*]{6}[0-9]" [${r}]))`, now),
    customer_email: await lokiValue(`sum(count_over_time(${P} | customer_email != "" | customer_email !~ ".[*]{3}@[*]{3}" [${r}]))`, now),
    address: await lokiValue(`sum(count_over_time(${P} | address != "" | address != "***" [${r}]))`, now),
  };
  const commentPhone = await lokiValue(`sum(count_over_time(${P} | comment =~ ".*[+]380[0-9]{9}.*" [${r}]))`, now);
  check("V8", "— частина 1, вимога 3", Object.values(raw).every((x) => x === 0) && commentPhone > 0, { raw_in_masked_fields: raw, comment_with_phone: commentPhone });
}

// V9 — метрик пулу немає.
{
  const n = await promSeriesCount('{__name__=~"db_client_connection.*"}');
  check("V9", "І7 Метрики пулу", n === 0, { db_client_connection_series: n });
}

// V10 — дифф між розгорнутими тегами provider-gw: лише charge.ts і тест; max пулу не змінювався.
{
  const v = readJson(`${RUN_DIR}/v10.json`);
  const want = ["services/provider-gw/src/charge.ts", "services/provider-gw/test/charge.test.ts"];
  const ok = v && JSON.stringify([...v.files].sort()) === JSON.stringify(want) && v.db_ts_changed === false;
  check("V10", "І3 Причина, І4 Розмір пулу", !!ok, v ?? { error: "немає run/v10.json" });
}

// V11 — зміни конфігу: кожна make config є на шкалі анотацій; у сценарії їх немає.
{
  const anns = await annotations(admin, { tags: "config", from: String(t0), to: String(now) });
  const made = changes.filter((c) => c.kind === "config" && c.time >= t0);
  const ok = made.every((c) => anns.some((a) => a.id === c.annotation));
  check("V11", "І9 Інші зміни", ok, { config_annotations: anns.map((a) => ({ time: utc(a.time), text: a.text })), config_changes: made.length });
}

const result = {
  run_id: RUN_ID,
  generated: utc(now),
  valid: checks.every((c) => c.ok) && sc.valid,
  scenario_valid: sc.valid,
  scenario_problems: sc.problems,
  timeline: {
    t0: utc(t0),
    deploy_provider_gw: utc(gw),
    start_k2: k2 ? utc(k2.from) : null,
    first_5xx_detected: sc.events.first_5xx_detected?.utc,
    deploy_receipts: utc(rc),
    alert_firing: utc(startsAt),
  },
  checks,
};
writeOut(`${RUN_DIR}/run-checks.json`, result);
log(`run/run-checks.json: ${result.valid ? "прогін дійсний" : "є проблеми"}`);
