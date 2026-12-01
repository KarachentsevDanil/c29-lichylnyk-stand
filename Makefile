SHELL := /bin/bash

# Клон продукту поруч зі стендом: ~/lichylnyk і ~/lichylnyk-stand.
PRODUCT ?= ../lichylnyk
COMPOSE := docker compose

# Образи сервісів збираються з тегів продукту: <сервіс>/<версія>.
IMAGES := payments/v3.15.1 provider-gw/v4.6.3 provider-gw/v4.7.0 receipts/v2.8.4 receipts/v2.9.0

# ID стенду (він же RUN_ID прогону): створює make up, читається з run/stand-id.
export STAND_ID = $(shell cat run/stand-id 2>/dev/null)

# Файли в run/ контейнери пишуть від імені користувача хоста (на Linux інакше вони належали б root).
export STAND_UID := $(shell id -u)
export STAND_GID := $(shell id -g)

CORE := lgtm alert-sink postgres provider-svitloenerho provider-gw payments receipts

.PHONY: pull build up down reset ps admin-password load-smoke slo alerts

pull: build
	$(COMPOSE) pull secrets-init lgtm alert-sink postgres provider-svitloenerho
	$(COMPOSE) --profile load pull load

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
	$(COMPOSE) up -d --wait $(CORE)
	$(COMPOSE) --profile tools run --rm seed
	@echo "Стенд $(STAND_ID): Grafana на http://localhost:$${GRAFANA_PORT:-3300} (admin; пароль — make admin-password)"

ps:
	@$(COMPOSE) ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'

admin-password:
	@$(COMPOSE) exec -T lgtm cat /run/ops-secrets/grafana-admin-password; echo

down:
	STAND_ID=$${STAND_ID:-none} $(COMPOSE) --profile load --profile tools down

reset:
	STAND_ID=$${STAND_ID:-none} $(COMPOSE) --profile load --profile tools down -v --remove-orphans
	@find run -mindepth 1 -maxdepth 1 ! -name export -exec rm -rf {} + 2>/dev/null || true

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
