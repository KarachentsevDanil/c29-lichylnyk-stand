#!/bin/sh
# Теги продукту як JSON: {"<сервіс>/<версія>": {"sha": "<7 символів>", "subject": "<тема коміту>"}}.
# Використання: sh ops/tags-json.sh <шлях до продукту> > run/tags.json
set -eu
git -C "$1" for-each-ref refs/tags --format='%(refname:short)	%(*objectname:short=7)	%(*subject)' | awk -F '	' '
  BEGIN { printf "{" }
  {
    s = $3
    gsub(/\\/, "\\\\", s)
    gsub(/"/, "\\\"", s)
    printf "%s\n  \"%s\": {\"sha\": \"%s\", \"subject\": \"%s\"}", (NR > 1 ? "," : ""), $1, $2, s
  }
  END { print "\n}" }
'
