#!/usr/bin/env bash
set -euo pipefail
cd "${1:?deployment directory required}"
hostname=${2:?hostname required}
candidate=${3:?candidate env file required}
[[ "$candidate" == "$PWD"/.candidate-* ]] || exit 1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

verify() {
    local env_file=$1 release deadline
    release=$(sed -n 's/^PWA_RELEASE=//p' "$env_file")
    deadline=$((SECONDS + 180))
    while (( SECONDS < deadline )); do
        if curl --fail --silent --show-error --max-time 10 "https://$hostname/server/healthcheck" >/dev/null &&
            curl --fail --silent --show-error --max-time 10 "https://$hostname/" -D "$work/headers" -o "$work/index.html" &&
            cmp -s "$release/site/index.html" "$work/index.html" &&
            sed -n 's/^header Content-Security-Policy "\(.*\)"$/\1/p' "$release/pwa.caddy" >"$work/expected-csp" &&
            awk 'tolower($0) ~ /^content-security-policy:/ {
                sub(/^[^:]*:[ 	]*/, ""); sub(/\r$/, ""); print
            }' "$work/headers" >"$work/served-csp" &&
            [[ -s "$work/expected-csp" ]] &&
            cmp -s "$work/expected-csp" "$work/served-csp" &&
            curl --fail --silent --show-error --max-time 10 "https://$hostname/sw.js" -o "$work/sw.js" &&
            cmp -s "$release/site/sw.js" "$work/sw.js"; then
            return 0
        fi
        sleep 5
    done
    return 1
}

compose=(docker compose --env-file "$candidate" -f compose.yml)
"${compose[@]}" config --quiet
"${compose[@]}" pull
if "${compose[@]}" up -d --remove-orphans && verify "$candidate"; then
    mv "$candidate" .env
    echo 'API, PWA HTML, CSP and service worker verified.'
    exit 0
fi
echo 'Deployment health or integrity checks failed.' >&2
if [[ -f .env ]] && grep -q "^PWA_RELEASE=" .env; then
    echo 'Restoring previous server image and PWA archive; persistent data is not rolled back.' >&2
    if ! docker compose --env-file .env -f compose.yml up -d --remove-orphans || ! verify .env; then
        echo 'Rollback verification failed.' >&2
        exit 11
    fi
    echo 'Previous deployment restored and verified.'
else
    echo 'No previous deployment exists for rollback.' >&2
fi
exit 10
