# Technical Docs

Technical details for `cf-hysteria-realm`.

## Architecture

This is a Cloudflare Workers + Durable Object implementation of the Hysteria Realm rendezvous API. It intentionally supports one configured realm per deployment. Deploy another Worker instance when you need another realm.

The Worker only coordinates rendezvous and UDP hole punching metadata. It does not proxy or relay Hysteria traffic.

The Durable Object is configured with a SQLite-backed class via `new_sqlite_classes`.

## API

The Worker keeps the same path shape as `hysteria-realm-server`. `{id}` must match the configured `REALM_ID`.

- `POST /v1/{id}`
- `GET /v1/{id}/events`
- `POST /v1/{id}/heartbeat`
- `DELETE /v1/{id}`
- `POST /v1/{id}/connect`
- `POST /v1/{id}/connects/{nonce}`

Responses with bodies are JSON. Errors use this shape:

```json
{
  "error": "bad_request",
  "message": "invalid json"
}
```

## Authentication

There are two bearer tokens:

| Token | Used by |
| --- | --- |
| `REALM_TOKEN` | `POST /v1/{id}` and `POST /v1/{id}/connect` |
| `session_id` returned by registration | `GET /events`, `POST /heartbeat`, `DELETE /v1/{id}`, and `POST /connects/{nonce}` |

Send tokens with:

```http
Authorization: Bearer <token>
```

## Requests

Register the server:

```http
POST /v1/{id}
Authorization: Bearer <REALM_TOKEN>
Content-Type: application/json
```

```json
{
  "addresses": ["203.0.113.10:4433"]
}
```

Success:

```json
{
  "session_id": "generated-session-token",
  "ttl": 60
}
```

Heartbeat refreshes the current session. It may also replace cached server addresses:

```json
{
  "addresses": ["203.0.113.11:4433"]
}
```

Client connect requests require a nonce and obfs value:

```json
{
  "addresses": ["198.51.100.20:4433"],
  "nonce": "00112233445566778899aabbccddeeff",
  "obfs": "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
}
```

The Worker sends a `punch` event to the server event stream. The server can answer with:

```http
POST /v1/{id}/connects/{nonce}
Authorization: Bearer <session_id>
Content-Type: application/json
```

```json
{
  "addresses": ["198.51.100.1:9999"]
}
```

If no connect response arrives within 10 seconds, the connect request falls back to the last cached server addresses.

## Configuration

Set these values in Cloudflare Worker settings (Worker Settings → Variables and Secrets) or with Wrangler. `wrangler.jsonc` intentionally does not declare them, so deployments preserve dashboard settings via `keep_vars: true`. The deploy script `scripts/deploy.mjs` generates missing `REALM_ID` and `REALM_TOKEN` values on the first deploy, stores both as plain-text variables, and prints them once in the deploy output:

| Name | Required | Description |
| --- | --- | --- |
| `REALM_ID` | Yes | The only realm ID this deployment accepts. Generated randomly on first deploy if missing. |
| `REALM_TOKEN` | Yes | Shared bearer token used for registration and client connect requests. Generated randomly on first deploy if missing and stored as a plain-text variable. |
| `REALM_NAME_PATTERN` | No | JavaScript regular expression that the realm ID in the path must match. Defaults to `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`. An invalid regex is a deployment error and makes requests return `500 internal_error`. |
| `DEBUG` | No | Set to `true` for debug logs. Defaults to `false`. |

If `REALM_ID` is empty, every request returns `500 internal_error`; if `REALM_TOKEN` is empty, requests targeting the configured realm return `500 internal_error`. Use `pnpm run deploy` (or `npm run deploy`) instead of bare `wrangler deploy` so the bootstrap script runs. If `REALM_TOKEN` or `REALM_ID` already exists as a Secret, the deploy script reuses it as-is and does not overwrite it; delete the Secret in the dashboard and redeploy if you want it stored as a plain-text variable. `REALM_TOKEN` is intentionally stored as a plain-text variable so it can be viewed and edited in the dashboard; it is visible to anyone with Worker read access and is printed once in the first deploy log. Rotating it only affects new register/connect requests; restart or re-register the realm server to invalidate the existing session.

Address values must be IP address and port strings. IPv4 uses `host:port`; IPv6 uses `[host]:port`. Domain names are not accepted.

JSON request bodies are limited to 4 KiB. Oversized requests are rejected with `400 bad_request` (`request body too large`); the `Content-Length` header is checked before the body is buffered.

## Local Development

```bash
pnpm install
pnpm run dev
```

For local development, create `.dev.vars`:

```text
REALM_TOKEN=your-secret-token
REALM_ID=example
DEBUG=true
```

## Manual Deploy

```bash
pnpm run deploy
```

`pnpm run deploy` runs `scripts/deploy.mjs`, which checks the existing deployment for `REALM_ID` and `REALM_TOKEN` plain-text bindings or Secrets, generates any missing values as plain-text variables, runs `wrangler deploy` with the generated variables, and prints the generated values once. Subsequent deployments reuse existing values and keep dashboard edits. Set optional `DEBUG` in the Cloudflare dashboard (or `.dev.vars` for local development).

For an existing Cloudflare Workers Builds project, set **Settings → Build → Deploy command** once to `pnpm run deploy` (or `npm run deploy`); leave Build command blank and the root directory as `/`. Workers Builds stores this command in the project's build configuration rather than in `wrangler.jsonc` or `package.json`, so an already connected project will keep its previous `npx wrangler deploy` until you change it in the dashboard or via the Builds API. New Deploy to Cloudflare deployments pre-populate the deploy command from `package.json`'s `deploy` script.

## Test

```bash
pnpm run typecheck
pnpm run test
```

## Runtime Notes

- Only one server session can be active. A new successful registration replaces the previous session and cancels in-flight connect attempts.
- Session TTL is 60 seconds.
- `/connect` waits up to 10 seconds for `/connects/{nonce}` before returning cached server addresses.
- The event stream sends `punch` events and periodic keepalive comments.
- Sessions and SSE streams are runtime state. If the Durable Object restarts, clients should register and reconnect again.
- One deployment supports one realm. Use multiple deployments or routes for multiple realms.
- A 24/7 `/events` SSE stream keeps the Durable Object active continuously. On the Workers Free plan this consumes roughly 10,800 of the 13,000 GB-s daily Durable Objects duration quota (about 83% per account), so avoid running other Durable Objects on the same account.
- `REALM_TOKEN` is stored as a plain-text variable by the deploy script; anyone with Worker read access can view it, and it is printed once in the first deploy log. Rotating it requires restarting or re-registering the realm server to invalidate the old session.
