#!/usr/bin/env python3
"""Fetch the Padloc staging channel and pass its manifest to the deploy command."""
import json
from pathlib import Path
import urllib.request

from deploy import deploy

ROOT = Path("/opt/padloc-staging")
URL = "https://api.github.com/repos/padloc/padloc/releases/tags/padloc-staging-channel"


def main():
    request = urllib.request.Request(
        URL, headers={"Accept": "application/vnd.github+json", "User-Agent": "padloc-staging-puller"}
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        release = json.load(response)
    if release.get("draft") or not release.get("body"):
        return
    manifest = json.loads(release["body"])
    if not isinstance(manifest.get("tag"), str) or not manifest["tag"].startswith("staging-"):
        raise ValueError("Invalid staging tag")
    deploy(
        manifest, ROOT, "staging.padloc.app",
        "ghcr.io/padloc/padloc-staging-server", "ghcr.io/padloc/padloc-staging-pwa",
    )


if __name__ == "__main__":
    main()
