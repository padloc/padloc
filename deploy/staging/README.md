# Padloc staging on DigitalOcean

The PWA runs at https://staging.padloc.app and the API at `/server`. Deployments
are requested by pushing a unique `staging-*` tag from any branch. There is no
staging branch. The tagged commit must contain the publishing workflow; tag a
fork PR's selected commit in `padloc/padloc` to deploy it.

```sh
git tag staging-2026-10-14-01 <commit>
git push origin staging-2026-10-14-01
```

Use tag names containing only letters, digits, dots, underscores and hyphens.
Never move or reuse deployment tags. Ordinary branch pushes do not deploy.
Creating a tag deploys to the single shared staging instance and its test data.

## How it works

GitHub Actions builds the enterprise server image and publishes it to
`ghcr.io/padloc/server-enterprise`. It uploads the portable PWA archive to the
`padloc-staging-channel` prerelease and records both digests in the channel
manifest. A systemd timer polls the manifest every two minutes. The shared
deployer verifies the archive, renders the CSP for the staging hostname, and
starts Compose. Caddy serves the static files directly and proxies `/server`.

The droplet's scripts, Compose and Caddy configuration are installed separately
as root-owned files. The puller never downloads or executes deployment scripts
from a release. Application containers receive no Docker socket or privileged
host access. Publishing an accepted image still grants control of the staging
application and access to its mounted test data. Protect creation, updates and
deletion of `staging-*` tags; only trusted maintainers should request
deployments.

## Initial droplet setup

Install Docker Engine, the Compose plugin, Python 3, curl and util-linux
(flock). Point the DNS A record at the droplet and allow inbound TCP 80/443.
Only publish an AAAA record if IPv6 is configured. Verify administrative SSH
separately; keep its private key on your computer.

Install the [shared Compose deployment files](../compose/README.md) for site
`padloc-staging`. Copy `server.env.example` to `server.env` and configure
`/opt/padloc-staging/channel.env` as follows:

```dotenv
PADLOC_COMPOSE_PROJECT=padloc-staging
PADLOC_DEPLOY_HOST=staging.padloc.app
PADLOC_CHANNEL_URL=https://api.github.com/repos/padloc/padloc/releases/tags/padloc-staging-channel
PADLOC_CHANNEL_TAG_PREFIX=staging-
PADLOC_SERVER_REPOSITORY=ghcr.io/padloc/server-enterprise
PADLOC_RELEASE_REPOSITORY=padloc/padloc
```

Disable the previous `padloc-staging.timer` if it is installed, then enable
`padloc-deploy@padloc-staging.timer`.

Create the public `padloc-staging-channel` prerelease once, with an empty body
and `make_latest=false`. The publishing workflow updates this existing release.
Do not mark it as a stable production release. The initial channel reference can
point at the default branch; the manifest determines the deployed commit.

## Verification and failures

The puller verifies the API health endpoint, the PWA HTML, the CSP header, and
the service worker over HTTPS. A successful update records `.env` and
`deployed.json` on the droplet. If startup or verification fails, it restores
the prior server image and PWA archive, checks both over HTTPS, and records
`failed.json`. Check the service journal for the rollback result. It will not
retry that failed sequence automatically. Registry/network failures before
startup are retried on the next timer tick. Push a new staging tag to try a
corrected release. To deliberately retry a blocked release, remove `failed.json`
on the droplet and start the service manually.

```sh
sudo systemctl status padloc-deploy@padloc-staging.timer padloc-deploy@padloc-staging.service
sudo journalctl -u padloc-deploy@padloc-staging.service --since today
sudo cat /opt/padloc-staging/deployed.json
sudo docker compose -p padloc-staging --env-file /opt/padloc-staging/.env -f /opt/padloc-staging/compose.yml ps
```

GitHub's workflow success confirms publication, not deployment. The service
journal and HTTPS checks confirm deployment. Updates may briefly interrupt
service. A rollback restores application images, not database changes. To deploy
an older commit deliberately, create a new staging tag at that commit.

## Storage and email

Staging stores application data in hosted PostgreSQL and attachments in S3. Keep
the database connection and CA certificate, S3 settings, and SMTP settings in
the host's `/opt/padloc-staging/server.env`. The Compose example defaults to
local storage and console email, so supply the staging configuration when
setting up a replacement host. SMTP sends verification codes to the test inbox.

Back up PostgreSQL and S3 separately. Rolling back Compose leaves both data
stores at their current state. Preserve Caddy's local volumes for TLS state.
Retained images consume disk, so remove obsolete images without deleting
volumes. Use test data only.

The repository's existing Dockerfiles use Node 16, and the current droplet uses
Ubuntu 20.04; upgrading those runtimes is separate work.

Container memory limits reserve room for the host on the 2 GB droplet.
