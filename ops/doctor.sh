#!/bin/sh
# make doctor: чи готова машина до стенда. Запускається на хості до make pull.
# Використання: sh ops/doctor.sh <шлях до продукту> <порт Grafana>
P="$1"
PORT="${2:-3300}"
fail=0
ok() { echo "OK   $1"; }
bad() { echo "FAIL $1"; fail=1; }

if docker info >/dev/null 2>&1; then ok "Docker запущено"; else bad "Docker не відповідає: запусти Docker Desktop або dockerd"; fi

cv=$(docker compose version --short 2>/dev/null)
case "$cv" in
  [2-9].*|[1-9][0-9].*) ok "Docker Compose $cv" ;;
  *) bad "немає Docker Compose v2 (docker compose version)" ;;
esac

mem=$(docker info --format '{{.MemTotal}}' 2>/dev/null)
if [ -n "$mem" ] && [ "$mem" -ge 4000000000 ]; then
  ok "пам'ять Docker $((mem / 1048576)) МБ (потрібно ≥ 4 ГБ)"
else
  bad "пам'ять Docker ${mem:+$((mem / 1048576)) МБ}${mem:-невідома}: потрібно ≥ 4 ГБ (Docker Desktop → Settings → Resources)"
fi

arch=$(docker info --format '{{.Architecture}}' 2>/dev/null)
case "$arch" in
  aarch64|arm64|x86_64|amd64) ok "архітектура $arch" ;;
  *) bad "архітектура ${arch:-невідома}: стенд збирається для arm64 і amd64" ;;
esac

free=$(df -Pk . | awk 'NR==2 {print int($4 / 1048576)}')
if [ "${free:-0}" -ge 10 ]; then ok "вільно на диску ${free} ГБ (потрібно ≥ 10)"; else bad "вільно на диску ${free:-?} ГБ: потрібно ≥ 10 ГБ"; fi

if command -v git >/dev/null 2>&1; then ok "$(git --version)"; else bad "немає git"; fi

nv=$(node -v 2>/dev/null)
major=$(echo "$nv" | sed -E 's/^v([0-9]+).*/\1/')
if [ -n "$nv" ] && [ "$major" -ge 22 ]; then ok "Node $nv"; else bad "Node ${nv:-не знайдено}: потрібно ≥ 22 (npm ci у продукті, тести в сесії)"; fi

if [ -d "$P/.git" ] && git -C "$P" rev-parse -q --verify "refs/tags/provider-gw/v4.7.0" >/dev/null; then
  ok "продукт: $P (теги на місці)"
else
  bad "продукту немає в $P або в ньому немає тегів: git clone …/c29-lichylnyk у $P або make doctor PRODUCT=<шлях>"
fi

# Порт Grafana: вільний або зайнятий Grafana цього стенда.
ours=$(docker ps --filter label=com.docker.compose.project=lichylnyk --filter label=com.docker.compose.service=lgtm --format '{{.Ports}}' 2>/dev/null | grep -c "127.0.0.1:$PORT->")
if [ "$ours" -gt 0 ]; then
  ok "порт $PORT: Grafana цього стенда"
elif node -e "const s=require('net').createServer();s.once('error',()=>process.exit(1));s.listen($PORT,'127.0.0.1',()=>s.close(()=>process.exit(0)))" 2>/dev/null; then
  ok "порт $PORT вільний"
else
  bad "порт $PORT зайнятий іншим процесом: зупини його або задай GRAFANA_PORT=<порт> у .env"
fi

if command -v claude >/dev/null 2>&1; then
  echo "     довідка: $(claude --version 2>/dev/null | head -1)"
else
  echo "     довідка: claude не знайдено в PATH — для сесії розслідування потрібен Claude Code"
fi

exit $fail
