// Сценарій інциденту: один процес k6 на 60 хв, фази й навантаження фіксовані.
// Деплої робить ops за часом старту цього контейнера (T), не k6.
//   T+0–1    прогрів            120 → 240 за хвилину
//   T+1–7    базова лінія       240 → 480
//   T+7–10   пік базової лінії  480
//   T+10–11  спад               480 → 240
//   T+11–12  деплой provider-gw 240
//   T+12–20  вечірня хвиля      240 → 480
//   T+20–56  плато              480
//   T+56–60  спад               480 → 0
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
        { duration: "1m", target: 240 },
        { duration: "6m", target: 480 },
        { duration: "3m", target: 480 },
        { duration: "1m", target: 240 },
        { duration: "1m", target: 240 },
        { duration: "8m", target: 480 },
        { duration: "36m", target: 480 },
        { duration: "2m", target: 240 },
        { duration: "2m", target: 0 },
      ],
    },
    receipts: {
      executor: "constant-arrival-rate",
      exec: "receipt",
      rate: 30,
      timeUnit: "1m",
      duration: "60m",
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
