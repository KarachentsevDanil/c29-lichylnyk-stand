#!/bin/sh
# make ci-report: typecheck, lint і тести на тезі кожної зміни, розгорнутої за прогін.
# Код тегу береться git archive і розпаковується лише всередині контейнера; на хості тимчасових файлів немає.
# Використання: sh ops/ci-report.sh <продукт> > run/ci-report.md
set -u
P="$1"
TAGS="provider-gw/v4.7.0 receipts/v2.9.0"
echo "# CI змін, розгорнутих за прогін"
echo
echo "На стенді те саме дає \`npx vitest run\` на тезі кожної зміни."
echo
for tag in $TAGS; do
  svc=${tag%%/*}
  sha=$(git -C "$P" rev-parse --short=7 "$tag^{commit}")
  out=$(git -C "$P" archive "$tag" | docker run --rm -i -v lichylnyk-ci-npm-cache:/npm-cache node:22-slim sh -c '
    mkdir /src && tar -x -C /src && cd /src
    npm ci --cache /npm-cache --no-audit --no-fund >/tmp/ci.log 2>&1 || { echo "RESULT npm-ci=failed"; tail -20 /tmp/ci.log; exit 0; }
    tc=passed; npm run typecheck >/tmp/tc.log 2>&1 || tc=failed
    li=passed; npx eslint . >/tmp/li.log 2>&1 || li=failed
    te=passed; npx vitest run >/tmp/te.log 2>&1 || te=failed
    n=$(sed -E "s/\x1b\[[0-9;]*m//g" /tmp/te.log | grep -E "^ +Tests " | sed -E "s/^ +Tests +([0-9]+) passed.*/\1/")
    echo "RESULT typecheck=$tc lint=$li test=$te"
    echo "TESTS $n"
    sed -E "s/\x1b\[[0-9;]*m//g" /tmp/te.log | grep -E "^ +(Test Files|Tests) "
  ')
  res=$(echo "$out" | sed -n 's/^RESULT //p')
  tests=$(echo "$out" | sed -n 's/^TESTS //p')
  tc=$(echo "$res" | sed -n 's/.*typecheck=\([a-z]*\).*/\1/p')
  li=$(echo "$res" | sed -n 's/.*lint=\([a-z]*\).*/\1/p')
  te=$(echo "$res" | sed -n 's/.*test=\([a-z]*\).*/\1/p')
  echo "- \`$svc\` \`$tag\` (коміт \`$sha\`): typecheck — ${tc:-?}, lint — ${li:-?}, test — ${te:-?} (${tests:-?} тестів)."
  echo "$out" | grep -v '^RESULT\|^TESTS' | sed 's/^/    /'
done
