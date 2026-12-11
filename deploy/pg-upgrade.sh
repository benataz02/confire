#!/bin/sh
# A Postgres major upgrade (DEPLOY.md §4): compose's `db` tag moved past the cluster that is running.
# Dumps every database from the running (old) container, lets compose swap in the new image (a fresh
# cluster in its own directory; the old data stays where it was) and restores them. A no-op otherwise.
# update.sh runs it before every migrate; dev runs it by hand once, after pulling the bump.
set -eu
cd "$(dirname "$0")/.."
dir=~/pg-upgrade
# A leftover is an upgrade that stopped halfway: the new cluster may be empty, so nothing may start on it.
[ ! -e "$dir" ] || { echo "pg-upgrade.sh: $dir is from an upgrade that did not finish (DEPLOY.md §4)" >&2; exit 1; }
# shortcut: a stopped db container reads as nothing to carry; the old data is still untouched then.
old=$(docker compose exec -T db printenv PG_MAJOR 2>/dev/null) || exit 0
new=$(docker compose run --rm --no-deps -T --quiet-pull --entrypoint printenv db PG_MAJOR)
[ "$old" != "$new" ] || exit 0
echo "pg-upgrade.sh: Postgres $old -> $new"

# Nothing may write between the dump and the restore. Dev's processes are not compose services.
docker compose --profile full stop server portal
q() { docker compose exec -T db psql -U confire -d postgres -v ON_ERROR_STOP=1 -Atc "$1"; }
dbs=$(q "select datname from pg_database where not datistemplate and datname <> 'postgres'")
(umask 077 && mkdir "$dir")
for d in $dbs; do docker compose exec -T db pg_dump -U confire -Fc "$d" > "$dir/$d.dump"; done

docker compose up -d --wait db
# Never restore into the old cluster: compose must really have swapped it.
[ "$(docker compose exec -T db printenv PG_MAJOR)" = "$new" ]
for d in $dbs; do
  [ "$d" = confire ] || q "create database \"$d\""  # `confire` is made by the image's init
  docker compose exec -T db pg_restore -U confire -d "$d" --no-owner --single-transaction --exit-on-error < "$dir/$d.dump"
done
# The dumps hold customer data and password hashes; the old volume is the fallback from here.
rm -r "$dir"
echo "pg-upgrade.sh: done ($(echo $dbs))"
