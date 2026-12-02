// Grafana API: admin (провіжинінг), токени сервісних акаунтів, анотації.
import { readFileSync } from "node:fs";
import { SECRETS_DIR } from "./common.mjs";

export const GRAFANA = process.env.GRAFANA_URL ?? "http://lgtm:3000";

export function adminAuth() {
  const pw = readFileSync(`${SECRETS_DIR}/grafana-admin-password`, "utf8").trim();
  return "Basic " + Buffer.from(`admin:${pw}`).toString("base64");
}

export const bearer = (token) => `Bearer ${token}`;

export async function api(auth, method, path, body) {
  const res = await fetch(GRAFANA + path, {
    method,
    headers: { authorization: auth, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

// Сервісний акаунт із роллю; якщо вже є — той самий. Токен щоразу новий.
export async function serviceAccountToken(auth, name, role, secondsToLive) {
  const found = await api(auth, "GET", `/api/serviceaccounts/search?query=${encodeURIComponent(name)}`);
  let sa = found.json?.serviceAccounts?.find((s) => s.name === name);
  if (!sa) {
    const created = await api(auth, "POST", "/api/serviceaccounts", { name, role });
    if (created.status >= 300) throw new Error(`SA ${name}: ${created.status} ${JSON.stringify(created.json)}`);
    sa = created.json;
  }
  const tok = await api(auth, "POST", `/api/serviceaccounts/${sa.id}/tokens`, { name: `${name}-${Date.now()}`, secondsToLive });
  if (tok.status >= 300) throw new Error(`токен ${name}: ${tok.status} ${JSON.stringify(tok.json)}`);
  return tok.json.key;
}

// Чи може токен писати анотації (роль Editor або Admin).
export async function canWriteAnnotations(token) {
  const r = await api(bearer(token), "GET", "/api/access-control/user/permissions");
  if (r.status === 401) return { ok: false, why: "Grafana не приймає токен (401): прострочений або відкликаний" };
  if (r.status >= 300) return { ok: false, why: `перевірка токена: ${r.status}` };
  const user = await api(bearer(token), "GET", "/api/user");
  const who = user.json?.login ?? "?";
  if (!r.json["annotations:create"]) return { ok: false, why: `у ${who} немає права annotations:create (потрібна роль Editor)`, who };
  return { ok: true, who };
}

export async function annotate(auth, { time, tags, text }) {
  const r = await api(auth, "POST", "/api/annotations", { time, tags, text });
  if (r.status >= 300) throw new Error(`анотація: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.id;
}

export async function annotations(auth, params) {
  const q = new URLSearchParams({ limit: "500", ...params });
  const r = await api(auth, "GET", `/api/annotations?${q}`);
  if (r.status >= 300) throw new Error(`анотації: ${r.status}`);
  return r.json;
}
