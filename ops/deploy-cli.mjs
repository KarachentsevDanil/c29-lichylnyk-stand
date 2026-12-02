// make deploy SERVICE=<svc> VERSION=<vX.Y.Z> і make config SERVICE=provider-gw POOL_MAX=<n>.
// Потрібен токен чергового в LICHYLNYK_DEPLOY_TOKEN (source run/oncall.env).
import { fail } from "./lib/common.mjs";
import { change } from "./lib/deploy.mjs";

const token = process.env.LICHYLNYK_DEPLOY_TOKEN ?? "";
const service = process.env.SERVICE ?? "";
const version = process.env.VERSION || undefined;
const poolMax = process.env.POOL_MAX || undefined;

if (!token) fail("Немає LICHYLNYK_DEPLOY_TOKEN: деплой робить черговий зі своїм токеном (source run/oncall.env).");
if (!service) fail("Вкажи SERVICE=<payments|provider-gw|receipts>.");
if (!version && !poolMax) fail("Вкажи VERSION=<vX.Y.Z> (деплой) або POOL_MAX=<n> (конфіг provider-gw).");

try {
  await change({ service, version, poolMax, token });
} catch (e) {
  fail(e.message);
}
