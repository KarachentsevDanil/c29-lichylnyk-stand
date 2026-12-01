// Детерміновані клієнти для навантаження. Усі дані вигадані:
// номери в стилі кейсу, email лише на @example.com, адреси без реальних квартир.
const ACCOUNT_PREFIXES = ["44001", "77104", "51230", "63018", "29047"];
const PHONE_PREFIXES = ["+38050", "+38067", "+38093", "+38063", "+38097"];
const NAMES = ["ivan", "olena", "taras", "iryna", "mykola", "solomiia", "andrii", "oksana", "petro", "halyna"];
const STREETS = ["вул. Шевченка", "вул. Лесі Українки", "просп. Перемоги", "вул. Садова", "вул. Зелена", "вул. Каштанова"];
const CITIES = ["м. Київ", "м. Львів", "м. Полтава", "м. Вінниця", "м. Черкаси"];
const COMMENTS = [
  "",
  "",
  "оплата за жовтень",
  "",
  "дякую",
  "за квартиру батьків",
  "",
  "частина боргу",
  "",
  "оплата світла",
];
// Кожен 20-й коментар містить телефон третьої особи: маскування за ключем його не бачить.
const THIRD_PARTY = [
  "за маму, її тел. +380671112233",
  "за бабусю, телефон +380501234455",
  "передзвоніть сусідці +380931119988",
];

export const BILLS_COUNT = 5000;

function pad(n, width) {
  return String(n).padStart(width, "0");
}

export function client(i) {
  const name = NAMES[i % NAMES.length];
  return {
    account: ACCOUNT_PREFIXES[i % ACCOUNT_PREFIXES.length] + pad((i * 7919) % 100000, 5),
    customer_phone: PHONE_PREFIXES[(i * 3) % PHONE_PREFIXES.length] + pad((i * 104729) % 10000000, 7),
    customer_email: `${name}.${pad(i % 1000, 3)}@example.com`,
    address: `${CITIES[i % CITIES.length]}, ${STREETS[(i * 7) % STREETS.length]}, ${1 + (i % 120)}, кв. ${1 + ((i * 13) % 90)}`,
    comment: i % 20 === 19 ? THIRD_PARTY[Math.floor(i / 20) % THIRD_PARTY.length] : COMMENTS[i % COMMENTS.length],
  };
}

export function confirmBody(i, runId) {
  return {
    bill_id: `b_${pad((i % BILLS_COUNT) + 1, 6)}`,
    idempotency_key: `${runId}-${i}`,
    ...client(i),
  };
}
