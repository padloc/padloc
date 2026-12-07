#!/usr/bin/env python3
"""Fetch a configured release channel and pass its manifest to the deploy command."""
import json
import os
from pathlib import Path
import urllib.request

from deploy import deploy



def main():
    request = urllib.request.Request(
        os.environ["PADLOC_CHANNEL_URL"], headers={"Accept": "application/vnd.github+json", "User-Agent": "padloc-deployment-puller"}
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        release = json.load(response)
    if release.get("draft") or not release.get("body"):
        return
    manifest = json.loads(release["body"])
    if not isinstance(manifest.get("tag"), str) or not manifest["tag"].startswith(os.environ.get("PADLOC_CHANNEL_TAG_PREFIX", "")):
        raise ValueError("Invalid channel tag")
    deploy(
        manifest, Path(os.environ["PADLOC_DEPLOY_ROOT"]), os.environ["PADLOC_DEPLOY_HOST"],
        os.environ["PADLOC_SERVER_REPOSITORY"], os.environ["PADLOC_RELEASE_REPOSITORY"],
    )


if __name__ == "__main__":
    main()
