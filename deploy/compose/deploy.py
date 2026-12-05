#!/usr/bin/env python3
"""Deploy a local manifest using trusted, site-specific configuration."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


def validate(manifest, server_repository, pwa_repository):
    if manifest.get("schema") != 1 or type(manifest.get("sequence")) is not int or manifest["sequence"] < 1:
        raise ValueError("Invalid manifest schema or sequence")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", manifest.get("tag", "")):
        raise ValueError("Invalid deployment tag")
    if not re.fullmatch(r"[0-9a-f]{40}", manifest.get("sha", "")):
        raise ValueError("Invalid commit SHA")
    for component, repository in (("server", server_repository), ("pwa", pwa_repository)):
        if not re.fullmatch(re.escape(repository) + r"@sha256:[0-9a-f]{64}", manifest.get(component + "_image", "")):
            raise ValueError("Invalid image reference")
    return manifest


def save(path, manifest):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(manifest, indent=2) + "\n")
    temporary.replace(path)

def deploy(manifest, root, hostname, server_repository, pwa_repository):
    manifest = validate(manifest, server_repository, pwa_repository)
    if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?", hostname):
        raise ValueError("Invalid deployment hostname")
    root = root.resolve(strict=True)
    with open(root / ".pull.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        for filename in ("deployed.json", "failed.json"):
            path = root / filename
            if path.exists() and json.loads(path.read_text())["sequence"] >= manifest["sequence"]:
                return
        with tempfile.NamedTemporaryFile(mode="w", dir=root, prefix=".candidate-", delete=False) as output:
            output.write("SERVER_IMAGE=" + manifest["server_image"] + "\n")
            output.write("PWA_IMAGE=" + manifest["pwa_image"] + "\n")
            output.write("DEPLOY_HOST=" + hostname + "\n")
            candidate = Path(output.name)
        try:
            print("Deploying " + manifest["tag"] + " at " + manifest["sha"], flush=True)
            result = subprocess.run(["bash", str(Path(__file__).with_name("deploy.sh")), str(root), hostname, str(candidate)])
            if result.returncode == 0:
                save(root / "deployed.json", manifest)
                (root / "failed.json").unlink(missing_ok=True)
            elif result.returncode == 10:
                save(root / "failed.json", manifest)
                raise SystemExit("Deployment health checks failed; release blocked until a new tag or manual retry.")
            else:
                raise SystemExit(result.returncode)
        finally:
            candidate.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--hostname", required=True)
    parser.add_argument("--server-repository", required=True)
    parser.add_argument("--pwa-repository", required=True)
    args = parser.parse_args()
    deploy(json.loads(args.manifest.read_text()), args.root, args.hostname, args.server_repository, args.pwa_repository)
