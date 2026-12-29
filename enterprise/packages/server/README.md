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

Set `PL_DIRECTORY_SCIM_URL` to the public SCIM base URL, including any path
prefix. The SCIM listener expects that prefix on incoming requests and Padloc
appends the Space ID to this URL for new connections. Existing connections
retain their saved tenant URLs.

Only `PL_PROVISIONING_BACKEND=basic` is available in the community server. The
enterprise server also accepts `api`, `stripe`, `directory`, and `oauth`:

-   `api` requires `PL_PROVISIONING_API_API_KEY`; its authenticated provisioning
    endpoint uses `PL_PROVISIONING_API_PORT` (default `4000`).
-   `stripe` uses `PL_PROVISIONING_STRIPE_*` configuration, including
    `SECRET_KEY` and `PUBLIC_KEY`; its billing/webhook endpoint uses `PORT`
    (default `4000`). Normal startup loads plans from the configured Stripe
    account. Billing updates sync automatically and through Stripe webhooks.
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

## Directory storage and upgrades

Upgrade the server before updating clients. Updated clients omit directory
settings from Space edits, which older servers can interpret as disabling sync.

Before upgrading, back up the database and stop older server instances sharing
it. Use Enterprise to upgrade a database with active directory sync. The shared
migration moves existing SCIM credentials and preferences into `directoryconfig`
and users and groups into `directorydata`, both keyed by Space ID. It runs
before listeners start and can resume after interruption. Dry runs skip the
migration. Existing tenant URLs, tokens and resource IDs remain valid. Restoring
an older server requires the matching pre-upgrade database backup.

The first startup also assigns a UUID to each existing Space membership and
group, including those in Spaces without directory sync. These IDs are
independent of SCIM resource IDs. Vault access and member signatures continue to
use Padloc account IDs.

Only the active Space owner can manage directory sync. Enterprise advertises
`directorySync` only when a provider is configured. Issuing or viewing tokens
requires the SCIM provider. Rotating the token invalidates the old one
immediately. Update the identity provider with the replacement token.

### Switching to Community

Community always checks for saved connections. Until the settings migration
finishes, it also checks for SCIM settings on legacy Spaces. Both normal startup
and a dry run fail if any connection is active, even when both sync scopes are
off.

1.  In Enterprise, have the owner of each connected Space turn off **Enable
    Directory Sync** in Space settings. If the provider is unavailable, start
    Enterprise with `PL_DIRECTORY_PROVIDERS=` (an empty value). Owners can still
    view recent activity and disconnect without starting a SCIM listener.
2.  Stop all Enterprise instances using the database. Remove Enterprise-only
    settings, including `PL_DIRECTORY_PROVIDERS`.
3.  Run `npm run server:start-dry` against the same database to check readiness,
    then start Community. Avoid running both editions against the same database.

Disabling sync revokes the token and refreshes the Space revision on member
accounts in one transaction. The roster, identity links and activity remain
available for reconnection. Members who were suspended when sync was disabled
stay suspended until an owner reviews their access. Deleting a Space in either
edition removes its saved directory data.

### Membership and recovery

A Space has one directory connection. The SCIM adapter supplies stable resource
IDs and translates requests into directory changes. Local IDs and confirmed
account IDs keep bindings intact through renames. The server owns these
bindings. Before applying a directory change, Enterprise resolves them against
the current Space IDs, including edits made in Community. Enabling a scope
reapplies its saved roster and preserves local vault grants. A local replacement
created after unlinking does not inherit the old binding.

Deactivating a user suspends their Space membership and cancels pending
invitations. Reactivation only reverses a directory suspension. Local
suspensions and identity checks still apply. The owner must transfer ownership
before being deactivated or removed. Instance-wide account provisioning requires
the directory provisioning backend and an explicit
`PL_PROVISIONING_DIRECTORY_TRUSTED_ORG_IDS` allowlist.

Use PostgreSQL or a
[MongoDB replica set or sharded cluster](../../../packages/server/README.md#data-storage)
for multiple server processes. LevelDB supports a single writer process.

A polling adapter can pass a normalized snapshot to `DirectorySync.reconcile`.
Mark it complete only after every page has been collected and validated. Only
complete snapshots remove missing entries. Activity distinguishes a successful
change from an attempted update and a completed poll. SCIM is push-only, so it
cannot report when the remote directory was last polled.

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

Community code defines the wire models and server extension points. Enterprise
supplies the controller that enforces directory rules and resolves Space
revisions for account responses. The community runtime never imports this
workspace. Tests cover configuration isolation, composition, directory
synchronization, and audit storage.

Provisioners return account and Space policies. Use `Server.getProvisioning()`
in request handlers to apply the running server's capabilities to those
policies. Declare optional features in `requiredCapabilities` in
[`provisioning.ts`](../../../packages/core/src/provisioning.ts) and register
their capabilities when initializing the corresponding services. A missing
capability hides and disables the feature without changing the saved plan.

The [Padloc Enterprise Source License](../../../LICENSE-ENTERPRISE.txt) covers
the enterprise server code. The Docker image includes the enterprise and
community licenses.
