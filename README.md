# Стенд «Лічильник» (кейс C29)

Локальний стенд для практики M3T4: сервіси продукту `c29-lichylnyk`, телеметрія (Grafana, Prometheus, Loki, Tempo в образі `grafana/otel-lgtm`), Postgres і заглушка зовнішнього постачальника.

## Що потрібно

- Docker із Compose v2, щонайменше 4 ГБ пам'яті для Docker.
- git, `make`.
- Клон продукту поруч зі стендом:
  ```
  ~/lichylnyk          # git clone …/c29-lichylnyk lichylnyk
  ~/lichylnyk-stand    # цей репозиторій
  ```
  Інший шлях до продукту задається змінною: `make build PRODUCT=<шлях>`.

## Команди

| Команда | Що робить |
|---|---|
| `make pull` | збирає образи сервісів із тегів продукту і завантажує образи стенду; зроби до заняття |
| `make up` | піднімає стенд і створює рахунки; ID стенду пише в `run/stand-id` |
| `make admin-password` | пароль користувача `admin` у Grafana |
| `make ps` | стан контейнерів і розгорнуті версії |
| `make down` | зупиняє стенд, дані лишаються |
| `make reset` | зупиняє стенд і стирає дані та `run/` (крім `run/export/`) |
| `make alerts` | сповіщення, які отримав приймач (`run/alerts/`) |
| `make slo` | перегенерувати записи SLO після зміни спеки (потрібен образ Sloth) |

Grafana: http://localhost:3300 (порт змінюється через `GRAFANA_PORT` у `.env`). Анонімного входу немає. Інші сервіси на хост не публікуються.

## Дані

Персональні дані клієнтів (рахунок, телефон, email, адреса) маскуються в колекторі на вході, за іменем поля (`observability/otelcol-config.yaml`). Postgres персональних даних не зберігає, у stdout сервісів їх немає.

## Алерт

SLO доступності `POST /payments/confirm` у `payments` — 99.5%, спека Sloth: `observability/slo/payments-confirm.sloth.yaml`. Записи SLI (`slo:sli_error:ratio_rate5m`, `…_rate1h` та інші) Prometheus рахує з `observability/slo/generated/`.

Правило burn-rate, згенероване Sloth: page 14.4×, вікна 1 год і 5 хв, SLO 99.5%; довгих вікон стенд не накопичує. Правило живе в Grafana (тека SLO, `PaymentsConfirmAvailability`), очікування 2 хв. Сповіщення йдуть не в пейджинг, а в приймач `alert-sink`: кожен payload — окремий файл у `run/alerts/`.

