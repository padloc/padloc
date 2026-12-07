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
checks the HTTPS home page and `/server/healthcheck`. The first managed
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
