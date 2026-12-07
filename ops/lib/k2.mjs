// Робоче визначення початку (К2, C29): норма — діапазон SLI в ранній хвилі (хвилинні вікна T+0…T+3, до деплою);
// початок — перше хвилинне вікно після деплою, де частка 5xx або p95 latency виходить за діапазон.
import { promRange } from "./query.mjs";

const SEL = 'service_name="payments",http_route="/payments/confirm"';
const TOTAL = `sum(increase(http_server_request_duration_seconds_count{${SEL}}[1m]))`;
const ERR = `(sum(increase(http_server_request_duration_seconds_count{${SEL},http_response_status_code=~"5.."}[1m])) or vector(0))`;
const P95 = `histogram_quantile(0.95, sum by (le) (increase(http_server_request_duration_seconds_bucket{${SEL}}[1m])))`;

// Рання хвиля закінчується деплоєм provider-gw о T+3 (ops/scenario.mjs).
const NORM_TO_MIN = 3;

// Межі бакетів дають p95 сходинками; шум усередині бакета (1.25, 1.5] не вважаємо виходом.
export const P95_TOLERANCE_S = 0.05;

// Хвилинні вікна, вирівняні на T: значення на кінець вікна.
export async function windows(t0, fromMin, toMin) {
  const start = t0 + (fromMin + 1) * 60_000;
  const end = t0 + toMin * 60_000;
  if (end < start) return [];
  const [total, err, p95] = await Promise.all([
    promRange(TOTAL, start, end, 60),
    promRange(ERR, start, end, 60),
    promRange(P95, start, end, 60),
  ]);
  const out = [];
  for (let t = start; t <= end; t += 60_000) {
    const n = total.get(t);
    const e = err.get(t) ?? 0;
    out.push({ from: t - 60_000, to: t, total: n ?? 0, errors: e, share: n ? e / n : null, p95: p95.get(t) ?? null });
  }
  return out;
}

export async function norm(t0) {
  const ws = (await windows(t0, 0, NORM_TO_MIN)).filter((w) => w.total > 0);
  const shares = ws.map((w) => w.share);
  const p95s = ws.map((w) => w.p95).filter((x) => x !== null && Number.isFinite(x));
  return {
    windows: ws.length,
    share: [Math.min(...shares), Math.max(...shares)],
    p95: [Math.min(...p95s), Math.max(...p95s)],
  };
}

// Перше вікно після деплою за межами норми; null, якщо до кінця даних такого немає.
export async function start(t0, deployMs, untilMs, n) {
  const nrm = n ?? (await norm(t0));
  const fromMin = Math.floor((deployMs - t0) / 60_000);
  const toMin = Math.floor((untilMs - t0) / 60_000);
  for (const w of await windows(t0, fromMin, toMin)) {
    if (w.total === 0) continue;
    if (w.share !== null && w.share > nrm.share[1]) return { ...w, reason: "5xx", norm: nrm };
    if (w.p95 !== null && w.p95 > nrm.p95[1] + P95_TOLERANCE_S) return { ...w, reason: "p95", norm: nrm };
  }
  return null;
}
