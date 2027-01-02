# cf-hysteria-realm

Single-realm Cloudflare Workers rendezvous server for Hysteria Realms.

[中文说明](README.zh-CN.md) | [Technical docs](docs/technical.md)

This project deploys a lightweight Hysteria Realm rendezvous API on Cloudflare Workers. It coordinates rendezvous and UDP hole punching metadata only. 

Each deployment accepts one configured realm. Deploy another Worker instance if you need another realm.

Cloudflare's Durable Objects free quota per account is only enough to support one Worker deployment.

## Deploy

Click the button below to deploy this Worker with Cloudflare:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/dev4u/cf-realm)

The deploy page will clone the repository, create the Worker, ask for the required bindings/secrets, and deploy to `workers.dev`.

## Configuration

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `REALM_ID` | Variable | Yes | The only realm ID accepted by this Worker. |
| `REALM_TOKEN` | Variable | Yes | Shared token used by your Hysteria realm server and clients. |
| `DEBUG` | Variable | No | Keep `false` for normal use. Set `true` only while troubleshooting. |

`wrangler.jsonc` intentionally does not declare these values, so deployments keep the settings configured in the Cloudflare dashboard. Deploy with `pnpm run deploy` (or `npm run deploy`): on the first deploy, `scripts/deploy.mjs` generates random `REALM_ID` and `REALM_TOKEN` values if they are missing, stores both as plain-text variables, and prints the generated values once in the deploy output. Afterwards, view or edit them under Worker Settings → Variables and Secrets. For local development use `.dev.vars`; add optional `DEBUG=true` there or in the dashboard when troubleshooting.

When using Cloudflare Workers Builds, open **Settings → Build** and set **Deploy command** once to `pnpm run deploy` (or `npm run deploy`) so the bootstrap script runs; **Build command** can stay blank and the root directory is `/`. This setting belongs to the Workers Builds project and is not read from `wrangler.jsonc` or `package.json` for an already connected project, so it must be changed in the Cloudflare dashboard once (or via the Builds API). New Deploy to Cloudflare deployments pre-populate the command from the `package.json` deploy script. If `REALM_TOKEN` or `REALM_ID` already exists as a Secret, the deploy script reuses it as-is; delete the Secret in the dashboard and redeploy if you want it stored as a plain-text variable. The Worker returns `500 internal_error` with a clear message when `REALM_ID` or `REALM_TOKEN` is missing.

## Notes

- One Worker deployment supports one realm.
- The Worker requires Durable Objects, which are already configured in `wrangler.jsonc`.
- Copying only `src/index.ts` into the online editor is not enough unless you also recreate the Durable Object binding and migration.
- A 24/7 `/events` SSE stream keeps the Durable Object active and consumes about 83% of the Workers Free daily Durable Objects duration quota per account; avoid running other Durable Objects on the same account.
- `REALM_TOKEN` is stored as a plain-text variable by the deploy script and is visible to anyone with Worker read access; it is printed once in the first deploy log. Rotating it requires restarting or re-registering the realm server to invalidate the old session.
- API behavior, local development, and runtime details are in [docs/technical.md](docs/technical.md).

## License

MIT
