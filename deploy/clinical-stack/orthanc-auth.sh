#!/bin/sh
set -eu
umask 077
token=$(printf '%s:%s' "${RADSYSX_ORTHANC_USERNAME:?}" "${RADSYSX_ORTHANC_PASSWORD:?}" | base64 | tr -d '\n')
printf 'proxy_set_header Authorization "Basic %s";\n' "$token" > /run/orthanc-auth.inc
