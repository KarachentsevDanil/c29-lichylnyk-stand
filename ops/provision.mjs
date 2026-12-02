// make up: сервісні акаунти для деплоїв і початкові анотації трьох сервісів.
//   cd-pipeline (Editor)     — деплої сценарію; токен (доба) лише в томі ops-secrets, make scenario видає новий.
//   oncall-deployer (Editor) — деплой і відкат людиною; токен у run/oncall.env.
import { writeFileSync } from "node:fs";
import { RUN_DIR, RUN_ID, SECRETS_DIR, appendOut, fail, log, tagInfo, writeOut } from "./lib/common.mjs";
import { currentVersion } from "./lib/deploy.mjs";
import { adminAuth, annotate, annotations, bearer, serviceAccountToken } from "./lib/grafana.mjs";

if (!RUN_ID) fail("STAND_ID не задано: запускай через make up");
const admin = adminAuth();

const cd = await serviceAccountToken(admin, "cd-pipeline", "Editor", 86400);
writeFileSync(`${SECRETS_DIR}/cd-pipeline.token`, cd, { mode: 0o400 });
const oncall = await serviceAccountToken(admin, "oncall-deployer", "Editor", 12 * 3600);
writeOut(`${RUN_DIR}/oncall.env`, `# Токен чергового для make deploy і make config (роль Editor, діє 12 год).\nexport LICHYLNYK_DEPLOY_TOKEN=${oncall}\n`, 0o600);
log("сервісні акаунти cd-pipeline і oncall-deployer: токени видано");

const existing = await annotations(admin, { tags: `run:${RUN_ID}`, matchAny: "false" });
if (existing.some((a) => a.tags.includes("deploy"))) {
  log("початкові анотації деплою вже є");
} else {
  for (const service of ["payments", "provider-gw", "receipts"]) {
    const version = await currentVersion(service);
    const tag = `${service}/${version}`;
    const info = tagInfo(tag);
    if (!info) fail(`тегу ${tag} у run/tags.json немає`);
    const time = Date.now();
    const text = `deploy ${service} ${tag} ${info.sha} "${info.subject}" run=${RUN_ID}`;
    const id = await annotate(bearer(cd), { time, tags: ["deploy", service, `run:${RUN_ID}`], text });
    appendOut(`${RUN_DIR}/changes.jsonl`, JSON.stringify({ time, done: time, kind: "deploy", service, version, from: null, tags: ["deploy", service, `run:${RUN_ID}`], text, actor: "cd-pipeline", annotation: id, initial: true }));
  }
  log("початкові анотації деплою: payments, provider-gw, receipts");
}
