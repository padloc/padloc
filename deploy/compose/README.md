# Deploy pinned Padloc images with Compose

Keep `deploy.py` and `deploy.sh` together. The deployment directory must contain
a site-owned `compose.yml`. Configure it to use `SERVER_IMAGE`, `PWA_IMAGE`, and
`DEPLOY_HOST` from the generated Compose environment file. Keep site secrets and
persistent storage configuration in separate local files.

Run the deploy command with a trusted manifest and the repositories and hostname
approved for the site.

```sh
python3 deploy.py candidate.json \
    --root /opt/padloc \
    --hostname padloc.example.com \
    --server-repository docker.io/padloc/server \
    --pwa-repository docker.io/padloc/pwa
```

The schema-1 manifest contains `schema`, a positive increasing `sequence`,
`tag`, the full commit hash in `sha`, and digest-pinned `server_image` and
`pwa_image` references. The command checks the HTTPS home page and
`/server/healthcheck`. The first managed deployment should start with an
existing `.env` for the previous images if automatic rollback is needed.
Rollback restores the previous Compose configuration and images. Persistent data
requires its own backup and recovery procedure.
