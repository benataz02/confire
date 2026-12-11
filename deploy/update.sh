#!/bin/sh
# Build and start the commit checked out here (DEPLOY.md §2). `deploy/vm.sh deploy` pushes the laptop's
# main into this checkout, then runs this as the deploy user; ~/deployed records the last commit that
# went live, which is how the next run knows whether there is anything to ship.
# Needs COMPOSE_PROFILES in the repo's .env, so every compose command here covers the whole stack.
set -eu
cd "$(dirname "$0")/.."
sha=$(git rev-parse HEAD)

# Built here rather than by CI: one box, so a registry round trip buys nothing. Tagged `next` until it
# passes the schema check, so nothing (a reboot, an `up -d`) can start an unchecked image.
# Agent versions are YYYY.MM.DD.<n> and must only grow (apps/agent/main.go isNewer): n = main's length.
docker build -q -f apps/server/Dockerfile \
  --build-arg SENTRY_RELEASE="$sha" \
  --build-arg AGENT_VERSION="$(date -u +%Y.%m.%d).$(git rev-list --count HEAD)" \
  -t confire:next .
# A schema change without its migration would start new code on the old schema. generate needs no
# database (it diffs against the committed snapshot); its rename question would hang, hence the timeout.
out=$(docker run --rm confire:next timeout 60 bun --cwd packages/db drizzle-kit generate 2>&1) || true
case $out in *"No schema changes"*) ;; *)
  echo "$out"
  echo "update.sh: the schema changed without a migration: bun run db:generate, commit packages/db/drizzle" >&2
  exit 1 ;;
esac
docker tag confire:next confire:latest
docker compose build -q backup
# A Postgres major bump carries the data over first: anything below would start the new image on an
# empty cluster.
sh deploy/pg-upgrade.sh
# The schema before the new code starts (committed migrations, never `push` here). The old containers
# keep serving meanwhile; a failed migration rolls back whole and stops the deploy here.
docker compose run --rm -T server bun --cwd packages/db drizzle-kit migrate
# Caddy bind-mounts ../site (the marketing site, deploy/site.sh). Made here, as deploy: a missing bind
# source is created by Docker as root, and the site's deploys could never write to it.
mkdir -p ../site
docker compose up -d
# Caddy bind-mounts the Caddyfile, and a pushed file is a new inode the running container never sees.
docker compose exec -T caddy cat /etc/caddy/Caddyfile | cmp -s - Caddyfile ||
  docker compose up -d --no-deps --force-recreate caddy
# shortcut: only dangling images go; the build cache grows until `docker builder prune` (disk is 40 GB).
docker image prune -f > /dev/null
echo "$sha" > ~/deployed
docker compose ps --format '{{.Service}} {{.Status}}'
