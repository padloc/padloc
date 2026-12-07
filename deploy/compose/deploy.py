#!/usr/bin/env python3
"""Deploy a local manifest using trusted, site-specific configuration."""
import argparse
import fcntl
import hashlib
import shutil
import tarfile
import urllib.request
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


def validate(manifest, server_repository, release_repository):
    if manifest.get("schema") != 2 or type(manifest.get("sequence")) is not int or manifest["sequence"] < 1:
        raise ValueError("Invalid manifest schema or sequence")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", manifest.get("tag", "")):
        raise ValueError("Invalid deployment tag")
    if not re.fullmatch(r"[0-9a-f]{40}", manifest.get("sha", "")):
        raise ValueError("Invalid commit SHA")
    if not re.fullmatch(re.escape(server_repository) + r"@sha256:[0-9a-f]{64}", manifest.get("server_image", "")):
        raise ValueError("Invalid server image")
    archive = manifest.get("pwa_archive")
    if not isinstance(archive, dict) or type(archive.get("id")) is not int or archive["id"] < 1:
        raise ValueError("Invalid release asset ID")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", archive.get("digest", "")):
        raise ValueError("Invalid archive digest")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", release_repository):
        raise ValueError("Invalid release repository")
    return manifest


def prepare_pwa(root, hostname, repository, archive):
    releases = root / "releases"
    releases.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=releases) as work:
        work = Path(work)
        bundle = work / "pwa.tar.gz"
        digest = hashlib.sha256()
        url = f"https://api.github.com/repos/{repository}/releases/assets/{archive['id']}"
        request = urllib.request.Request(url, headers={"Accept": "application/octet-stream"})
        with urllib.request.urlopen(request, timeout=60) as response, bundle.open("wb") as target:
            for chunk in iter(lambda: response.read(1024 * 1024), b""):
                digest.update(chunk)
                target.write(chunk)
        if "sha256:" + digest.hexdigest() != archive["digest"]:
            raise ValueError("PWA archive digest mismatch")
        site = work / "site"
        site.mkdir()
        with tarfile.open(bundle, "r:gz") as source:
            for member in source:
                name = Path(member.name)
                if name.is_absolute() or ".." in name.parts or not (member.isfile() or member.isdir()):
                    raise ValueError("Unsafe member in PWA archive")
                if member.isdir():
                    (site / name).mkdir(parents=True, exist_ok=True)
                else:
                    target = site / name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with source.extractfile(member) as data, target.open("xb") as output:
                        shutil.copyfileobj(data, output)
        if not (site / "index.html").is_file() or not (site / "sw.js").is_file():
            raise ValueError("Missing PWA entry point or service worker")
        template = (site / "csp-header.txt").read_text().strip()
        if "__PADLOC_PWA_ORIGIN__/sw.js" not in template or any(c in template for c in '\r\n"\\{}'):
            raise ValueError("Invalid PWA policy template")
        policy = template.replace("__PADLOC_PWA_ORIGIN__", f"https://{hostname}")
        (work / "pwa.caddy").write_text(f'header Content-Security-Policy "{policy}"\n')
        release = releases / (digest.hexdigest() + "-" + hostname)
        if not release.exists():
            bundle.unlink()
            work.rename(release)
        return release


def save(path, manifest):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(manifest, indent=2) + "\n")
    temporary.replace(path)

def deploy(manifest, root, hostname, server_repository, release_repository):
    manifest = validate(manifest, server_repository, release_repository)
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
        release = prepare_pwa(root, hostname, release_repository, manifest["pwa_archive"])
        with tempfile.NamedTemporaryFile(mode="w", dir=root, prefix=".candidate-", delete=False) as output:
            output.write("SERVER_IMAGE=" + manifest["server_image"] + "\n")
            output.write("PWA_RELEASE=" + str(release.relative_to(root)) + "\n")
            output.write("DEPLOY_HOST=" + hostname + "\n")
            candidate = Path(output.name)
        try:
            print("Deploying " + manifest["tag"] + " at " + manifest["sha"], flush=True)
            result = subprocess.run(["bash", str(Path(__file__).with_name("deploy.sh")), str(root), hostname, str(candidate)])
            if result.returncode == 0:
                save(root / "deployed.json", manifest)
                (root / "failed.json").unlink(missing_ok=True)
            elif result.returncode in (10, 11):
                save(root / "failed.json", manifest)
                if result.returncode == 11:
                    raise SystemExit("Deployment and rollback verification failed; operator intervention required.")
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
    parser.add_argument("--release-repository", required=True)
    args = parser.parse_args()
    deploy(json.loads(args.manifest.read_text()), args.root, args.hostname, args.server_repository, args.release_repository)
