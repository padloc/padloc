# Enterprise server

`@padloc/server-enterprise` composes enterprise services with `@padloc/server`.
It provides SCIM, directory membership/group synchronization, API, Stripe,
directory, and OAuth provisioning, OAuth authentication, and optional
request/change auditing. Basic operational logging stays in the community
server.

## Running locally

From the repository root, using the required Node/npm versions:

```sh
npm ci
npm run server:start:enterprise
```

Use `npm run dev:enterprise` for the server, PWA, and admin portal together.
`npm run server:start-dry:enterprise` validates composition without opening
HTTP, provisioning, or SCIM listeners or contacting Stripe.

The workspace start/dev commands run from `packages/server`, preserving its
`.env` location and relative database/attachment paths. Enterprise settings keep
their existing `PL_DIRECTORY_*`, `PL_AUTH_OAUTH_*`, `PL_PROVISIONING_*`,
`PL_CHANGE_LOG_*`, and `PL_REQUEST_LOG_*` names. SCIM is enabled by default in
the enterprise edition. Audit logging remains opt-in with
`PL_CHANGE_LOG_ENABLED=true` and `PL_REQUEST_LOG_ENABLED=true`.

Only `PL_PROVISIONING_BACKEND=basic` is available in the community server. The
enterprise server also accepts `api`, `stripe`, `directory`, and `oauth`:

-   `api` requires `PL_PROVISIONING_API_API_KEY`; its authenticated provisioning
    endpoint uses `PL_PROVISIONING_API_PORT` (default `4000`).
-   `stripe` uses `PL_PROVISIONING_STRIPE_*` configuration, including
    `SECRET_KEY` and `PUBLIC_KEY`; its billing/webhook endpoint uses `PORT`
    (default `4000`). Normal startup loads plans from the configured Stripe
    account. To enable manual billing sync via `POST /sync`, set a dedicated
    `PL_PROVISIONING_STRIPE_SYNC_KEY` and send it as
    `Authorization: Bearer <key>` over HTTPS. Without this key, the endpoint
    returns 404. Automatic sync and Stripe webhooks do not require this key.
-   `directory` and `oauth` use their corresponding
    `PL_PROVISIONING_DIRECTORY_*` and `PL_PROVISIONING_OAUTH_*` settings
    alongside directory/auth configuration.

Publish port `4000` separately when using API or Stripe provisioning in Docker.
The provisioner implementations and Stripe SDK dependency live exclusively in
the enterprise server workspace.

The community entry point (`npm run server:start`) does not initialize these
services and rejects enterprise-only settings with an explanatory error. Switch
existing deployments using those settings to the enterprise entry point. OAuth
authentication does not replace vault decryption or unlock behavior.

## Directory provisioning

When upgrading to 4.4.1 with `PL_PROVISIONING_BACKEND=directory`, set
`PL_PROVISIONING_DIRECTORY_TRUSTED_ORG_IDS` before restarting the server. Use a
comma-separated list of organization IDs. Each ID is the last path segment of
the organization's SCIM tenant URL.

Only list organizations whose SCIM administrators may manage **all accounts on
this server**, including suspending users and removing provisioning records for
accounts and their organizations. Other organizations can still synchronize
their own members and groups.

If the list is empty or unset, SCIM events leave existing account provisioning
unchanged. New accounts remain unprovisioned and subsequent directory
suspensions and deletions no longer revoke server access.

## Logging

Create an HTTP log source in Better Stack, then configure the loggers:

```dotenv
PL_LOGGING_BACKEND=std
PL_LOGGING_SECONDARY_BACKEND=betterstack
PL_LOGGING_BETTER_STACK_HOST=<ingest hostname>
PL_LOGGING_BETTER_STACK_TOKEN=<source token>
```

The primary logger keeps full error messages and stack traces in the local
container logs. Better Stack receives the kind, Padloc error code, and
recognized API method for reportable request errors and uncaught exceptions. The
existing `PL_SERVER_REPORT_ERRORS` email setting is independent.

## Docker

Build from the repository root so the image can include the community packages:

```sh
docker build -f enterprise/Dockerfile-server -t padloc/server-enterprise .
docker run --rm -p 3000:3000 -p 5000:5000 padloc/server-enterprise
```

Pass the existing environment configuration and persistent storage mounts when
switching an existing deployment. The community `Dockerfile-server` excludes
enterprise source and dependencies; `enterprise/Dockerfile-server` adds only the
enterprise server workspace, without the admin portal.

## Interfaces and licensing

Community code defines the wire models and service interfaces. Enterprise code
implements them and supplies services to the reusable community runtime. The
community runtime never imports this workspace. Tests cover configuration
isolation, composition, directory synchronization, and audit storage.

The [Padloc Enterprise Source License](../../../LICENSE-ENTERPRISE.txt) covers
the enterprise server code. The Docker image includes the enterprise and
community licenses.
