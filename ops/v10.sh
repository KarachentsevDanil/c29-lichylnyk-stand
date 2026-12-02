#!/bin/sh
# V10: що змінилось між розгорнутими тегами provider-gw. Використання: sh ops/v10.sh <продукт> > run/v10.json
set -eu
P="$1"; FROM=provider-gw/v4.6.3; TO=provider-gw/v4.7.0
files=$(git -C "$P" diff --name-only "$FROM" "$TO" -- services/provider-gw | awk '{ printf "%s\"%s\"", (NR > 1 ? ", " : ""), $0 }')
if git -C "$P" diff --quiet "$FROM" "$TO" -- services/provider-gw/src/db.ts; then db=false; else db=true; fi
printf '{"from": "%s", "to": "%s", "files": [%s], "db_ts_changed": %s}\n' "$FROM" "$TO" "$files" "$db"
