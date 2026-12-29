#!/bin/bash
# Install a release on CORE1 and switch to it (ADR-0028). Run as root, by SSM Run Command (pnpm ship, or GitHub
# Actions on merge to main). Keeps the previous release; if the new one does not answer within 90 seconds, it
# goes back to the previous one and fails.
#   update.sh <release name>      (s3://<bucket>/releases/<name>.tgz)
set -euo pipefail
trap 'echo "update.sh: failed at line $LINENO: $BASH_COMMAND" >&2' ERR
source /etc/trader-platform.env
REL="${1:-current}"
ID="$(date -u +%Y%m%d%H%M%S)-${REL:0:12}"
DIR="/home/trader/releases/$ID"
as_trader() { sudo -u trader env HOME=/home/trader PATH=/usr/local/bin:/usr/bin:/bin COREPACK_ENABLE_DOWNLOAD_PROMPT=0 "$@"; }

as_trader mkdir -p "$DIR"
as_trader aws s3 cp "$TP_S3/releases/$REL.tgz" - --quiet | as_trader tar -xz -C "$DIR"
cd "$DIR"
as_trader pnpm install --frozen-lockfile --reporter=append-only 2>&1 | tail -n 25

# The release now in use, if there is one (readlink -f alone would also name a missing or looping link).
PREV=""
if [ -L /home/trader/app ] && [ -f /home/trader/app/package.json ]; then PREV="$(readlink -f /home/trader/app)"; fi
# The first install: the platform is not running yet, so the data seeded into S3 can be pulled in safely.
if [ -z "$PREV" ]; then /opt/trader-platform/bin/data.sh pull; fi
ln -sfn "$DIR" /home/trader/app
chown -h trader:trader /home/trader/app
systemctl restart tp-platform

for _ in $(seq 1 90); do
  if curl -fsS -o /dev/null "http://127.0.0.1:$TP_GATEWAY_PORT/api/hello"; then
    echo "release $ID is answering"
    ls -1dt /home/trader/releases/* | tail -n +4 | xargs -r rm -rf
    exit 0
  fi
  sleep 1
done

echo "release $ID did not answer in 90 s; going back to ${PREV:-nothing}" >&2
journalctl -u tp-platform -n 60 --no-pager >&2 || true
if [ -n "$PREV" ] && [ "$PREV" != "$DIR" ] && [ -d "$PREV" ]; then
  ln -sfn "$PREV" /home/trader/app
  systemctl restart tp-platform
fi
exit 1
