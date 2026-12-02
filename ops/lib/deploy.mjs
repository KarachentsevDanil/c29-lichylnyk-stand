// Деплой і зміна конфігу: перевірка токена → анотація цим токеном → заміна контейнера без простою.
import { RUN_DIR, RUN_ID, appendOut, log, tagInfo } from "./common.mjs";
import { imageExists, serviceContainers, inspect, swap } from "./docker.mjs";
import { annotate, bearer, canWriteAnnotations } from "./grafana.mjs";

const SERVICES = ["payments", "provider-gw", "receipts"];

function semver(v) {
  return v.replace(/^v/, "").split(".").map(Number);
}

function older(a, b) {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

export async function currentVersion(service) {
  const [c] = await serviceContainers(service);
  if (!c) return null;
  return (await inspect(c.Id)).Config.Image.split(":").pop();
}

// kind: "deploy" (версія сервісу) або "config" (PG_POOL_MAX).
export async function change({ service, version, poolMax, token, actor }) {
  if (!SERVICES.includes(service)) throw new Error(`невідомий сервіс ${service}: ${SERVICES.join(", ")}`);
  const auth = await canWriteAnnotations(token);
  if (!auth.ok) throw new Error(`деплой відхилено: ${auth.why}`);

  const current = await currentVersion(service);
  let kind, tags, text, image, setEnv;
  if (poolMax !== undefined) {
    if (service !== "provider-gw") throw new Error("PG_POOL_MAX є лише в provider-gw");
    if (!/^\d+$/.test(String(poolMax)) || Number(poolMax) < 1) throw new Error(`POOL_MAX має бути цілим ≥ 1, а не ${poolMax}`);
    kind = "config";
    image = `lichylnyk/${service}:${current}`;
    setEnv = { PG_POOL_MAX: String(poolMax) };
    tags = ["config", service, `run:${RUN_ID}`];
    text = `config ${service} PG_POOL_MAX=${poolMax} run=${RUN_ID}`;
  } else {
    const tag = `${service}/${version}`;
    const info = tagInfo(tag);
    if (!info) throw new Error(`тегу ${tag} у продукті немає`);
    image = `lichylnyk/${service}:${version}`;
    if (!(await imageExists(image))) throw new Error(`образу ${image} немає: make build`);
    if (current === version) throw new Error(`${service} уже на ${version}`);
    kind = current && older(version, current) ? "rollback" : "deploy";
    setEnv = {};
    tags = kind === "rollback" ? ["deploy", "rollback", service, `run:${RUN_ID}`] : ["deploy", service, `run:${RUN_ID}`];
    text = `${kind === "rollback" ? "rollback" : "deploy"} ${service} ${tag} ${info.sha} "${info.subject}" run=${RUN_ID}`;
  }

  const time = Date.now();
  const id = await annotate(bearer(token), { time, tags, text });
  log(`${text} (анотація ${id}, ${auth.who})`);
  const res = await swap(service, { image, setEnv });
  const done = Date.now();
  const entry = { time, done, kind, service, version: version ?? current, from: current, tags, text, actor: actor ?? auth.who, annotation: id, container: res.name };
  appendOut(`${RUN_DIR}/changes.jsonl`, JSON.stringify(entry));
  log(`${service}: ${res.name} healthy, старий контейнер зупинено (${((done - time) / 1000).toFixed(1)} с)`);
  return entry;
}
