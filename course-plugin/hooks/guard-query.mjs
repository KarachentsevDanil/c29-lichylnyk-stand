// PreToolUse-гард для інструментів сервера grafana з plugin course-oncall.
// Відмовляє, якщо інструмента немає в списку читання або запит без абсолютного діапазону UTC.
// Помилка самого гарда блокує виклик (onFailure: "block" у hooks.json).
import { readFileSync } from "node:fs";

const PREFIX = "mcp__plugin_course-oncall_grafana__";
const READ = new Set([
  "query_prometheus", "query_prometheus_histogram", "list_prometheus_metric_names",
  "list_prometheus_label_names", "list_prometheus_label_values",
  "query_loki_logs", "list_loki_label_names", "list_loki_label_values",
  "search_tempo_traces", "get_tempo_trace", "query_tempo_metrics",
  "list_tempo_attribute_names", "list_tempo_attribute_values",
  "get_annotations", "alerting_rules_read", "list_datasources",
]);
// Параметри діапазону в mcp-grafana 2.4.0: [початок, кінець, чи потрібен початок, формат].
const RANGE = {
  query_prometheus: ["startTime", "endTime", (i) => i.queryType === "range", "RFC3339 UTC, наприклад 2026-12-02T09:20:00Z"],
  query_prometheus_histogram: ["startTime", "endTime", () => true, "RFC3339 UTC"],
  query_loki_logs: ["startRfc3339", "endRfc3339", (i) => i.queryType !== "instant", "RFC3339 UTC"],
  search_tempo_traces: ["start", "end", () => true, "RFC3339 UTC"],
  query_tempo_metrics: ["start", "end", () => true, "RFC3339 UTC"],
  get_annotations: ["from", "to", () => true, "epoch у мілісекундах"],
};
const ABS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const absolute = (v) => (typeof v === "number" && v > 1e12) || (typeof v === "string" && ABS.test(v));

function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  }));
  process.exit(0);
}

const event = JSON.parse(readFileSync(0, "utf8"));
const tool = String(event.tool_name ?? "").replace(PREFIX, "");
const input = event.tool_input ?? {};

if (!READ.has(tool)) deny(`Гард course-oncall: інструмента ${tool} немає в списку читання.`);
const range = RANGE[tool];
if (range) {
  const [start, end, needStart, format] = range;
  if (!absolute(input[end])) deny(`Гард course-oncall: ${tool} без абсолютного кінця діапазону (${end}: ${format}).`);
  if (needStart(input) && !absolute(input[start])) deny(`Гард course-oncall: ${tool} без абсолютного початку діапазону (${start}: ${format}).`);
}
process.exit(0);
