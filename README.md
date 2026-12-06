# worker-cms-plugin-dms

Documents is a 0xCMS plugin for attaching versioned documents to content. The first implementation provides the CMS-backed document catalogue. Each `dms_document` page owns a stable UUID and a display title. Multiple content pages can hold the same UUID in `lect._pointers["dms_document"]`.

The repository decision is pending. Choose SharePoint Online when staff already manage the library in Microsoft 365, or native D1/R2 when 0xCMS will operate the repository. Provider-backed registration, file access, and revision history follow that decision. [Implementation plan](IMPLEMENTATION_PLAN.md)

## Local setup

1. Run `npm ci` and `npm run dev`. Wrangler serves the Worker on port 8796 with local `TENANTS` KV.
2. In a local CMS with Plugins enabled, register `http://localhost:8796`, approve trusted UI and the owned `dms_document` page type, then connect and enable the plugin. Use the local CMS origin that the Plugin API advertises during enrollment.
3. Grant staff `plugin:access` and `dms:browse` to show Documents in the sidebar. The Worker also declares `dms:register` and `dms:manage-repository` for the provider phase.
4. Create a fixture via the native CMS editor at `/admin/pages/new?page_type=dms_document`. It appears in Documents with its title and UUID. Use an internal CMS profile with publishing disabled when fixture titles must stay private.

For a deployed Worker, provision a dedicated `TENANTS` namespace and replace the local placeholder in `wrangler.toml`. The SDK's `npm run kv:setup` writes this binding for the selected Cloudflare account. The Worker uses Wrangler's asset binding for its Liquid views. [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)

## UUID attachment contract

The stock `*dms_document` picker searches by page type, but saves and resolves numeric IDs. As a local fixture, use a blueprint entry of `*dms_document:text` and paste the UUID from Documents. The native editor saves the pointer as a string. Clearing one page's pointer leaves other pages and the document record intact.

The host change should add an opt-in UUID mode to the generic page-reference field, such as `*dms_document:page/uuid`. Add `uuid` to typed page search results and support exact resolution by page type and `uuid`, keeping the existing numeric response fields and numeric lookup. In UUID mode, the shared picker writes the returned UUID to its hidden input and resolves its label by UUID on load and when restoring editor state. Require a valid UUID for an exact lookup so an unknown or malformed selection cannot resolve to an unrelated page. The editor already persists string pointers. Existing `page/basic` fields should continue using numeric IDs. The host acceptance test should cover selecting, saving, reopening, and clearing the field on one of two referring pages.

Keep provider locators, credentials, and revisions in tenant-scoped private storage. The document catalogue requests only titles and UUIDs. Its publish projection excludes custom lect fields. On a publish-enabled CMS, an editor can still publish ordinary page metadata such as the title.

## Checks

```sh
npm run typecheck
npm test
npm exec -- wrangler deploy --dry-run
```

Run `npm run test:host` with dependencies installed in the sibling `../cms` checkout. The test builds an isolated copy of the host, exercises the Documents proxy and the typed lookup, then saves the same UUID on two pages and clears one reference.

## Self-host next to the CMS (workerd)

For a self-hosted CMS, running the plugin on the same server removes the
internet round trip on every `/__cms/*` call. [`scripts/build-workerd.mjs`](scripts/build-workerd.mjs)
bundles the worker and writes a standalone `config.capnp` from
[`wrangler.selfhost.toml`](wrangler.selfhost.toml) (Node and Miniflare run only
while building; add `--no-bundle` to reuse the last bundle), and
[`scripts/workerd.sh`](scripts/workerd.sh) keeps plain workerd running.

```bash
npm ci
npm run selfhost:build   # bundle + write config.capnp (private, gitignored)
npm run selfhost         # serve on 127.0.0.1:8796, cron socket on 127.0.0.1:8797
```

`HOST`, `PORT` and `CRON_PORT` go in `.env`; secrets (any plugin secrets) in `.dev.vars`.
Regenerate with `npm run selfhost:build` after any code, config or secret change,
then restart (or `kill -USR2` the script to restart workerd in place). Local
state lives in `.wrangler/state/v3`; back it up.

1. **Reach the plugin from the CMS.** Register it in Admin → Plugins as
   `http://localhost:8796` (and add `localhost:8796=host.docker.internal:8796`
   to the CMS's `LOCAL_PLUGIN_ROUTES`, with `HOST=172.17.0.1` in `.env`), or
   serve it behind HTTPS on a public hostname.
2. **Move the tenant record.** If this plugin was previously enrolled on Cloudflare, copy its record with workerd stopped (or re-enroll from the CMS):

   ```bash
   # where Cloudflare credentials are available, using wrangler.toml:
   npx wrangler kv key get --remote --binding TENANTS "tenant:https://cms.example.com" > tenant.json
   # on the server:
   npx wrangler kv key put --local -c wrangler.selfhost.toml --binding TENANTS \
     "tenant:https://cms.example.com" "$(cat tenant.json)" && rm tenant.json
   ```
3. **Call the CMS directly.** Put the CMS's public origin and its local
   listening address in `.env`, then regenerate:

   ```bash
   CMS_ORIGIN=https://cms.example.com
   CMS_LOCAL_ADDRESS=127.0.0.1:8787
   ```

   Calls to that origin then go straight to the local port with
   `CF-Connecting-IP: 127.0.0.1`.
4. **Keep it running**, for example with systemd:

   ```ini
   [Service]
   WorkingDirectory=/var/www/worker-cms-plugins/dms
   EnvironmentFile=/var/www/worker-cms-plugins/dms/.env
   Environment=CRON_SECONDS=0
   ExecStart=/var/www/worker-cms-plugins/dms/scripts/workerd.sh
   Restart=always
   ```

Differences from Cloudflare:

- **No `[observability]`**: Cloudflare observability traces are omitted.
- **Outbound fetches reach public addresses only**, apart from the `CMS_LOCAL_ADDRESS` route.
