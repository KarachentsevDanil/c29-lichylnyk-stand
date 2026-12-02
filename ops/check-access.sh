#!/bin/sh
# make check-access: P1–P6 і P13 (plan-stand 5.8). P3 і P4 — з хоста, решта — ops у мережі стенда.
# Використання: sh ops/check-access.sh <порт Grafana>
PORT="${1:-3300}"
ok() { if [ "$1" = 1 ]; then echo "OK   $2"; else echo "FAIL $2"; fi; }

code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/search")
[ "$code" = 401 ] && r=1 || r=0
ok $r "P3 анонімний запит: GET http://127.0.0.1:$PORT/api/search без токена → $code"

# P4: стенд публікує на хост лише Grafana. Відповідь порту на хості може дати й інший процес.
published=$(docker ps --filter label=com.docker.compose.project=lichylnyk --format '{{.Ports}}' | tr ',' '\n' | grep -- '->' | sed 's/^ *//' | sort -u | tr '\n' ' ')
[ "$published" = "127.0.0.1:$PORT->3000/tcp " ] && r=1 || r=0
ok $r "P4 порти, які стенд публікує на хост: ${published:-немає}"
for p in 9090 3100 3200 4317 4318; do
  if curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$p/"; then
    echo "     довідка: порт $p на хості відповідає, але стенд його не публікує (інший процес)"
  fi
done
