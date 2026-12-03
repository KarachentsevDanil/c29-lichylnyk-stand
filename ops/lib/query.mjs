// Запити до бекендів напряму у внутрішній мережі (ops — це «платформа», не агент).
export const PROM = process.env.PROMETHEUS_URL ?? "http://lgtm:9090";
export const LOKI = process.env.LOKI_URL ?? "http://lgtm:3100";
export const TEMPO = process.env.TEMPO_URL ?? "http://lgtm:3200";

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url.split("?")[0]}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

// Миттєве значення скаляра (сума по всіх серіях) або null, якщо серій немає.
export async function promValue(expr, timeMs) {
  const q = new URLSearchParams({ query: expr });
  if (timeMs) q.set("time", String(timeMs / 1000));
  const d = await get(`${PROM}/api/v1/query?${q}`);
  const r = d.data.result;
  if (!r.length) return null;
  return r.reduce((s, x) => s + Number(x.value[1]), 0);
}

export async function promRange(expr, startMs, endMs, stepS) {
  const q = new URLSearchParams({ query: expr, start: String(startMs / 1000), end: String(endMs / 1000), step: String(stepS) });
  const d = await get(`${PROM}/api/v1/query_range?${q}`);
  const out = new Map();
  for (const s of d.data.result) for (const [t, v] of s.values) out.set(Math.round(t * 1000), Number(v));
  return out;
}

export async function promSeriesCount(expr) {
  const d = await get(`${PROM}/api/v1/query?${new URLSearchParams({ query: expr })}`);
  return d.data.result.length;
}

// Метричний LogQL на момент timeMs: сума значень.
export async function lokiValue(expr, timeMs) {
  const q = new URLSearchParams({ query: expr, time: String(timeMs * 1e6) });
  const d = await get(`${LOKI}/loki/api/v1/query?${q}`);
  const r = d.data.result;
  if (!r.length) return 0;
  return r.reduce((s, x) => s + Number(x.value[1]), 0);
}

// ID трейсу — 32 hex-символи; пошук Tempo віддає його без ведучих нулів.
export const fullTraceId = (id) => String(id).padStart(32, "0");

// Пошук трейсів TraceQL у вікні; повертає traces з spanSets і повним traceID.
export async function tempoSearch(traceql, startMs, endMs, limit = 20) {
  const q = new URLSearchParams({ q: traceql, start: String(Math.floor(startMs / 1000)), end: String(Math.ceil(endMs / 1000)), limit: String(limit), spss: "10" });
  const d = await get(`${TEMPO}/api/search?${q}`);
  return (d.traces ?? []).map((t) => ({ ...t, traceID: fullTraceId(t.traceID) }));
}
