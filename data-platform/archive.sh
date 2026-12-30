#!/bin/sh
# Run with PostgreSQL client tools or PG_CONTAINER=<postgres container>.
set -eu
umask 077
pg() {
  if [ -n "${PG_CONTAINER:-}" ]; then
    docker exec -i "$PG_CONTAINER" "$@"
  else
    "$@"
  fi
}
: "${PGUSER:?Set PGUSER}"
: "${PGDATABASE:?Set PGDATABASE}"
case "${1:-}" in
  backup)
    [ "$#" = 2 ] || exit 2
    mkdir "$2"
    pg pg_dump -U "$PGUSER" -d "$PGDATABASE" -Fc -n flow_industrial --no-owner --no-privileges > "$2/history.dump.part"
    pg pg_restore -l < "$2/history.dump.part" > "$2/contents"
    grep -q ' TABLE flow_industrial models ' "$2/contents"
    mv "$2/history.dump.part" "$2/history.dump"
    (cd "$2" && shasum -a 256 history.dump > SHA256)
    ;;
  restore)
    [ "$#" = 3 ] || exit 2
    case "$3" in ""|*[!a-z0-9_]*) echo "Use a new lowercase database name" >&2; exit 2;; esac
    [ "${#3}" -le 63 ] && [ "$PGDATABASE" != "$3" ] || exit 2
    (cd "$2" && shasum -a 256 -c SHA256)
    pg createdb -U "$PGUSER" --maintenance-db="$PGDATABASE" -T template0 "$3"
    pg pg_restore -U "$PGUSER" -d "$3" --no-owner --no-privileges --single-transaction --exit-on-error < "$2/history.dump"
    pg psql -X -v ON_ERROR_STOP=1 -U "$PGUSER" -d "$3" -c 'SELECT count(*) AS models FROM flow_industrial.models; SELECT count(*) AS versions FROM flow_industrial.model_versions; SELECT count(*) AS calls FROM flow_industrial.calls; SELECT 1 FROM flow_industrial.history LIMIT 1;'
    ;;
  *) echo "archive.sh backup NEW_DIRECTORY | restore DIRECTORY NEW_DATABASE" >&2; exit 2;;
esac
