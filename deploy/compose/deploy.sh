#!/usr/bin/env bash
set -euo pipefail
cd "${1:?deployment directory required}"
hostname=${2:?hostname required}
candidate=${3:?candidate env file required}
[[ "$candidate" == "$PWD"/.candidate-* ]] || exit 1
compose=(docker compose --env-file "$candidate" -f compose.yml)
"${compose[@]}" config --quiet
"${compose[@]}" pull
if "${compose[@]}" up -d --remove-orphans; then
    for attempt in {1..60}; do
        if curl --fail --silent --show-error --max-time 10 "https://$hostname/server/healthcheck" >/dev/null &&
            curl --fail --silent --show-error --max-time 10 "https://$hostname/" -o .healthcheck.html &&
            cmp -s "$(sed -n 's/^PWA_RELEASE=//p' "$candidate")/site/index.html" .healthcheck.html; then
            mv "$candidate" .env
            echo 'PWA and API are healthy.'
            exit 0
        fi
        sleep 5
    done
fi
echo 'Deployment failed health checks.' >&2
if [[ -f .env ]] && grep -q "^PWA_RELEASE=" .env; then
    echo 'Restoring previous server image and PWA archive; persistent data is not rolled back.' >&2
    docker compose --env-file .env -f compose.yml up -d --remove-orphans
else
    echo 'No previous deployment exists for rollback.' >&2
fi
exit 10
