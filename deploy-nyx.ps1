param(
  [switch]$Push
)

$ErrorActionPreference = "Stop"

Set-Location $PSScriptRoot
$release = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $release -notmatch '^[0-9a-f]{40}$') { throw 'Cannot identify local release.' }
$changes = git status --porcelain
if ($LASTEXITCODE -ne 0 -or $changes) { throw 'Commit release changes before deploying.' }
if (-not $env:PLAYWRIGHT_BROWSERS_PATH -and (Test-Path ".codex-browsers")) {
  $env:PLAYWRIGHT_BROWSERS_PATH = (Resolve-Path ".codex-browsers").Path
}
npm test
if ($LASTEXITCODE -ne 0) { throw 'Local tests failed.' }
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Local build failed.' }
npm run test:ui -- --workers=3
if ($LASTEXITCODE -ne 0) { throw 'Local browser tests failed.' }

if ($Push) {
  git push
  if ($LASTEXITCODE -ne 0) { throw 'Git push failed.' }
}

$remoteDeploy = @'
set -euo pipefail

repo="/home/ubuntu/ewb-invoice-system-git"
backup_root="/home/ubuntu/ewb-private-backups/masters"
backup="$backup_root/pre-deploy-$(date +%Y%m%d-%H%M%S)"
service_name="ewb-invoice"

buyers_csv="$repo/data/masters/Buyers_Master.csv"
items_csv="$repo/data/masters/Items_Master.csv"
cd "$repo"
test -z "$(git status --porcelain)"
git fetch origin main
test "$(git rev-parse FETCH_HEAD)" = "$1"
previous_umask=$(umask)
umask 077
mkdir -p "$backup_root"
tools=$(mktemp -d)
git archive "$1" scripts/backup.mjs server/runtime-lock.js package.json | tar -x -C "$tools"

# The running release may predate the writer lock. Pause it for the entire snapshot.
sudo systemctl is-active --quiet "$service_name"
sudo systemctl stop "$service_name"
trap 'sudo systemctl start "$service_name"' EXIT
node "$tools/scripts/backup.mjs" "$repo" "$backup"
test -f "$backup/COMPLETE"
sudo systemctl start "$service_name"
trap - EXIT
umask "$previous_umask"
git checkout main
git merge --ff-only "$1"
test "$(git rev-parse HEAD)" = "$1"

mkdir -p "$repo/data/masters"
if [ ! -f "$buyers_csv" ]; then
  cp -p "$backup/Buyers_Master.csv" "$buyers_csv"
fi
if [ ! -f "$items_csv" ]; then
  cp -p "$backup/Items_Master.csv" "$items_csv"
fi

test -f "$buyers_csv"
test -f "$items_csv"

npm ci
npm run build
npm test
sudo systemctl restart "$service_name"
sudo systemctl is-active --quiet "$service_name"
curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:5000/api/health

echo "Deployed $(git rev-parse --short HEAD)"
echo "Offline backup: $backup"
'@

$remoteDeploy | ssh -o BatchMode=yes nyx "tr -d '\r' | bash -s -- $release"
if ($LASTEXITCODE -ne 0) { throw 'Nyx deployment failed. Inspect the service and preserved backup before retrying.' }
