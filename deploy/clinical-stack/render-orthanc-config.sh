#!/bin/sh

set -eu
umask 077

case "$RADSYSX_ORTHANC_USERNAME" in
  *:*) echo 'Orthanc username cannot contain a colon.' >&2; exit 1 ;;
esac
control_count=$(printf '%s%s' "$RADSYSX_ORTHANC_USERNAME" "$RADSYSX_ORTHANC_PASSWORD" | LC_ALL=C tr -cd '[:cntrl:]' | wc -c)
if [ "$control_count" -ne 0 ]; then
  echo 'Orthanc credentials contain an unsupported control character.' >&2
  exit 1
fi

# Keep this helper POSIX-sh compatible because the Orthanc image only guarantees /bin/sh.
# Escape once for JSON string encoding, then again for the sed replacement payload.
escape_json_sed() {
  printf '%s' "$1" | sed \
    -e 's/\\/\\\\/g' \
    -e 's/"/\\"/g' | sed \
    -e 's/[&|\\]/\\&/g'
}

username_escaped=$(
  escape_json_sed "${RADSYSX_ORTHANC_USERNAME:?Set RADSYSX_ORTHANC_USERNAME}"
)
password_escaped=$(
  escape_json_sed "${RADSYSX_ORTHANC_PASSWORD:?Set RADSYSX_ORTHANC_PASSWORD}"
)

sed \
  -e "s|__RADSYSX_ORTHANC_USERNAME__|${username_escaped}|g" \
  -e "s|__RADSYSX_ORTHANC_PASSWORD__|${password_escaped}|g" \
  /etc/orthanc/orthanc.json > /tmp/orthanc.json

exec Orthanc /tmp/orthanc.json
