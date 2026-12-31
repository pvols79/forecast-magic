# PR A · Validate on the existing Docker host

Use Bash on the Docker host in your current Forecast Magic checkout. These steps upgrade **the existing service and its SQLite volume in place**. Plan a short maintenance window. Leave the proxy and other services running. Keep the current project name, .env, secrets, network and volume. Never run `down -v` or prune images during validation.

## 1. Capture a baseline before switching

As Admin, refresh once. Record the timestamp, account, working balance, total reserved, Available to Spend, minimum amount/date at your usual horizon, and each fund's opening carry, allocation, activity and remainder. Save the next two allocation dates and amounts. Keep this evidence private. Avoid unrelated edits during comparison.

Use the same Compose command you normally use. Choose **one** array below. Include your existing project flag if you use one. Stop if the service, named volume or checkout differs from your live installation. These examples require the repository's standard image tag, a single writer, and /data/app.db. Back up .env securely outside this repository.

```bash
# Shared NGINX
dc=(docker compose --env-file .env -f deploy/docker-compose.shared-nginx.yml)
# Standalone instead, if that is your current deployment
# dc=(docker compose)
"${dc[@]}" ps
git status --short --branch
```

Run the following blocks in order in the same Bash session. Use a clean checkout on the current OAuth-enabled release. Stop on any error. The backup path printed below is needed for rollback.

```bash
set -euo pipefail
umask 077
test -z "$(git status --porcelain)"
test -f .env
old=$("${dc[@]}" ps -q forecast-magic)
test -n "$old"
test "$(docker inspect -f '{{.Config.Image}}' "$old")" = forecast-magic:local
volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$old")
test -n "$volume"
backup=$(mktemp -d "$HOME/forecast-before-A.XXXXXXXX")
echo "Backup directory $backup  |  Live volume $volume"
git rev-parse HEAD > "$backup/commit"
git branch --show-current > "$backup/branch"
printf '%s\n' "$volume" > "$backup/volume"
image="forecast-magic:before-a-$(date +%s)"
docker tag "$(docker inspect -f '{{.Image}}' "$old")" "$image"
printf '%s\n' "$image" > "$backup/image"
git fetch origin feature/fund-financial-integrity
(umask 022; git switch -c feature/fund-financial-integrity --track origin/feature/fund-financial-integrity)
test "$("${dc[@]}" ps -q forecast-magic)" = "$old"
"${dc[@]}" build forecast-magic
```

The build runs while the original container is serving. If the build fails, it has not migrated the database. Switch back to the saved revision and retag the previous image. The switch command assumes a first checkout of this branch. If already present locally, switch to it and fast-forward only to the reviewed remote revision.

## 2. Back up and replace only Forecast Magic

The temporary helper runs tar with the existing image. It starts no server. If the backup fails before replacement, restart the stopped original container with `docker start "$old"` and investigate before continuing.

```bash
"${dc[@]}" stop forecast-magic
test "$(docker inspect -f '{{.State.Running}}' "$old")" = false
docker run --rm --network none --user 0 --volumes-from "$old:ro" "$image" \
  sh -ec 'test -s /data/app.db && tar -C /data -cf - .' > "$backup/data.tar"
tar -tf "$backup/data.tar" | grep -Fx './app.db'
(cd "$backup" && sha256sum data.tar > data.sha256 && sha256sum -c data.sha256)
"${dc[@]}" up -d --no-build --no-deps --force-recreate --wait --wait-timeout 120 forecast-magic
new=$("${dc[@]}" ps -q forecast-magic)
test "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$new")" = "$volume"
"${dc[@]}" ps
"${dc[@]}" logs --tail 40 forecast-magic
curl -fsS https://forecast.quillofphil.com/api/health
```

For standalone use your usual health URL instead. If only the public URL fails, check upstream DNS resolution in your proxy before assuming an application failure. Keep backups private. Do not paste raw logs containing financial data or secrets.

## 3. Validate before editing settings

1. Check sign-in, account identity, unchanged fund list and existing settings. A blank installation means stop immediately and verify the mount.
2. Compare the same dates against your baseline. Allow for new bank activity. With unchanged working cash, a $50 increase in reservations must lower available cash by $50. Investigate unexplained differences before relying on the forecast.
3. Refresh twice. Balances and recorded allocation counts must stabilize. Check the oldest recorded opening and a previously corrected purchase against the register. For full rollover with no intervening overspend, a corrected $50 expense should change carry by $50. Caps or a reset may absorb it. No fabricated transactions or live test purchases are necessary.
4. Each scheduled future $200 operating hold must reduce availability by $200 before other activity. Future balance labels are a separate PR. Compare on both sides of a real weekly close. Check zero, capped and full carry, plus a scheduled sinking fund.
5. Only when ready, choose Carry balance forward to use the new limits without a legacy ceiling. Set Maximum fund balance to $800 with a $200 weekly allocation. Leave Advanced rollover settings blank. With $650 remaining, expect $600 carried, $50 released and $800 reserved. To also limit weekly growth, expand Advanced rollover settings. With $300 carried in, $200 allocated, $125 spent, $50 maximum growth and $800 maximum fund balance, expect $350 carried, $25 released and $550 opening. Existing legacy caps remain in force until changed. No example values are installed automatically.
6. Report the date, fund, expected vs actual cents and any new bank activity. Keep the pinned image and backup until accepted. Returning to main after merge requires main to contain the migration and code. Use the same Compose command to rebuild and recreate the service.

## 4. Roll back if validation fails

Restoring the backup rewinds **all local SQLite changes since the backup**, including settings and sessions. It cannot rewind Lunch Money. Preserve the failed state first. Use the same checkout and dc array. In a new shell set backup to the exact printed directory. These commands require the same named volume and a clean checkout. They preserve the replaced SQLite files in a separate archive and restore the original SQLite files including any journal files.

```bash
set -euo pipefail
umask 077
test -z "$(git status --porcelain)"
(cd "$backup" && sha256sum -c data.sha256)
image=$(cat "$backup/image")
volume=$(cat "$backup/volume")
docker image inspect "$image" >/dev/null
docker volume inspect "$volume" >/dev/null
"${dc[@]}" stop forecast-magic
test -z "$(docker ps -q --filter "volume=$volume")"
docker run --rm --network none --user 0 -v "$volume:/data:ro" "$image" \
  tar -C /data -cf - . > "$backup/after-$(date +%s).tar"
docker run --rm -i --network none --user 0 -v "$volume:/data" "$image" sh -ec '
  cd /data
  saved=$(mktemp -d ./pre-restore.XXXXXXXX)
  for f in app.db app.db-wal app.db-shm app.db-journal; do
    if test -e "$f"; then mv "$f" "$saved/"; fi
  done
  tar -xf -
  test -s app.db
' < "$backup/data.tar"
(umask 022; git switch --detach "$(cat "$backup/commit")")
docker tag "$image" forecast-magic:local
"${dc[@]}" up -d --no-build --no-deps --force-recreate --wait --wait-timeout 120 forecast-magic
"${dc[@]}" ps
```

Check the original baseline and health endpoint again. The checkout is pinned to the original commit. The previous branch name is in the backup directory.

## Optional one-time carryover reset

Startup migration 022 adds a reset history table. No balances change from this migration alone.

As an administrator, open an active operating fund with remaining carryover and select **Reset carryover**. For validation, review the preview and cancel. Confirm only if you intend to permanently release the remaining carryover. A stale preview requires a fresh review.

For example, $549.57 carried in plus $200 allocated minus $89.73 spent leaves $659.84. Releasing $549.57 leaves $110.27 reserved and increases Available to Spend by $549.57. The bank balance stays unchanged.

After confirmation, verify the reset in Activity and refresh. Replay starts that period with zero carryover, retains the allocation and transactions, and applies normal rollover rules at the next opening. Earlier corrections cannot restore the cleared carryover. Configure the maximum fund balance separately to limit future openings including the new contribution.
