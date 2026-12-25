# Deploy a pinned Padloc release with Compose

Keep `deploy.py` and `deploy.sh` together. The deployment directory must contain
a site-owned `compose.yml`. Configure it to use `SERVER_IMAGE`, `PWA_RELEASE`,
and `DEPLOY_HOST` from the generated Compose environment file. Keep site secrets
and persistent storage configuration in separate local files.

Run the deploy command with a trusted manifest and the repositories and hostname
approved for the site.

```sh
python3 deploy.py candidate.json \
    --root /opt/padloc \
    --hostname padloc.example.com \
    --server-repository ghcr.io/padloc/server-enterprise \
    --release-repository padloc/padloc
```

The schema-2 manifest contains `schema`, a positive increasing `sequence`,
`tag`, the full commit hash in `sha`, a digest-pinned `server_image`, and a
`pwa_archive` object with the GitHub asset ID and SHA-256 digest. The command
checks the HTTPS home page and `/server/healthcheck`. The health endpoint
returns HTTP 503 when a configured dependency fails its check or the check times
out. It probes database connectivity, attachment storage access, and SMTP
connectivity and authentication without sending email. The checks do not verify
database writes, S3 object writes, or mail delivery. The first managed
deployment should start with an existing `.env` for the previous server image
and archive if automatic rollback is needed. Rollback restores the previous
Compose configuration and images. Persistent data requires its own backup and
recovery procedure.

## Poll a release channel with systemd

Install the three scripts under `/usr/local/lib/padloc-deploy` and the
`padloc-deploy@.service` and `padloc-deploy@.timer` templates under
`/etc/systemd/system`. Keep the scripts, unit files, and site configuration
root-owned. For instance `example`, copy `compose.yml` and `Caddyfile` into
`/opt/example`. Copy `server.env.example` to `server.env` or provide your own
backend settings. Add any required storage mounts to the site Compose file.

Create `/opt/example/channel.env` with `PADLOC_DEPLOY_HOST`,
`PADLOC_CHANNEL_URL`, `PADLOC_SERVER_REPOSITORY`, and
`PADLOC_RELEASE_REPOSITORY`. The URL must return a GitHub release object with
the manifest in its body. For Padloc enterprise deployments, set
`PADLOC_SERVER_REPOSITORY=ghcr.io/padloc/server-enterprise`. Set
`PADLOC_COMPOSE_PROJECT` to a unique project name. If migrating an existing
deployment, use its existing project name to preserve volume names.
`PADLOC_CHANNEL_TAG_PREFIX` optionally restricts the channel to a tag prefix.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now padloc-deploy@example.timer
```

For direct deployment with the example Compose file, export
`PADLOC_COMPOSE_PROJECT` before invoking `deploy.py` so updates and rollbacks
use the same project.

## Promote the same artifacts from staging to production

Create a `padloc-production-channel` prerelease with an empty body and
`make_latest=false`. Configure the production host to poll that release with
`PADLOC_CHANNEL_TAG_PREFIX=v` and the enterprise GHCR repository. Configure the
GitHub Actions `Production` environment with required reviewers and restrict
deployments to `main`.

Run **Publish web deployment candidate** on `main` or a protected
`chore/release-X.Y.Z` branch to build the portable PWA and enterprise server
from the same commit without building app releases. Apply the same review and
push restrictions as `main` to release branches. The branch version must match
`package.json`. Keep the branch protected and at the candidate commit through
production promotion. If the branch advances, build and stage a new candidate.

Run **Promote deployment** on `main` with that run ID and select **Staging**. A
successful portable **Publish Release** run also provides a candidate. Wait for
staging to report the new manifest in `deployed.json` and smoke-test the
release. Then run the same workflow with the same run ID and select
**Production**. The production job requires the staging channel to name the same
commit, image digest and archive. Confirm the staging host applied that manifest
before approving production. This workflow updates deployment channels
independently of the public app release and Docker Hub tags.
