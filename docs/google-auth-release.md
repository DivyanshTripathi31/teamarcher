# Google authentication release guide

This guide describes the local implementation only. It does not activate
Google sign-in on any deployed Archer environment.

## Account model

Archer verifies a Google Identity Services ID token on the backend with the
configured Google Web Client ID as its audience. Google’s verified `sub` is
the only external identity key. A verified email is optional audit metadata;
it is never used to find, merge, or privilege an Archer account.

- An existing `external_identities` Google record signs into its same Archer
  account.
- A record in `privileged_google_identities` maps one explicitly provisioned
  Google subject to one existing `ADMIN` or `INSTRUCTOR` account.
- Any other verified subject creates one passwordless `USER` account when
  public registration is enabled.

The `20261129_05_google_access_model` migration enforces one Google identity
per Archer account with a partial unique index, while the existing provider /
issuer / subject unique constraint prevents one Google identity from belonging
to multiple Archer accounts.

## Required configuration

Set these values deliberately in the relevant backend runtime environment:

```dotenv
GOOGLE_AUTH_ENABLED=true
GOOGLE_WEB_CLIENT_ID=<Google web client ID>
GOOGLE_PUBLIC_REGISTRATION_ENABLED=true
PUBLIC_USER_ANALYSIS_ENABLED=true
```

The frontend build needs public, non-secret values only:

```dotenv
VITE_API_BASE_URL=/api
VITE_GOOGLE_AUTH_ENABLED=true
VITE_GOOGLE_WEB_CLIENT_ID=<same Google web client ID>
```

`GOOGLE_WEB_CLIENT_ID` is an OAuth audience, not a secret. Never place an
OAuth client secret, database URL, JWT secret, or Google token in Vite
configuration. Keep `GOOGLE_AUTH_LOCAL_DIAGNOSTIC_LOGGING=false` outside
local development.

## Google Cloud Console owner steps

Create or use a **Web application** OAuth client and add exact authorized
JavaScript origins for each browser-facing frontend, for example:

- `http://localhost:5173` for local Vite development
- `https://teamarcher.in` for production

This implementation uses Google Identity Services ID tokens, not a
server-side authorization-code callback. No redirect URI, client secret,
PKCE configuration, or account-linking callback is required for this flow.

## Database migration and preflight

Before a production migration, an administrator must review whether any user
already owns multiple `provider = 'google'` external identities. The migration
stops safely if it finds one; it never deletes or chooses between old records.
Resolve every such record through a reviewed administrative data process, then
run the normal Alembic release command:

```bash
cd backend
alembic upgrade head
```

Do not run this command against production as part of local development.

## Provision the five privileged identities

After independently confirming each person’s stable Google `sub`, run the
following command once for each of the four existing administrators and the
one existing instructor:

```bash
cd backend
python scripts/provision_privileged_google_identity.py
```

It prompts for an existing Archer username, the Google subject through a
hidden prompt, and `ADMIN` or `INSTRUCTOR`. It verifies that the selected
Archer account already has that role and refuses all conflicts. It is
idempotent for the same mapping. It does not accept email addresses and is not
reachable through an HTTP endpoint.

If a would-be privileged Google identity already registered as a normal user,
the command stops rather than silently merging records. Resolve that situation
through a reviewed administrator-controlled account migration before trying
again.

## Rollout and rollback

1. Take a database backup and resolve the migration preflight conflicts.
2. Apply the Alembic migration.
3. Provision the five mappings with the command above.
4. Build the frontend with the matching public Google client ID and enable the
   four feature flags deliberately.
5. Test one ordinary USER, one ADMIN, and the INSTRUCTOR account before broad
   release. Confirm USER analysis limits and privileged endpoint denials.

For a quick rollback, rebuild the frontend with
`VITE_GOOGLE_AUTH_ENABLED=false` and set backend
`GOOGLE_AUTH_ENABLED=false`. Existing username/password login, JWT sessions,
roles, uploads, and analysis remain unchanged. Leave the migration and
identity records in place; do not downgrade or delete identity data as a
rollback shortcut.
