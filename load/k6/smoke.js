// Рівне навантаження для перевірки телеметрії стенду (не сценарій інциденту).
// RATE — запитів POST /payments/confirm за хвилину, DURATION — тривалість (k6: "3m", "90s").
import exec from "k6/execution";
import http from "k6/http";
import { confirmBody } from "./data.js";

const RATE = Number(__ENV.RATE || 240);
const DURATION = __ENV.DURATION || "2m";
const RUN_ID = __ENV.RUN_ID || "smoke";
const OFFSET = Number(__ENV.OFFSET || 0);

export const options = {
  discardResponseBodies: true,
  // Без кешу DNS: після деплою без простою сервіс має нову IP, старий контейнер зупинено.
  dns: { ttl: "0", select: "random" },
  scenarios: {
    confirm: {
      executor: "constant-arrival-rate",
      exec: "confirm",
      rate: RATE,
      timeUnit: "1m",
      duration: DURATION,
      preAllocatedVUs: 100,
      maxVUs: 200,
    },
    receipts: {
      executor: "constant-arrival-rate",
      exec: "receipt",
      rate: 30,
      timeUnit: "1m",
      duration: DURATION,
      preAllocatedVUs: 5,
      maxVUs: 20,
    },
  },
};

const PAYMENTS = "http://payments:3101/payments/confirm";

export function confirm() {
  const i = OFFSET + exec.scenario.iterationInTest;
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
