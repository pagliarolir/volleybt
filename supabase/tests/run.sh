#!/usr/bin/env bash
# Esegue le migrazioni e gli scenari di test su un Postgres 16 locale.
# Uso: PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=... bash supabase/tests/run.sh [scenario.sql ...]
# Ogni scenario parte da un database pulito; un controllo fallito ferma tutto con il messaggio.
set -euo pipefail
cd "$(dirname "$0")"
DB=volleybt_test
PSQL="psql -U ${PGUSER:-postgres} -v ON_ERROR_STOP=1 -q -X"
fresh() {
  $PSQL -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null 2>&1
  $PSQL -d $DB -f stubs.sql >/dev/null 2>&1
  for f in ../migrations/*.sql; do
    sed -E 's/^create extension if not exists (pg_net|pg_cron);//' "$f" | $PSQL -d $DB >/dev/null
  done
  $PSQL -d $DB -f helpers.sql >/dev/null
}
tests=("$@")
[ ${#tests[@]} -eq 0 ] && tests=([0-9][0-9]_*.sql)
for t in "${tests[@]}"; do
  echo "== $t"
  fresh
  if ! $PSQL -d $DB -f "$t" > /tmp/vbt_out.txt 2>&1; then
    grep -vE "NOTICE|wal_level|HINT|^ *$" /tmp/vbt_out.txt | tail -15
    echo "FALLITO: $t"; exit 1
  fi
  grep -cE "^ *ok" /tmp/vbt_out.txt | sed 's/^/   controlli superati: /'
done
$PSQL -d postgres -c "drop database if exists $DB" >/dev/null
echo "Migrazioni e scenari: tutto verde."
