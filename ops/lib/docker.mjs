// Мінімальний клієнт Docker Engine API через сокет: стільки, скільки потрібно для деплою без простою.
import { request } from "node:http";
import { PROJECT, sleep } from "./common.mjs";

const SOCKET = "/var/run/docker.sock";

function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      { socketPath: SOCKET, method, path, headers: data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {} },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          const json = raw ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : null;
          if (res.statusCode >= 400) reject(new Error(`docker ${method} ${path}: ${res.statusCode} ${raw.slice(0, 300)}`));
          else resolve(json);
        });
      },
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

export async function imageExists(name) {
  try {
    await call("GET", `/images/${encodeURIComponent(name)}/json`);
    return true;
  } catch {
    return false;
  }
}

export const inspectImage = (name) => call("GET", `/images/${encodeURIComponent(name)}/json`);
export const inspect = (id) => call("GET", `/containers/${id}/json`);

export async function serviceContainers(service, all = false) {
  const filters = JSON.stringify({ label: [`com.docker.compose.project=${PROJECT}`, `com.docker.compose.service=${service}`] });
  return call("GET", `/containers/json?all=${all ? 1 : 0}&filters=${encodeURIComponent(filters)}`);
}

export async function containerByName(name) {
  const filters = JSON.stringify({ name: [`^/${name}$`] });
  const list = await call("GET", `/containers/json?all=1&filters=${encodeURIComponent(filters)}`);
  return list[0];
}

export async function waitHealthy(id, timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const c = await inspect(id);
    const h = c.State.Health?.Status;
    if (h === "healthy") return;
    if (h === "unhealthy" || c.State.Status === "exited") throw new Error(`контейнер ${c.Name} не став healthy (${h ?? c.State.Status})`);
    await sleep(1000);
  }
  throw new Error(`контейнер ${id} не став healthy за ${timeoutMs / 1000} с`);
}

// Новий контейнер сервісу поруч зі старим: та сама мережа й alias, інший образ або env.
// Старий зупиняється лише після healthcheck нового; SIGTERM дає йому дослужити запити в польоті.
export async function swap(service, { image, setEnv = {} }) {
  const running = await serviceContainers(service);
  if (running.length !== 1) throw new Error(`очікував один контейнер ${service}, маю ${running.length}`);
  const old = await inspect(running[0].Id);
  const oldImage = await inspectImage(old.Image);
  const imageEnv = new Set(oldImage.Config.Env ?? []);
  // Env контейнера = env образу + env compose. Env старого образу (SERVICE_VERSION тощо) не переносимо.
  const env = (old.Config.Env ?? []).filter((e) => !imageEnv.has(e));
  for (const [k, v] of Object.entries(setEnv)) {
    const i = env.findIndex((e) => e.startsWith(`${k}=`));
    if (i >= 0) env.splice(i, 1);
    env.push(`${k}=${v}`);
  }
  const oldNumber = old.Config.Labels["com.docker.compose.container-number"] ?? "1";
  const number = oldNumber === "1" ? "2" : "1";
  const name = `${PROJECT}-${service}-${number}`;
  const stale = await containerByName(name);
  if (stale) await call("DELETE", `/containers/${stale.Id}?force=1`);

  const networks = Object.keys(old.NetworkSettings.Networks);
  const endpoints = Object.fromEntries(networks.map((n) => [n, { Aliases: [service, name] }]));
  const created = await call("POST", `/containers/create?name=${encodeURIComponent(name)}`, {
    Image: image,
    Env: env,
    Labels: { ...old.Config.Labels, "com.docker.compose.container-number": number, "com.docker.compose.oneoff": "False" },
    StopTimeout: old.Config.StopTimeout ?? 15,
    HostConfig: {
      NetworkMode: old.HostConfig.NetworkMode,
      RestartPolicy: old.HostConfig.RestartPolicy,
      LogConfig: old.HostConfig.LogConfig,
    },
    NetworkingConfig: { EndpointsConfig: endpoints },
  });
  await call("POST", `/containers/${created.Id}/start`);
  try {
    await waitHealthy(created.Id);
  } catch (e) {
    await call("DELETE", `/containers/${created.Id}?force=1`).catch(() => {});
    throw e;
  }
  await call("POST", `/containers/${old.Id}/stop?t=${old.Config.StopTimeout ?? 15}`);
  await call("DELETE", `/containers/${old.Id}`);
  return { name, previousImage: old.Config.Image };
}
