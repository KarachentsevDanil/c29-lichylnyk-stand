# Стенд «Лічильник» (кейс C29)

Локальний стенд для практики M3T4: сервіси продукту `c29-lichylnyk`, телеметрія (Grafana, Prometheus, Loki, Tempo в образі `grafana/otel-lgtm`), Postgres і заглушка зовнішнього постачальника.

## Що потрібно

Стенд перевірено на macOS (Apple Silicon).

- Docker із Compose v2, щонайменше 4 ГБ пам'яті для Docker, 10 ГБ вільного місця на диску.
- git, `make`, Node 22 або новіший.
- Claude Code — для сесії розслідування.
- Клон продукту поруч зі стендом:
  ```
  ~/lichylnyk          # git clone …/c29-lichylnyk lichylnyk
  ~/lichylnyk-stand    # цей репозиторій
  ```
  Інший шлях до продукту — рядок `PRODUCT=<шлях>` у файлі `.env` стенда.

## Порядок

До заняття, з мережею:
```
make doctor    # чи готова машина
make pull      # образи, npm ci у продукті, кеш npm для make ci-report
```

На занятті стенд мережі не потребує, вона потрібна лише Claude Code:
```
make up
make agent-token ROLE=<роль> TTL=<годин>
caffeinate -dims make scenario
```

Поки йде сценарій (~35 хв), ноутбук не має засинати: якщо Mac засне, Docker зупиниться, прогін зламається, і його доведеться почати заново (`make reset && make up`). Підключи живлення; `caffeinate -dims` не дає macOS заснути, доки працює команда.

## Команди

| Команда | Що робить |
|---|---|
| `make doctor` | перевіряє Docker, пам'ять, диск, Node, порт Grafana і шлях до продукту |
| `make pull` | збирає образи сервісів із тегів продукту, завантажує образи стенду і сервера MCP, робить `npm ci` у продукті; зроби до заняття |
| `make up` | піднімає стенд і створює рахунки; ID стенду пише в `run/stand-id` |
| `make admin-password` | пароль користувача `admin` у Grafana |
| `make ps` | стан контейнерів і розгорнуті версії |
| `make down` | зупиняє стенд, дані лишаються |
| `make reset` | зупиняє стенд і стирає дані та `run/` (крім `run/export/`) |
| `make scenario` | сценарій інциденту: навантаження на 35 хв і деплої за розкладом (алерт ~T+8–9, чат через 1 хв після нього); журнал до появи `handouts/chat.md`. Один раз на кожен `make up` |
| `make scenario-log` | повернутися до журналу сценарію |
| `make load-stop` | зупинити навантаження раніше за T+35 |
| `make deploy SERVICE=<сервіс> VERSION=<vX.Y.Z>` | деплой або відкат людиною; потрібен токен чергового |
| `make config SERVICE=provider-gw POOL_MAX=<n>` | змінити розмір пулу `provider-gw` без нової версії; потрібен токен чергового |
| `make verify-run` | перевірки прогону V1–V11 → `run/run-checks.json` |
| `make agent-token ROLE=<роль> TTL=<годин>` | сервісний акаунт агента й токен у `run/agent.token`; роль і строк обираєш ти |
| `make try-write [WHAT=annotation\|silence\|dashboard]` | спроба запису токеном агента: код і текст відповіді Grafana |
| `make check-access` | перевірки доступу P1–P6, P13 → `run/access-check.txt` |
| `make ci-report` | typecheck, lint і тести на тегах змін прогону → `run/ci-report.md` |
| `make alerts` | сповіщення, які отримав приймач (`run/alerts/`) |
| `make slo` | перегенерувати записи SLO після зміни спеки (потрібен образ Sloth) |

Grafana: http://localhost:3300 (порт змінюється через `GRAFANA_PORT` у `.env`). Анонімного входу немає. Інші сервіси на хост не публікуються.

## Дані

Персональні дані клієнтів (рахунок, телефон, email, адреса) маскуються в колекторі на вході, за іменем поля (`observability/otelcol-config.yaml`). Postgres персональних даних не зберігає, у stdout сервісів їх немає.

## Алерт

SLO доступності `POST /payments/confirm` у `payments` — 99.5%, спека Sloth: `observability/slo/payments-confirm.sloth.yaml`. Записи SLI (`slo:sli_error:ratio_rate5m`, `…_rate1h` та інші) Prometheus рахує з `observability/slo/generated/`.

Правило burn-rate, згенероване Sloth: page 14.4×, вікна 1 год і 5 хв, SLO 99.5%; довгих вікон стенд не накопичує. Правило живе в Grafana (тека SLO, `PaymentsConfirmAvailability`), очікування 2 хв. Сповіщення йдуть не в пейджинг, а в приймач `alert-sink`: кожен payload — окремий файл у `run/alerts/`.

## Деплої і черговий

Версії сервісів — теги продукту (`provider-gw/v4.7.0`); образи збирає `make build` заздалегідь. Деплой замінює контейнер без простою: новий контейнер із тим самим іменем у мережі, healthcheck, потім м'яка зупинка старого.

Кожен деплой і зміна конфігу — анотація в Grafana з тегами `deploy` (у відкату ще `rollback`) або `config`, ім'ям сервісу і `run:<ID стенду>`. Деплої сценарію пише сервісний акаунт `cd-pipeline`.

`make deploy` і `make config` — для чергового. Перед ними черговий робить у своїй оболонці:
```
source run/oncall.env
```
Там токен сервісного акаунта `oncall-deployer` (роль Editor, діє 12 год). Без нього або з токеном без права запису деплой відхиляється.

## Сценарій і роздатки

`make scenario` пише в `handouts/` продукту: `run.json` (ID прогону), `alert.json` (payload алерту), `chat.md` (чат інциденту). У термінал друкуються RUN_ID і часи деплоїв, алерту й чату; у `handouts/` часів деплоїв немає. Коли почалася проблема, сценарій не друкує: це частина розслідування.

## Сесія розслідування

Plugin курсу `course-oncall` (`course-plugin/`) постачає skill `investigate-alert`, субагента `telemetry-reader`, гард запитів і сервер MCP `grafana`. Сервер запускається в Docker (`grafana/mcp-grafana:2.4.0`, `--disable-write --disable-api`) у мережі стенда й читає токен із `run/agent.token`.

Запуск із папки продукту:
```
cd ~/lichylnyk
claude --settings ../lichylnyk-stand/claude/investigation.settings.json --plugin-dir ../lichylnyk-stand/course-plugin
```
Skill викликається явно: `/course-oncall:investigate-alert`.

Сесію запускай з оболонки, де не робив `source run/oncall.env`: процеси сесії успадковують її оточення. `run/deny-check.txt` — файл-пустушка без секретів, на ньому перевіряють, що Read на `run/**` закрито.
