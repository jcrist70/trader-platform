#!/bin/bash
# CORE1's data (ADR-0028). pull: S3 → CORE1 at boot and at the first install; push: CORE1 → S3 every 15 minutes
# and at shutdown. S3 keeps 14 days of versions. Run files, logs, locks and scratch stay on the machine, at every
# depth (members' cells keep their own under users/<id>/).
set -euo pipefail
source /etc/trader-platform.env
DATA=/home/trader/trader-platform-data
INST=/home/trader/.local/share/trader-platform/$TP_MODE
EX=()
for d in run logs tmp secrets; do EX+=(--exclude "$d/*" --exclude "*/$d/*"); done
EX+=(--exclude '*.lock' --exclude '*.tmp')
case "${1:-}" in
  pull)
    mkdir -p "$DATA" "$INST"
    aws s3 sync "$TP_S3/data/" "$DATA/" --only-show-errors
    aws s3 sync "$TP_S3/instance/" "$INST/" "${EX[@]}" --only-show-errors
    chown -R trader:trader "$DATA" /home/trader/.local ;;
  push)
    [ -d "$INST" ] || exit 0
    aws s3 sync "$DATA/" "$TP_S3/data/" --only-show-errors
    aws s3 sync "$INST/" "$TP_S3/instance/" "${EX[@]}" --only-show-errors ;;
  *) echo "usage: data.sh pull|push" >&2; exit 1 ;;
esac
