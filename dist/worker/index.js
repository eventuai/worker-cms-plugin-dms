var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// node_modules/@lionrockjs/worker-cms-plugin/src/tenants.ts
var TENANT_KEY_PREFIX = "tenant:";
var CACHE_TTL_MS = 6e4;
var MAX_TENANT_CONFIG_BODY_BYTES = 512 * 1024;
var MAX_TENANT_CONFIG_VALUE_BYTES = 256 * 1024;
var TENANT_VAR_NAME = /^[A-Z][A-Z0-9_]{0,127}$/;
var RESERVED_TENANT_VARS = /* @__PURE__ */ new Set([
  "CMS_URL",
  "PLUGIN_SECRET",
  "SIGN_KEY",
  "PUBLIC_BASE_URL",
  "CMS_TENANT_ID",
  "CMS_TENANT_REF",
  "CMS_TENANT_LEGACY",
  "TENANTS"
]);
var tenantCache = null;
function envFingerprint(env) {
  return [env.CMS_URL ?? "", env.PLUGIN_SECRET ?? "", env.SIGN_KEY ?? "", env.PUBLIC_BASE_URL ?? ""].join("\0");
}
__name(envFingerprint, "envFingerprint");
function clearTenantCache() {
  tenantCache = null;
}
__name(clearTenantCache, "clearTenantCache");
async function tenantRef(id) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 16);
}
__name(tenantRef, "tenantRef");
async function resolveTenant(config, fallbackId, legacy = false) {
  const id = (config.id ?? fallbackId).trim().replace(/\/+$/, "");
  const secret = config.secret ?? "";
  if (!id || !secret) return null;
  return {
    id,
    cmsUrl: (config.cmsUrl ?? id).replace(/\/+$/, ""),
    secret,
    signKey: config.signKey || secret,
    publicBaseUrl: config.publicBaseUrl,
    vars: config.vars ?? {},
    ref: await tenantRef(id),
    ...legacy ? { legacy } : {}
  };
}
__name(resolveTenant, "resolveTenant");
function envFallbackConfig(env) {
  if (!env.PLUGIN_SECRET) return null;
  let origin = "";
  if (env.CMS_URL) {
    try {
      origin = new URL(env.CMS_URL).origin;
    } catch {
      origin = "";
    }
  }
  return {
    id: origin || "legacy",
    cmsUrl: env.CMS_URL ?? "",
    secret: env.PLUGIN_SECRET,
    signKey: env.SIGN_KEY,
    publicBaseUrl: env.PUBLIC_BASE_URL
  };
}
__name(envFallbackConfig, "envFallbackConfig");
async function loadRegistry(env) {
  const fingerprint = envFingerprint(env);
  if (tenantCache && tenantCache.expires > Date.now() && tenantCache.fingerprint === fingerprint && tenantCache.kv === env.TENANTS) {
    return tenantCache;
  }
  const byId = /* @__PURE__ */ new Map();
  const fallback = envFallbackConfig(env);
  if (fallback) {
    const tenant = await resolveTenant(fallback, fallback.id ?? "", true);
    if (tenant) byId.set(tenant.id, tenant);
  }
  if (env.TENANTS) {
    let cursor;
    do {
      const page = await env.TENANTS.list({ prefix: TENANT_KEY_PREFIX, cursor });
      for (const key of page.keys) {
        const raw = await env.TENANTS.get(key.name, "json").catch(() => null);
        if (!raw || typeof raw !== "object") continue;
        const tenant = await resolveTenant(raw, key.name.slice(TENANT_KEY_PREFIX.length));
        if (tenant) byId.set(tenant.id, tenant);
      }
      cursor = page.list_complete ? void 0 : page.cursor;
    } while (cursor);
  }
  const all = [...byId.values()];
  const byRef = new Map(all.map((tenant) => [tenant.ref, tenant]));
  tenantCache = { fingerprint, kv: env.TENANTS, byId, byRef, all, expires: Date.now() + CACHE_TTL_MS };
  return tenantCache;
}
__name(loadRegistry, "loadRegistry");
async function tenantById(env, id) {
  return (await loadRegistry(env)).byId.get(id.trim().replace(/\/+$/, "")) ?? null;
}
__name(tenantById, "tenantById");
async function soleTenant(env) {
  const { all } = await loadRegistry(env);
  return all.length === 1 ? all[0] : null;
}
__name(soleTenant, "soleTenant");
function timingSafeEqualStr(a, b) {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) diff |= aBytes[i] ^ bBytes[i];
  return diff === 0;
}
__name(timingSafeEqualStr, "timingSafeEqualStr");
async function requireTenant(request, env) {
  const { all } = await loadRegistry(env);
  if (all.length === 0) {
    return new Response("server misconfigured", { status: 500, headers: { "cache-control": "no-store" } });
  }
  const claimed = (request.headers.get("x-cms-tenant") ?? "").trim();
  const tenant = claimed ? await tenantById(env, claimed) : await soleTenant(env);
  const presented = request.headers.get("x-plugin-secret") ?? "";
  if (!tenant || !presented || !timingSafeEqualStr(presented, tenant.secret)) {
    if (claimed) console.warn(`[cms-plugin] tenant auth failed for claimed tenant ${claimed}`);
    return new Response("forbidden", { status: 403, headers: { "cache-control": "no-store" } });
  }
  return tenant;
}
__name(requireTenant, "requireTenant");
function tenantClientEnv(env, tenant) {
  const overlay = {
    CMS_URL: tenant.cmsUrl,
    PLUGIN_SECRET: tenant.secret,
    SIGN_KEY: tenant.signKey,
    CMS_TENANT_ID: tenant.id,
    CMS_TENANT_REF: tenant.ref,
    ...tenant.legacy ? { CMS_TENANT_LEGACY: "1" } : {}
  };
  const publicBaseUrl = tenant.publicBaseUrl ?? env.PUBLIC_BASE_URL;
  return {
    ...env,
    ...overlay,
    ...publicBaseUrl ? { PUBLIC_BASE_URL: publicBaseUrl } : {},
    ...tenant.vars
  };
}
__name(tenantClientEnv, "tenantClientEnv");
var DEFAULT_MAX_TENANTS = 100;
var CLAIM_PATH = "/__cms/tenant/claim";
var MAX_ENROLL_BODY_BYTES = 4096;
var MAX_REQUESTED_TENANT_VARS = 64;
var TICKET_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
var ENROLL_WINDOW_MS = 6e4;
var ENROLL_MAX_PER_WINDOW = 30;
var enrollWindow = { start: 0, count: 0 };
function enrollThrottled() {
  const now = Date.now();
  if (now - enrollWindow.start > ENROLL_WINDOW_MS) enrollWindow = { start: now, count: 0 };
  enrollWindow.count += 1;
  return enrollWindow.count > ENROLL_MAX_PER_WINDOW;
}
__name(enrollThrottled, "enrollThrottled");
function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) return true;
  if (host === "::1" || host === "0.0.0.0") return true;
  if (/^::ffff:(?:7f[0-9a-f]{2}|a[0-9a-f]{2}|a9fe|c0a8|ac1[0-9a-f]|64[4-7][0-9a-f]):[0-9a-f]{1,4}$/i.test(host)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true;
  const parts = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (parts) {
    const a = Number(parts[1]);
    const b = Number(parts[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}
__name(isPrivateHost, "isPrivateHost");
function enrollOrigin(raw) {
  if (typeof raw !== "string" || raw.length > 512) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol === "http:") {
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" ? url.origin : null;
  }
  if (url.protocol !== "https:") return null;
  if (isPrivateHost(url.hostname)) return null;
  return url.origin;
}
__name(enrollOrigin, "enrollOrigin");
function enrollError(code, status) {
  return Response.json({ ok: false, error: code }, { status, headers: { "cache-control": "no-store" } });
}
__name(enrollError, "enrollError");
function allowedOrigins(env, options) {
  const configured = options.allowOrigins ?? (env.TENANT_ENROLL_ORIGINS ?? "").split(",");
  return configured.map((value) => enrollOrigin(value) ?? "").filter(Boolean);
}
__name(allowedOrigins, "allowedOrigins");
async function readJsonBody(request, limit = MAX_ENROLL_BODY_BYTES) {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel("json body too large");
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
__name(readJsonBody, "readJsonBody");
async function storedTenant(env, id) {
  if (!env.TENANTS) return null;
  const raw = await env.TENANTS.get(`${TENANT_KEY_PREFIX}${id}`, "json").catch(() => null);
  return raw && typeof raw === "object" ? raw : null;
}
__name(storedTenant, "storedTenant");
async function putTenant(env, config) {
  if (!env.TENANTS) throw new Error("TENANTS KV namespace is not bound");
  const id = config.id.trim().replace(/\/+$/, "");
  if (!id || !config.secret) throw new Error("a tenant needs an id and a secret");
  await env.TENANTS.put(`${TENANT_KEY_PREFIX}${id}`, JSON.stringify({ ...config, id }));
  clearTenantCache();
}
__name(putTenant, "putTenant");
async function deleteTenant(env, id) {
  if (!env.TENANTS) return;
  await env.TENANTS.delete(`${TENANT_KEY_PREFIX}${id.trim().replace(/\/+$/, "")}`);
  clearTenantCache();
}
__name(deleteTenant, "deleteTenant");
async function countTenantRecords(env) {
  if (!env.TENANTS) return 0;
  let cursor;
  let count = 0;
  do {
    const page = await env.TENANTS.list({ prefix: TENANT_KEY_PREFIX, cursor });
    count += page.keys.length;
    cursor = page.list_complete ? void 0 : page.cursor;
  } while (cursor);
  return count;
}
__name(countTenantRecords, "countTenantRecords");
function declaredTenantVars(env, names) {
  const vars = {};
  for (const name of names ?? []) {
    if (typeof name !== "string" || !TENANT_VAR_NAME.test(name) || RESERVED_TENANT_VARS.has(name)) continue;
    const value = env[name];
    if (typeof value === "string" && value.length > 0) vars[name] = value;
  }
  return vars;
}
__name(declaredTenantVars, "declaredTenantVars");
function existingTenantVars(config) {
  if (!config?.vars || typeof config.vars !== "object" || Array.isArray(config.vars)) return {};
  return Object.fromEntries(
    Object.entries(config.vars).filter((entry) => typeof entry[1] === "string")
  );
}
__name(existingTenantVars, "existingTenantVars");
function requestedTenantVars(body) {
  const names = [
    ...Array.isArray(body.tenant_vars) ? body.tenant_vars : [],
    ...Array.isArray(body.tenantVars) ? body.tenantVars : []
  ];
  return names.filter((name) => typeof name === "string").slice(0, MAX_REQUESTED_TENANT_VARS);
}
__name(requestedTenantVars, "requestedTenantVars");
async function claimTicket(origin, ticket, pluginId, options) {
  const doFetch = options.fetcher ?? globalThis.fetch;
  let response;
  try {
    response = await doFetch(`${origin}${CLAIM_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-plugin-id": pluginId },
      body: JSON.stringify({ ticket, plugin_id: pluginId }),
      // A redirect would let the named origin bounce the ticket somewhere the
      // plugin never vetted, so the claim must complete at the origin itself.
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 1e4)
    });
  } catch (error) {
    console.warn("[cms-plugin] tenant claim callback failed:", error);
    return null;
  }
  if (!response.ok) {
    console.warn(`[cms-plugin] tenant claim rejected by ${origin} (${response.status})`);
    return null;
  }
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== "object") return null;
  const secret = typeof body.secret === "string" ? body.secret : "";
  if (secret.length < 32) return null;
  const cmsUrl = typeof body.cms_url === "string" && body.cms_url ? body.cms_url : origin;
  let resolved;
  try {
    resolved = new URL(cmsUrl);
  } catch {
    return null;
  }
  if (resolved.origin !== origin) return null;
  if (typeof body.tenant === "string" && body.tenant && enrollOrigin(body.tenant) !== origin) return null;
  if (typeof body.plugin_id === "string" && body.plugin_id && body.plugin_id !== pluginId) return null;
  return { cmsUrl: resolved.href.replace(/\/+$/, ""), secret };
}
__name(claimTicket, "claimTicket");
async function handleTenantEnroll(request, env, options) {
  if (request.method !== "POST") return enrollError("method_not_allowed", 405);
  if (!env.TENANTS) return enrollError("enrollment_unavailable", 501);
  if (enrollThrottled()) return enrollError("rate_limited", 429);
  const body = await readJsonBody(request);
  if (!body) return enrollError("bad_request", 400);
  const origin = enrollOrigin(body.tenant);
  const ticket = typeof body.ticket === "string" ? body.ticket.trim() : "";
  const pluginId = typeof body.plugin_id === "string" ? body.plugin_id.trim() : "";
  if (!origin || !TICKET_PATTERN.test(ticket)) return enrollError("bad_request", 400);
  if (pluginId !== options.pluginId) return enrollError("enrollment_rejected", 403);
  const allowlist = allowedOrigins(env, options);
  if (allowlist.length && !allowlist.includes(origin)) {
    console.warn(`[cms-plugin] enrollment refused for non-allowlisted origin ${origin}`);
    return enrollError("enrollment_rejected", 403);
  }
  const claim = await claimTicket(origin, ticket, options.pluginId, options);
  if (!claim) return enrollError("enrollment_rejected", 403);
  const existing = await storedTenant(env, origin);
  if (existing && options.allowRotate === false) return enrollError("rotation_not_allowed", 409);
  if (!existing) {
    if (options.allowNew === false) return enrollError("new_tenants_not_allowed", 409);
    if (await countTenantRecords(env) >= (options.maxTenants ?? DEFAULT_MAX_TENANTS)) {
      return enrollError("tenant_limit_reached", 409);
    }
  }
  const vars = {
    ...declaredTenantVars(env, [
      ...options.tenantVars ?? [],
      ...requestedTenantVars(body)
    ]),
    ...existingTenantVars(existing)
  };
  await putTenant(env, {
    ...existing ?? {},
    id: origin,
    cmsUrl: claim.cmsUrl,
    secret: claim.secret,
    ...Object.keys(vars).length ? { vars } : {}
  });
  const ref = await tenantRef(origin);
  console.log(`[cms-plugin] tenant ${existing ? "rotated" : "enrolled"}: ${origin}`);
  return Response.json(
    { ok: true, tenant: origin, ref, rotated: !!existing },
    { headers: { "cache-control": "no-store" } }
  );
}
__name(handleTenantEnroll, "handleTenantEnroll");
async function handleTenantRevoke(request, env, _options) {
  if (request.method !== "POST") return enrollError("method_not_allowed", 405);
  const tenant = await requireTenant(request, env);
  if (tenant instanceof Response) return tenant;
  if (tenant.legacy) return enrollError("legacy_tenant", 409);
  await deleteTenant(env, tenant.id);
  console.log(`[cms-plugin] tenant revoked: ${tenant.id}`);
  return Response.json({ ok: true, tenant: tenant.id }, { headers: { "cache-control": "no-store" } });
}
__name(handleTenantRevoke, "handleTenantRevoke");

// node_modules/@lionrockjs/worker-cms-plugin/src/index.ts
var CmsApiError = class extends Error {
  constructor(status, code, method = "", path = "", detail) {
    const target = method && path ? ` ${method} ${path}` : "";
    super(`CMS API${target} ${status}: ${code}`);
    this.status = status;
    this.code = code;
    this.method = method;
    this.path = path;
    this.detail = detail;
    this.name = "CmsApiError";
  }
  status;
  code;
  method;
  path;
  detail;
  static {
    __name(this, "CmsApiError");
  }
};
var CmsNotConfiguredError = class extends Error {
  static {
    __name(this, "CmsNotConfiguredError");
  }
  constructor(message = "CMS_URL and PLUGIN_SECRET must be set for the plugin to reach the CMS") {
    super(message);
    this.name = "CmsNotConfiguredError";
  }
};
var CmsClient = class {
  static {
    __name(this, "CmsClient");
  }
  base;
  secret;
  pluginId;
  fetcher;
  constructor(init, pluginId = "") {
    const options = "pluginId" in init ? init : { cmsUrl: init.CMS_URL, pluginSecret: init.PLUGIN_SECRET, pluginId };
    if (!options.cmsUrl || !options.pluginSecret) throw new CmsNotConfiguredError();
    if (!options.pluginId) throw new CmsNotConfiguredError("A plugin id is required for the CMS client");
    this.base = options.cmsUrl.replace(/\/+$/, "");
    this.secret = options.pluginSecret;
    this.pluginId = options.pluginId;
    const fetcher = "fetcher" in options && options.fetcher ? options.fetcher : void 0;
    this.fetcher = fetcher ? (input, init2) => fetcher.call(globalThis, input, init2) : (input, init2) => globalThis.fetch(input, init2);
  }
  /** Builds one authenticated request to the host's plugin API. */
  fetchCms(method, path, { body, contentType, actingUserId } = {}) {
    return this.fetcher(`${this.base}/__cms${path}`, {
      method,
      headers: {
        "x-plugin-secret": this.secret,
        "x-plugin-id": this.pluginId,
        ...actingUserId !== void 0 && actingUserId !== null ? { "x-acting-user-id": String(actingUserId) } : {},
        ...contentType !== void 0 ? { "content-type": contentType } : {}
      },
      body
    });
  }
  call(method, path, body, actingUserId) {
    return this.fetchCms(method, path, {
      body: body !== void 0 ? JSON.stringify(body) : void 0,
      contentType: body !== void 0 ? "application/json" : void 0,
      actingUserId
    });
  }
  async checkedResponse(res, method, path) {
    if (!res.ok) {
      const failure = await res.text().then((text) => {
        if (!text) return { code: "error", detail: void 0 };
        try {
          const body = JSON.parse(text);
          const code = typeof body.error === "string" && body.error ? body.error : "error";
          return { code, detail: body };
        } catch {
          return { code: text.replace(/\s+/g, " ").trim().slice(0, 160) || "error", detail: void 0 };
        }
      }).catch(() => ({ code: "error", detail: void 0 }));
      throw new CmsApiError(res.status, failure.code, method, path, failure.detail);
    }
    return res;
  }
  async json(res, method, path) {
    return (await this.checkedResponse(res, method, path)).json();
  }
  /**
   * Authenticated feature-route transport. Optional feature decorators use
   * this method without needing access to the client's constructor or fields.
   */
  async request(method, path, options = {}) {
    return this.json(
      await this.call(method, path, options.body, options.actingUserId),
      method,
      path
    );
  }
  async list(pageType, opts = {}) {
    const params = new URLSearchParams({ page_type: pageType });
    if (opts.parentId != null) params.set("page_id", String(opts.parentId));
    if (opts.pointer) {
      params.set("pointer_key", opts.pointer.key);
      if ("values" in opts.pointer) {
        params.set("pointer_values", opts.pointer.values.map(String).join(","));
      } else {
        params.set("pointer_value", String(opts.pointer.value));
      }
    }
    if (opts.q) params.set("q", opts.q);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    if (opts.field) {
      params.set("field_key", opts.field.key);
      params.set("field_values", opts.field.values.join(","));
    }
    if (opts.range) {
      params.set("range_key", opts.range.key);
      if (opts.range.from != null) params.set("range_from", String(opts.range.from));
      if (opts.range.to != null) params.set("range_to", String(opts.range.to));
    }
    if (opts.ids?.length) params.set("ids", opts.ids.join(","));
    if (opts.slugs?.length) params.set("slugs", opts.slugs.join(","));
    if (opts.fields?.length) params.set("fields", opts.fields.join(","));
    if (opts.includeTags) params.set("include_tags", "1");
    if (opts.includeLiveStatus) params.set("include_live_status", "1");
    if (opts.count === false) params.set("count", "0");
    const path = `/pages?${params.toString()}`;
    return this.json(await this.call("GET", path), "GET", path);
  }
  async listMany(queries) {
    const path = "/pages/list-batch";
    return this.json(
      await this.call("POST", path, { queries }),
      "POST",
      path
    );
  }
  async get(id, opts = {}) {
    const path = `/pages/${id}${opts.includeLiveStatus ? "?include_live_status=1" : ""}`;
    const { page } = await this.json(await this.call("GET", path), "GET", path);
    return page;
  }
  async create(input) {
    const { page } = await this.json(await this.call("POST", "/pages", input), "POST", "/pages");
    return page;
  }
  async update(id, input) {
    const path = `/pages/${id}`;
    const { page } = await this.json(await this.call("PUT", path, input), "PUT", path);
    return page;
  }
  async remove(id) {
    const path = `/pages/${id}`;
    await this.json(await this.call("DELETE", path), "DELETE", path);
  }
  async batchCreate(pages) {
    return this.json(await this.call("POST", "/pages/batch", { pages }), "POST", "/pages/batch");
  }
  async batchRemove(ids, batchSize = 100) {
    for (let i = 0; i < ids.length; i += batchSize) {
      const chunk = ids.slice(i, i + batchSize);
      await this.json(await this.call("DELETE", "/pages/batch", { ids: chunk }), "DELETE", "/pages/batch");
    }
  }
  searchPages(query) {
    return this.request("POST", "/pages/search", { body: query });
  }
  batchUpdatePages(pages, actingUserId) {
    return this.request("PATCH", "/pages/batch", { body: { pages }, actingUserId });
  }
  duplicatePages(input, actingUserId) {
    return this.request("POST", "/pages/duplicate", { body: input, actingUserId });
  }
  deleteChildPages(input, actingUserId) {
    return this.request("DELETE", "/pages/children", { body: input, actingUserId });
  }
  /** Requires the host's publish feature. Inspect errors for per-page outcomes. */
  publishPages(ids, actingUserId) {
    return this.request("POST", "/pages/publish", { body: { ids }, actingUserId });
  }
  getContentMeta(types) {
    return this.request("GET", withQuery("/content-meta", { types: types?.join(",") }));
  }
  ensurePageTags(tags, actingUserId) {
    return this.request("POST", "/tags/ensure", { body: { tags }, actingUserId });
  }
  getLimits({ pageId, pointerValue } = {}) {
    return this.request("GET", withQuery("/limits", { page_id: pageId, pointer_value: pointerValue }));
  }
  /** Runs one bounded ingestion pass. Requires publishing and a submission hook. */
  ingestPublishedSubmissions() {
    return this.request("POST", "/ingest/submissions");
  }
  readSequence(key) {
    return this.request("GET", `/sequences/${encodeURIComponent(key)}`);
  }
  advanceSequence(key, actingUserId) {
    return this.request("POST", `/sequences/${encodeURIComponent(key)}/next`, { actingUserId });
  }
  listFiles(options = {}) {
    const { prefix, delimiter, limit, cursor } = options;
    return this.request("GET", withQuery("/files", { prefix, delimiter, limit, cursor }));
  }
  /** Returns the original response, including the download stream and metadata headers. */
  async downloadFile(key) {
    const path = withQuery("/files", { key });
    return this.checkedResponse(await this.fetchCms("GET", path), "GET", path);
  }
  /** Returns the metadata headers on the original bodyless response. */
  async headFile(key) {
    const path = withQuery("/files", { key });
    return this.checkedResponse(await this.fetchCms("HEAD", path), "HEAD", path);
  }
  /** Sends the supplied body directly and reads the host's JSON receipt. */
  async uploadFile(key, body, contentType) {
    const path = withQuery("/files", { key });
    return this.json(await this.fetchCms("PUT", path, { body, contentType }), "PUT", path);
  }
};
function withQuery(path, values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== void 0) params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
__name(withQuery, "withQuery");
function clientViewResponse(title, viewPath, data) {
  return Response.json(data, {
    headers: {
      "x-cms-chrome": "1",
      "x-cms-client-view": "1",
      "x-cms-view-path": viewPath,
      "x-cms-title": encodeURIComponent(title)
    }
  });
}
__name(clientViewResponse, "clientViewResponse");
async function serveViewAsset(views, assetPath, options = {}) {
  if (!assetPath.startsWith("/") || assetPath.includes("..")) return new Response("not found", { status: 404 });
  const fallbackAssetPath = options.bareLiquidSnippets && assetPath.endsWith(".liquid") && assetPath.indexOf("/", 1) === -1 ? `/snippets${assetPath}` : "";
  let response = await views.fetch(new URL(assetPath, "https://views.local"));
  if (!response.ok && fallbackAssetPath) {
    response = await views.fetch(new URL(fallbackAssetPath, "https://views.local"));
  }
  if (!response.ok) return new Response("not found", { status: 404 });
  const headers = new Headers(response.headers);
  if (assetPath.endsWith(".js")) {
    headers.set("content-type", "text/javascript; charset=utf-8");
  } else if (assetPath.endsWith(".json")) {
    headers.set("content-type", "application/json; charset=utf-8");
  } else if (assetPath.endsWith(".liquid")) {
    headers.set("content-type", "text/plain; charset=utf-8");
  }
  if (assetPath.startsWith("/assets/")) {
    headers.set("cache-control", options.assetsCacheControl ?? "public, max-age=86400");
  } else if (assetPath.endsWith(".json") || assetPath.endsWith(".liquid")) {
    headers.set("cache-control", options.templatesCacheControl ?? "no-store");
  } else {
    headers.set("cache-control", "no-store");
  }
  return new Response(response.body, { status: response.status, headers });
}
__name(serveViewAsset, "serveViewAsset");

// src/manifest.json
var manifest_default = {
  id: "dms",
  name: "Documents",
  version: "0.1.0",
  trustLevel: "trusted-ui",
  autoTenant: true,
  i18n: true,
  nav: [
    { label: "Documents", href: "documents", permissions: ["dms:browse"] }
  ],
  permissions: [
    { value: "dms:browse", label: "Documents: browse records" },
    { value: "dms:register", label: "Documents: register or upload documents" },
    { value: "dms:manage-repository", label: "Documents: manage the repository connection" }
  ],
  contentTypes: {
    blueprint: { dms_document: [] },
    publishLect: { dms_document: { keep: [] } }
  }
};

// src/index.ts
var PAGE_TYPE = "dms_document";
var PAGE_SIZE = 25;
var ADMIN_PREFIX = "/__plugin/admin";
var DOCUMENTS_PATH = "/admin/plugins/dms/documents";
var index_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/__plugin/tenants/enroll") {
      return handleTenantEnroll(request, env, { pluginId: manifest_default.id });
    }
    if (path === "/__plugin/tenants/revoke") {
      return handleTenantRevoke(request, env);
    }
    if (path === "/__plugin/manifest" && request.method === "GET") {
      return Response.json(env.CF_VERSION_METADATA ? { ...manifest_default, workerVersion: env.CF_VERSION_METADATA } : manifest_default);
    }
    if (path.startsWith("/__plugin/views/") && request.method === "GET") {
      return serveViewAsset(env.VIEWS, path.slice("/__plugin/views".length));
    }
    if (path !== ADMIN_PREFIX && !path.startsWith(ADMIN_PREFIX + "/")) {
      return new Response("Not found", { status: 404 });
    }
    const tenant = await requireTenant(request, env);
    if (tenant instanceof Response) return tenant;
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
    }
    const adminPath = path.slice(ADMIN_PREFIX.length);
    if (adminPath.startsWith("/views/")) {
      return serveViewAsset(env.VIEWS, adminPath.slice("/views".length));
    }
    if (adminPath !== "" && adminPath !== "/" && adminPath !== "/documents") {
      return new Response("Not found", { status: 404 });
    }
    if (!canBrowse(request)) {
      return new Response("Forbidden", { status: 403, headers: { "cache-control": "no-store" } });
    }
    return listDocuments(url, new CmsClient(tenantClientEnv(env, tenant), manifest_default.id));
  }
};
function canBrowse(request) {
  try {
    const user = JSON.parse(request.headers.get("x-cms-user") ?? "null");
    const id = user?.id;
    return (typeof id === "string" || typeof id === "number") && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id)) && Array.isArray(user.permissions) && user.permissions.includes("dms:browse");
  } catch {
    return false;
  }
}
__name(canBrowse, "canBrowse");
function listHref(query, page) {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  return params.size ? `${DOCUMENTS_PATH}?${params}` : DOCUMENTS_PATH;
}
__name(listHref, "listHref");
async function listDocuments(url, cms) {
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  const page = Number(url.searchParams.get("page") ?? "1");
  if (!Number.isSafeInteger(page) || page < 1 || page > Math.floor(Number.MAX_SAFE_INTEGER / PAGE_SIZE)) {
    return new Response("Invalid page number", { status: 400 });
  }
  const offset = (page - 1) * PAGE_SIZE;
  try {
    const { pages, total } = await cms.list(PAGE_TYPE, {
      q: query,
      limit: PAGE_SIZE,
      offset,
      fields: ["uuid", "name"]
    });
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > pageCount) {
      return new Response(null, { status: 302, headers: { Location: listHref(query, pageCount) } });
    }
    const response = clientViewResponse("Documents", "/templates/documents.json", {
      query,
      documents: pages.map(({ uuid, name }) => ({ uuid, name })),
      pagination: pageCount > 1 ? {
        page,
        pageCount,
        previousHref: page > 1 ? listHref(query, page - 1) : "",
        nextHref: page < pageCount ? listHref(query, page + 1) : ""
      } : null
    });
    response.headers.set("cache-control", "no-store");
    return response;
  } catch (error) {
    console.error({ event: "dms.document_list_failed", errorType: error instanceof Error ? error.name : "unknown" });
    return new Response("The CMS document list is temporarily unavailable.", {
      status: 502,
      headers: { "cache-control": "no-store" }
    });
  }
}
__name(listDocuments, "listDocuments");
export {
  index_default as default
};
//# sourceMappingURL=index.js.map
