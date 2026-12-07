// Сценарій інциденту: один процес k6 на 35 хв, фази й навантаження фіксовані.
// Деплої робить ops за часом старту цього контейнера (T), не k6.
//   T+0:00–1:00   прогрів і розгін   120 → 480 за хвилину
//   T+1:00–2:30   рання хвиля        480 (v4.6.3, черги немає)
//   T+2:30–3:00   спад               480 → 240
//   T+3:00–3:30   деплой provider-gw 240
//   T+3:30–4:30   вечірня хвиля      240 → 480 (ємність пулу ~360 перетинається біля T+4)
//   T+4:30–33:30  плато              480
//   T+33:30–35    спад               480 → 0
// receipts весь час отримує 30 запитів за хвилину.
import exec from "k6/execution";
import http from "k6/http";
import { confirmBody } from "./data.js";

const RUN_ID = __ENV.RUN_ID || "scenario";

export const options = {
  discardResponseBodies: true,
  // Без кешу DNS: після деплою без простою сервіс має нову IP, старий контейнер зупинено.
  dns: { ttl: "0", select: "random" },
  scenarios: {
    confirm: {
      executor: "ramping-arrival-rate",
      exec: "confirm",
      startRate: 120,
      timeUnit: "1m",
      preAllocatedVUs: 120,
      maxVUs: 300,
      stages: [
        { duration: "30s", target: 240 },
        { duration: "30s", target: 480 },
        { duration: "90s", target: 480 },
        { duration: "30s", target: 240 },
        { duration: "30s", target: 240 },
        { duration: "1m", target: 480 },
        { duration: "29m", target: 480 },
        { duration: "1m", target: 240 },
        { duration: "30s", target: 0 },
      ],
    },
    receipts: {
      executor: "constant-arrival-rate",
      exec: "receipt",
      rate: 30,
      timeUnit: "1m",
      duration: "35m",
      preAllocatedVUs: 5,
      maxVUs: 20,
    },
  },
};

const PAYMENTS = "http://payments:3101/payments/confirm";

export function confirm() {
  const i = exec.scenario.iterationInTest;
  http.post(PAYMENTS, JSON.stringify(confirmBody(i, RUN_ID)), {
    headers: { "content-type": "application/json" },
    timeout: "15s",
    tags: { name: "POST /payments/confirm" },
  });
}

export function receipt() {
  const n = 500001 + (exec.scenario.iterationInTest % 2000);
  http.get(`http://receipts:3103/receipts/p_${n}.pdf`, { tags: { name: "GET /receipts/:file" } });
}
