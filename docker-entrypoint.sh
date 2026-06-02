#!/bin/sh
set -e

# /app/data is normally a host bind-mount; its owner is whatever the host
# created it as (often root). Fix ownership so the unprivileged 'grimoire' user
# can write the SQLite DB and stored images (issue #184), then drop privileges.
# The `|| true` keeps things working when the container itself is already run
# as a non-root user (rootless docker / compose `user:` override).
chown -R grimoire:grimoire /app/data 2>/dev/null || true
chmod 755 /app/data 2>/dev/null || true

cd /app

# Run DB migrations first (creates the `user` table etc. on a fresh install —
# issue #182), then start the server. Both run as the unprivileged user.
# Inner `exec` so signals reach bun for a clean shutdown.
exec gosu grimoire sh -c 'bun --bun run run-migrations && exec bun ./build/index.js'
