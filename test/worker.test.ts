import { verifyRequest } from '@lionrockjs/worker-cms-plugin';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from './signed-worker';

const tenantA = 'https://a.cms.example.com';
const tenantB = 'https://b.cms.example.com';
const secretA = 'a'.repeat(64);
const secretB = 'b'.repeat(64);
const admin = '/__plugin/admin/documents';
const actor = { id: '42', role: 'editor', permissions: ['dms:browse'] };
const assets = import.meta.glob<string>('../views/**/*', { query: '?raw', import: 'default', eager: true });

function makeEnv(entries: Array<[string, string]> = [[tenantA, secretA], [tenantB, secretB]]) {
  const rows = new Map(entries.map(([tenant, secret]) => [`tenant:${tenant}`, JSON.stringify({ secret })]));
  return {
    TENANT_ENROLL_ORIGINS: tenantA,
    TENANTS: {
      async list({ prefix = '' } = {}) {
        return { keys: [...rows.keys()].filter((key) => key.startsWith(prefix ?? '')).map((name) => ({ name })), list_complete: true };
      },
      async get(key: string, type?: 'json') {
        const value = rows.get(key);
        return value === undefined ? null : type === 'json' ? JSON.parse(value) : value;
      },
      async put(key: string, value: string) { rows.set(key, value); },
      async delete(key: string) { rows.delete(key); },
    } as KVNamespace,
    VIEWS: {
      async fetch(input: URL) {
        const content = assets[`../views${input.pathname}`];
        return content === undefined ? new Response(null, { status: 404 }) : new Response(content);
      },
    } as Fetcher,
    CF_VERSION_METADATA: { id: 'version-id', tag: 'test', timestamp: '2026-11-18T00:00:00Z' },
  };
}

function call(env: Env, path = admin, headers: HeadersInit = {}, init: RequestInit = {}) {
  return worker.fetch(new Request(`https://dms.example.com${path}`, { ...init, headers }), env);
}

function proxyHeaders(tenant = tenantA, secret = secretA, user: unknown = actor): Record<string, string> {
  return { 'x-cms-tenant': tenant, 'x-plugin-secret': secret, 'x-cms-user': JSON.stringify(user) };
}

afterEach(() => vi.unstubAllGlobals());

describe('DMS Worker', () => {
  it('advertises its owned type, navigation and separate permissions', async () => {
    const response = await call(makeEnv(), '/__plugin/manifest');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: 'dms',
      autoTenant: true,
      workerVersion: { id: 'version-id' },
      nav: [{ href: 'documents', permissions: ['dms:browse'] }],
      permissions: [
        { value: 'dms:browse' },
        { value: 'dms:register' },
        { value: 'dms:manage-repository' },
      ],
      contentTypes: {
        blueprint: { 'dms_document': [] },
        publishLect: { 'dms_document': { keep: [] } },
      },
    });
  });

  it('serves the actual template and section through discovery and authenticated admin routes', async () => {
    const env = makeEnv();
    for (const prefix of ['/__plugin/views', '/__plugin/admin/views']) {
      const headers = prefix.includes('/admin/') ? proxyHeaders() : {};
      const template = await call(env, prefix + '/templates/documents.json', headers);
      expect(await template.json()).toMatchObject({ order: ['main'], sections: { main: { type: 'documents' } } });
      const section = await call(env, prefix + '/sections/documents.liquid', headers);
      expect(await section.text()).toContain('document.uuid');
      const catalog = await call(env, prefix + '/locales/en.json', headers);
      expect(await catalog.json()).toMatchObject({ plugins: { dms: { nav: { documents: 'Documents' } } } });
    }
    expect((await call(env, '/__plugin/admin/views/templates/documents.json')).status).toBe(403);
    expect((await call(env, '/templates/documents.json')).status).toBe(404);
  });

  it('requires both tenant authentication and permission from an identified CMS user', async () => {
    const env = makeEnv();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    for (const headers of [
      { 'x-cms-user': JSON.stringify(actor) },
      proxyHeaders(tenantA, secretB),
      { ...proxyHeaders(), 'x-cms-user': '{' },
      proxyHeaders(tenantA, secretA, null),
      proxyHeaders(tenantA, secretA, { permissions: actor.permissions }),
      proxyHeaders(tenantA, secretA, { ...actor, permissions: ['dms:register', 'dms:manage-repository'] }),
    ]) {
      expect((await call(env, admin, headers)).status).toBe(403);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses only the resolved tenant and projects title and UUID into the admin view', async () => {
    const env = makeEnv();
    const fetcher = vi.fn(async (input: string, init: RequestInit) => {
      const cmsUrl = new URL(input);
      expect(cmsUrl.pathname).toBe('/__cms/pages');
      expect(Object.fromEntries(cmsUrl.searchParams)).toEqual({
        page_type: 'dms_document', q: 'Case & notes', limit: '25', offset: '25', fields: 'uuid,name',
      });
      expect(new Headers(init.headers).get('x-plugin-id')).toBe('dms');
      expect(new Headers(init.headers).get('x-plugin-secret')).toBeNull();
      expect(await verifyRequest(new Request(input, init), cmsUrl.origin === tenantA ? secretA : secretB, 'plugin-to-host', 'dms', {})).toBe(true);
      return Response.json({
        pages: [{ name: 'Case & notes', uuid: `uuid:${cmsUrl.hostname}`, lect: { private: 'fixture' } }],
        total: 80,
      });
    });
    vi.stubGlobal('fetch', fetcher);
    for (const [tenant, secret] of [[tenantA, secretA], [tenantB, secretB]]) {
      const response = await call(env, admin + '?q=Case+%26+notes&page=2', proxyHeaders(tenant, secret));
      expect(response.status).toBe(200);
      expect(response.headers.get('x-cms-view-path')).toBe('/templates/documents.json');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({
        query: 'Case & notes',
        documents: [{ name: 'Case & notes', uuid: `uuid:${new URL(tenant).hostname}` }],
        pagination: {
          page: 2, pageCount: 4,
          previousHref: '/admin/plugins/dms/documents?q=Case+%26+notes',
          nextHref: '/admin/plugins/dms/documents?q=Case+%26+notes&page=3',
        },
      });
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('enrolls through a CMS ticket and rejects calls after revocation', async () => {
    const env = makeEnv([[tenantB, secretB]]);
    const ticket = 'c'.repeat(64);
    const fetcher = vi.fn(async (input: string, init: RequestInit) => {
      expect(input).toBe(tenantA + '/__cms/tenant/claim');
      expect(JSON.parse(String(init.body))).toEqual({ plugin_id: 'dms', ticket });
      return Response.json({ tenant: tenantA, cms_url: tenantA, plugin_id: 'dms', secret: secretA });
    });
    vi.stubGlobal('fetch', fetcher);

    const enrolled = await call(env, '/__plugin/tenants/enroll', { 'content-type': 'application/json' }, {
      method: 'POST', body: JSON.stringify({ tenant: tenantA, plugin_id: 'dms', ticket }),
    });
    expect(await enrolled.json()).toMatchObject({ ok: true, tenant: tenantA });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await call(env, '/__plugin/admin/views/templates/documents.json', proxyHeaders())).status).toBe(200);
    expect((await call(env, '/__plugin/tenants/revoke', proxyHeaders(tenantA, secretB), { method: 'POST' })).status).toBe(403);
    expect((await call(env, '/__plugin/tenants/revoke', proxyHeaders(), { method: 'POST' })).status).toBe(200);
    expect((await call(env, admin, proxyHeaders())).status).toBe(403);
    expect((await call(env, '/__plugin/admin/views/templates/documents.json', proxyHeaders(tenantB, secretB))).status).toBe(200);
  });
});
