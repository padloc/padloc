#!/usr/bin/env bash
set -euo pipefail

[[ "$RELEASE_TAG" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
[[ "$RELEASE_COMMIT" =~ ^[0-9a-f]{40}$ && "$ASSETS_SHA256" =~ ^[0-9a-f]{64}$ ]]
[[ "$SERVER_DIGEST" =~ ^sha256:[0-9a-f]{64}$ && "$PWA_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]

version=${RELEASE_TAG#v}
repo="repos/$GITHUB_REPOSITORY"
tagged_commit=$(gh api "$repo/commits/$RELEASE_TAG" --jq .sha)
[[ "$tagged_commit" == "$RELEASE_COMMIT" ]]
package_version=$(gh api "$repo/contents/package.json?ref=$tagged_commit" --jq .content | base64 --decode | jq -er .version)
[[ "$package_version" == "$version" ]]
release_id=$(gh api "$repo/releases/tags/$RELEASE_TAG" | jq -er 'select(.draft == false and .prerelease == true) | .id')

inventory="$RUNNER_TEMP/release-assets.json"
gh api --paginate --slurp "$repo/releases/$release_id/assets" |
    jq -ce 'add | map({id, name, size, digest}) | sort_by(.name)' > "$inventory"
printf '%s  %s\n' "$ASSETS_SHA256" "$inventory" | sha256sum -c -
jq -e 'length > 0 and all(.[]; .size > 0 and ((.digest // "") | test("^sha256:[a-f0-9]{64}$")))' "$inventory" >/dev/null

prefix="padloc_${version}"
platforms=$(jq -n --arg p "$prefix" '{
    "darwin-x86_64": ($p + "_macos_tauri_x86_64.app.tar.gz"),
    "darwin-aarch64": ($p + "_macos_tauri_aarch64.app.tar.gz"),
    "linux-x86_64": ($p + "_linux_tauri_amd64.AppImage.tar.gz"),
    "windows-x86_64": ($p + "_windows_tauri_x64.msi.zip")
}')
for asset in "${prefix}_android.apk" sha256sum-apk.txt "${prefix}_pwa.tar.gz" \
    "${prefix}_web-extension_chrome.crx" "${prefix}_web-extension_firefox_unsigned.zip" \
    "${prefix}_macos_tauri_x86_64.dmg" "${prefix}_macos_tauri_aarch64.dmg" \
    "${prefix}_linux_tauri_amd64.AppImage" "${prefix}_linux_tauri_amd64.deb" "${prefix}_windows_tauri_x64.msi"; do
    jq -e --arg name "$asset" 'any(.[]; .name == $name)' "$inventory" >/dev/null
done

download_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases/download/$RELEASE_TAG"
gh release download "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" \
    --pattern tauri-update.json --pattern '*.sig' --pattern sha256sum-apk.txt --dir "$RUNNER_TEMP"
verify_download() {
    local asset=$1 digest
    digest=$(jq -er --arg name "$asset" '.[] | select(.name == $name) | .digest | ltrimstr("sha256:")' "$inventory")
    printf '%s  %s\n' "$digest" "$RUNNER_TEMP/$asset" | sha256sum -c -
}
verify_download tauri-update.json
verify_download sha256sum-apk.txt
apk_digest=$(jq -er --arg name "${prefix}_android.apk" '.[] | select(.name == $name) | .digest | ltrimstr("sha256:")' "$inventory")
[[ "$(cat "$RUNNER_TEMP/sha256sum-apk.txt")" == "$apk_digest  ${prefix}_android.apk" ]]

feed="$RUNNER_TEMP/tauri-update.json"
jq -e --arg version "$version" '.version == $version and (has("name") | not)' "$feed" >/dev/null
for platform in $(jq -r 'keys[]' <<<"$platforms"); do
    asset=$(jq -er --arg platform "$platform" '.[$platform]' <<<"$platforms")
    jq -e --arg name "$asset" 'any(.[]; .name == $name)' "$inventory" >/dev/null
    verify_download "$asset.sig"
    signature=$(cat "$RUNNER_TEMP/$asset.sig")
    [[ -n "$signature" ]]
    jq -e --arg platform "$platform" --arg url "$download_url/$asset" --arg signature "$signature" '
        .platforms[$platform] | .url == $url and .signature == $signature
    ' "$feed" >/dev/null
done

for alias in darwin linux win64; do
    case "$alias" in
        darwin) platform=darwin-x86_64 ;;
        linux) platform=linux-x86_64 ;;
        win64) platform=windows-x86_64 ;;
    esac
    jq -e --arg alias "$alias" --arg platform "$platform" '
        .platforms[$alias] == .platforms[$platform]
    ' "$feed" >/dev/null
done

for image in server pwa; do
    expected=$SERVER_DIGEST
    [[ "$image" != pwa ]] || expected=$PWA_DIGEST
    inspection=$(docker buildx imagetools inspect "padloc/$image:$RELEASE_TAG")
    digest=$(awk '/^Digest:/ { print $2 }' <<<"$inspection")
    [[ "$digest" == "$expected" ]]
done

jq -n --arg tag "$RELEASE_TAG" --arg commit "$tagged_commit" --slurpfile assets "$inventory" \
    --arg server "$SERVER_DIGEST" --arg pwa "$PWA_DIGEST" \
    '{tag: $tag, commit: $commit, assets: $assets[0], docker: {server: $server, pwa: $pwa}}' \
    > release-candidate.json
