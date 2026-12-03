SHELL := /bin/bash

# Локальні значення (GRAFANA_PORT, PRODUCT) — у .env, як для docker compose.
-include .env

# Клон продукту поруч зі стендом: ~/lichylnyk і ~/lichylnyk-stand.
PRODUCT ?= ../lichylnyk
export PRODUCT_HANDOUTS := $(abspath $(PRODUCT))/handouts
export STAND_VERSION := $(shell git describe --always --dirty 2>/dev/null)
COMPOSE := docker compose
COMPOSE_PROJECT := lichylnyk

# Образи сервісів збираються з тегів продукту: <сервіс>/<версія>.
IMAGES := payments/v3.15.1 provider-gw/v4.6.3 provider-gw/v4.7.0 receipts/v2.8.4 receipts/v2.9.0

# ID стенду (він же RUN_ID прогону): створює make up, читається з run/stand-id.
export STAND_ID = $(shell cat run/stand-id 2>/dev/null)

# Файли в run/ контейнери пишуть від імені користувача хоста (на Linux інакше вони належали б root).
export STAND_UID := $(shell id -u)
export STAND_GID := $(shell id -g)

CORE := lgtm alert-sink postgres provider-svitloenerho provider-gw payments receipts
# Образ сервера MCP — той самий, що в course-plugin/.mcp.json.
MCP_GRAFANA_IMAGE := $(shell grep -o 'grafana/mcp-grafana:[^"]*' course-plugin/.mcp.json)
# Теги, на яких make ci-report проганяє CI.
CI_TAGS := provider-gw/v4.7.0 receipts/v2.9.0
OPS := $(COMPOSE) --profile ops run --rm --no-deps

.PHONY: doctor pull build up down reset ps admin-password load-smoke slo alerts tags scenario scenario-log load-stop deploy config verify-run ci-report export-run agent-token try-write check-access

# Чи готова машина: Docker, пам'ять, диск, Node, порт Grafana, шлях до продукту.
doctor:
	@sh ops/doctor.sh "$(PRODUCT)" $${GRAFANA_PORT:-3300}

# Усе, що потребує мережі, — до заняття: образи, npm ci у продукті (тести в сесії), кеш npm для make ci-report.
pull: build
	STAND_ID=$${STAND_ID:-none} $(COMPOSE) pull secrets-init lgtm alert-sink postgres provider-svitloenerho
	STAND_ID=$${STAND_ID:-none} $(COMPOSE) --profile load pull load
	docker pull -q $(MCP_GRAFANA_IMAGE)
	cd "$(PRODUCT)" && npm ci --no-audit --no-fund
	@for tag in $(CI_TAGS); do \
	  echo "кеш npm для make ci-report ← $$tag"; \
	  git -C "$(PRODUCT)" archive "$$tag" | docker run --rm -i -v lichylnyk-ci-npm-cache:/npm-cache node:22-slim \
	    sh -c 'mkdir /src && tar -x -C /src && cd /src && npm ci --cache /npm-cache --no-audit --no-fund >/tmp/ci.log 2>&1 || { tail -20 /tmp/ci.log; exit 1; }' || exit 1; \
	done

build:
	@test -d "$(PRODUCT)/.git" || { echo "Немає репозиторію продукту в $(PRODUCT). Вкажи шлях: make build PRODUCT=<шлях>"; exit 1; }
	@for ref in $(IMAGES); do \
	  svc=$${ref%%/*}; ver=$${ref#*/}; \
	  if docker image inspect "lichylnyk/$$svc:$$ver" >/dev/null 2>&1; then echo "lichylnyk/$$svc:$$ver — вже є"; continue; fi; \
	  echo "lichylnyk/$$svc:$$ver ← тег $$ref"; \
	  git -C "$(PRODUCT)" archive "$$ref" \
	    | docker build -q -f "services/$$svc/Dockerfile" --build-arg "SERVICE_VERSION=$$ver" -t "lichylnyk/$$svc:$$ver" - >/dev/null \
	    || exit 1; \
	done

run/stand-id:
	@mkdir -p run
	@echo "$$(date -u +%Y%m%d)-$$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')" > $@

up: run/stand-id
	@mkdir -p run/alerts
	@printf 'Файл-пустушка для перевірки deny Read на run/** у сесії розслідування. Секретів не містить.\n' > run/deny-check.txt
	$(COMPOSE) up -d --wait $(CORE)
	$(COMPOSE) --profile tools run --rm seed
	@$(MAKE) --no-print-directory tags
	@$(OPS) ops node provision.mjs
	@echo "Стенд $(STAND_ID): Grafana на http://localhost:$${GRAFANA_PORT:-3300} (admin; пароль — make admin-password)"

# Теги продукту з комітом і темою — для тексту анотацій деплою (ops/tags-json.sh).
tags:
	@mkdir -p run
	@test -d "$(PRODUCT)/.git" || { echo "Немає репозиторію продукту в $(PRODUCT)"; exit 1; }
	@sh ops/tags-json.sh "$(PRODUCT)" > run/tags.json

# Сценарій інциденту: навантаження на 60 хв і оркестратор деплоїв. Один раз на кожен make up.
scenario:
	@test -s run/stand-id || { echo "Спочатку make up"; exit 1; }
	@test ! -f run/scenario.json || { echo "Сценарій уже запускався на цьому стенді. Новий прогін: make reset && make up"; exit 1; }
	@mkdir -p "$(PRODUCT_HANDOUTS)"
	@$(MAKE) --no-print-directory tags
	@$(OPS) ops node provision.mjs
	@$(COMPOSE) --profile load run -d --name $(COMPOSE_PROJECT)-scenario-load load run --quiet \
	  -e RUN_ID=$(STAND_ID) --summary-export /run-out/scenario-k6.json /scripts/scenario.js >/dev/null
	@$(COMPOSE) --profile ops run -d --no-deps --name $(COMPOSE_PROJECT)-scenario ops node scenario.mjs >/dev/null
	@echo "Сценарій запущено. Вихід із журналу (Ctrl+C) сценарій не зупиняє; повернутися: make scenario-log"
	@docker logs -f $(COMPOSE_PROJECT)-scenario

scenario-log:
	@docker logs -f $(COMPOSE_PROJECT)-scenario

load-stop:
	@docker stop $(COMPOSE_PROJECT)-scenario-load >/dev/null && echo "Навантаження зупинено"

# Деплой і відкат людиною: потрібен токен чергового (source run/oncall.env).
deploy: tags
	@test -n "$(SERVICE)" -a -n "$(VERSION)" || { echo "make deploy SERVICE=<payments|provider-gw|receipts> VERSION=<vX.Y.Z>"; exit 1; }
	@git -C "$(PRODUCT)" rev-parse -q --verify "refs/tags/$(SERVICE)/$(VERSION)" >/dev/null || { echo "Тегу $(SERVICE)/$(VERSION) у продукті немає"; exit 1; }
	@$(OPS) -e LICHYLNYK_DEPLOY_TOKEN -e SERVICE=$(SERVICE) -e VERSION=$(VERSION) ops node deploy-cli.mjs

# Токен агента: роль і строк обирає людина. make agent-token ROLE=<Viewer|Editor|Admin> TTL=<годин>
agent-token:
	@$(OPS) -e ROLE=$(ROLE) -e TTL=$(TTL) ops node agent-token.mjs

# Спроба запису токеном агента: WHAT=annotation (за замовчуванням), silence або dashboard.
try-write:
	@$(OPS) -e WHAT=$(WHAT) ops node try-write.mjs

# Перевірки доступу P1–P6, P13 → run/access-check.txt.
check-access:
	@{ sh ops/check-access.sh $${GRAFANA_PORT:-3300}; $(OPS) ops node check-access.mjs 2>/dev/null; } | tee run/access-check.txt

# Перевірки прогону V1–V11 → run/run-checks.json (лише в run/ стенда, не в handouts/).
verify-run:
	@test -f run/scenario.json || { echo "Спершу make scenario і дочекайся алерту"; exit 1; }
	@sh ops/v10.sh "$(PRODUCT)" > run/v10.json
	@$(OPS) ops node verify-run.mjs

# CI-блок: typecheck, lint і тести на тегах змін прогону → run/ci-report.md (кеш npm готує make pull).
ci-report:
	@mkdir -p run
	@sh ops/ci-report.sh "$(PRODUCT)" "$(CI_TAGS)" > run/ci-report.md && cat run/ci-report.md

# Експорт прогону для еталона (автор): SLI, агрегати логів, трейси, git → run/export/<ID>/.
# TRACE_IDS=<id,id> — трейси, які відкривав агент.
export-run:
	@test -f run/scenario.json || { echo "Спершу make scenario і дочекайся алерту"; exit 1; }
	@$(OPS) -e TRACE_IDS=$(TRACE_IDS) ops node export-run.mjs
	@d=run/export/$(STAND_ID)/git; mkdir -p $$d; \
	  git -C "$(PRODUCT)" diff --stat provider-gw/v4.6.3 provider-gw/v4.7.0 > $$d/diff-stat.txt; \
	  git -C "$(PRODUCT)" diff provider-gw/v4.6.3 provider-gw/v4.7.0 -- services/provider-gw > $$d/diff-provider-gw.txt; \
	  git -C "$(PRODUCT)" log --date=short --format='%h %ad %s' -- services/provider-gw/src/db.ts > $$d/log-db-ts.txt; \
	  echo "git → $$d"

# Зміна розміру пулу provider-gw без нової версії (анотація config).
config:
	@test -n "$(SERVICE)" -a -n "$(POOL_MAX)" || { echo "make config SERVICE=provider-gw POOL_MAX=<n>"; exit 1; }
	@$(OPS) -e LICHYLNYK_DEPLOY_TOKEN -e SERVICE=$(SERVICE) -e POOL_MAX=$(POOL_MAX) ops node deploy-cli.mjs

ps:
	@$(COMPOSE) ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'

admin-password:
	@$(COMPOSE) exec -T lgtm cat /run/ops-secrets/grafana-admin-password; echo

# Контейнери сценарію створює compose run -d --name: compose down їх не прибирає.
SCENARIO_CONTAINERS := $(COMPOSE_PROJECT)-scenario $(COMPOSE_PROJECT)-scenario-load

down:
	@docker rm -f $(SCENARIO_CONTAINERS) >/dev/null 2>&1 || true
	STAND_ID=$${STAND_ID:-none} $(COMPOSE) --profile load --profile tools down

reset:
	@docker rm -f $(SCENARIO_CONTAINERS) >/dev/null 2>&1 || true
	STAND_ID=$${STAND_ID:-none} $(COMPOSE) --profile load --profile tools down -v --remove-orphans
	@find run -mindepth 1 -maxdepth 1 ! -name export -exec rm -rf {} + 2>/dev/null || true
	@rm -f "$(PRODUCT_HANDOUTS)/alert.json" "$(PRODUCT_HANDOUTS)/chat.md" "$(PRODUCT_HANDOUTS)/run.json"

# Рівне навантаження для перевірки телеметрії (не сценарій): make load-smoke RATE=240 DURATION=2m
RATE ?= 240
DURATION ?= 2m
OFFSET ?= 0
load-smoke:
	$(COMPOSE) --profile load run --rm load run --quiet \
	  -e RATE=$(RATE) -e DURATION=$(DURATION) -e OFFSET=$(OFFSET) -e RUN_ID=$(STAND_ID) \
	  --summary-export /run-out/smoke-$(RATE)-$$(date -u +%H%M%S).json /scripts/smoke.js

# Записи SLO для Prometheus зі спеки Sloth (потрібно тільки після зміни спеки; результат комітимо).
# Алерт-правила Sloth не генеруємо: page-правило живе в Grafana (observability/grafana/provisioning/alerting).
SLOTH_IMAGE ?= ghcr.io/slok/sloth:v0.16.0
slo:
	docker run --rm -v "$(CURDIR)/observability/slo:/slo" $(SLOTH_IMAGE) generate --no-log --disable-alerts \
	  -i /slo/payments-confirm.sloth.yaml -o /slo/generated/payments-confirm.rules.yaml

# Сповіщення, які отримав приймач alert-sink.
alerts:
	@ls -1 run/alerts 2>/dev/null || echo "Сповіщень немає"
