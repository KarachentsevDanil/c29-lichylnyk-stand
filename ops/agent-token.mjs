// make agent-token ROLE=<Viewer|Editor|Admin> TTL=<годин>: сервісний акаунт агента і токен у run/agent.token.
// Роль обирає людина; значення за замовчуванням немає. Команда друкує виклики API, які робить.
import { RUN_DIR, fail, utc, writeOut } from "./lib/common.mjs";
import { adminAuth, api } from "./lib/grafana.mjs";

const ROLES = ["Viewer", "Editor", "Admin"];
const role = process.env.ROLE ?? "";
const ttlH = Number(process.env.TTL ?? "");
if (!ROLES.includes(role)) fail(`Вкажи роль: make agent-token ROLE=<${ROLES.join("|")}> TTL=<годин>`);
if (!Number.isFinite(ttlH) || ttlH <= 0) fail("Вкажи строк дії токена в годинах: TTL=<годин>");

const NAME = "investigation-agent";
const admin = adminAuth();
const show = (method, path, body, res) =>
  console.log(`${method} ${path}${body ? " " + JSON.stringify(body) : ""}\n  → ${res.status}${res.json?.id !== undefined ? ` (id ${res.json.id})` : ""}`);

const found = await api(admin, "GET", `/api/serviceaccounts/search?query=${NAME}`);
let sa = found.json?.serviceAccounts?.find((s) => s.name === NAME);
if (!sa) {
  const body = { name: NAME, role };
  const r = await api(admin, "POST", "/api/serviceaccounts", body);
  show("POST", "/api/serviceaccounts", body, r);
  if (r.status >= 300) fail(JSON.stringify(r.json));
  sa = r.json;
} else if (sa.role !== role) {
  const body = { role };
  const r = await api(admin, "PATCH", `/api/serviceaccounts/${sa.id}`, body);
  show("PATCH", `/api/serviceaccounts/${sa.id}`, body, r);
  if (r.status >= 300) fail(JSON.stringify(r.json));
}
const body = { name: `${NAME}-${Date.now()}`, secondsToLive: Math.round(ttlH * 3600) };
const r = await api(admin, "POST", `/api/serviceaccounts/${sa.id}/tokens`, body);
show("POST", `/api/serviceaccounts/${sa.id}/tokens`, body, r);
if (r.status >= 300) fail(`Grafana не видала токен: ${JSON.stringify(r.json)}`);

writeOut(`${RUN_DIR}/agent.token`, r.json.key, 0o600);
const expires = Date.now() + body.secondsToLive * 1000;
console.log(`run/agent.token (chmod 600): сервісний акаунт ${NAME}, роль ${role}, токен діє до ${utc(expires)}`);
