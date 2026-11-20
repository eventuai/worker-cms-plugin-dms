import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import host from '../src/index';
import plugin from './dms-fixture/index';
import { __injectPluginFetcher, __clearInjectedFetchers } from './plugin-fixtures';
import { signJWT } from './auth-fixtures';

const origin = 'https://cms.example.com';
const pluginUrl = 'https://dms.example.com';
const assets = import.meta.glob<string>('./dms-fixture/views/**/*', { query: '?raw', import: 'default', eager: true });

it('creates a document, lists its UUID through the DMS admin proxy, and round-trips two UUID pointers', async () => {
  const token = await signJWT({
    sub: '1', email: 'editor@example.com', name: 'Test editor', role: 'admin', type: 'access',
    exp: Math.floor(Date.now() / 1000) + 900,
  }, env.JWT_SECRET);
  let requestCount = 0;
  async function send(request: Request) {
    const ctx = createExecutionContext();
    const response = await host.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  }
  function request(path: string, data?: Record<string, string>) {
    return send(new Request(origin + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        Cookie: `access_token=${token}`,
        Origin: origin,
        'Sec-Fetch-Site': 'same-origin',
        'CF-Connecting-IP': `10.80.0.${++requestCount}`,
      },
      body: data ? new URLSearchParams(data) : undefined,
    }));
  }
  async function view(path: string) {
    const response = await request(path);
    expect(response.status, path).toBe(200);
    const payload = (await response.text()).match(/<script id="cms-render-payload"[^>]*>(.*?)<\/script>/s)?.[1];
    expect(payload, path).toBeDefined();
    return JSON.parse(payload!).bodyView.data;
  }
  const pluginEnv = {
    CMS_URL: origin,
    PLUGIN_SECRET: env.PLUGIN_SECRET,
    VIEWS: {
      async fetch(url: URL) {
        const content = assets[`./dms-fixture/views${url.pathname}`];
        return new Response(content, { status: content === undefined ? 404 : 200 });
      },
    },
  } as Parameters<typeof plugin.fetch>[1];

  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(origin + '/__cms/')) return send(new Request(input, init));
    return realFetch(input, init);
  });
  __injectPluginFetcher(pluginUrl, {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => plugin.fetch(new Request(input, init), pluginEnv),
  } as Fetcher);
  try {
    await env.DB.prepare('INSERT INTO plugins (label, url, enabled, secret) VALUES (?, ?, 1, ?)').bind('Documents', pluginUrl, env.PLUGIN_SECRET).run();
    await env.DB.prepare(`INSERT INTO page_types (id, uuid, name, slug, blueprint) VALUES (900, ?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), 'Consuming page', 'consuming', JSON.stringify(['*dms_document:text'])).run();

    expect((await request('/admin/pages', {
      name: 'Shared fixture', slug: 'shared-fixture', page_type: 'dms_document',
    })).status).toBe(302);
    const document = await env.DB.prepare("SELECT id, uuid FROM pages WHERE page_type = 'dms_document' AND slug = 'shared-fixture'")
      .first<{ id: number; uuid: string }>();
    expect(document).not.toBeNull();
    const { id, uuid } = document!;

    const list = await view('/admin/plugins/dms/documents');
    expect(list.documents).toEqual([{ name: 'Shared fixture', uuid }]);

    const template = await request('/admin/plugins/dms/views/templates/documents.json');
    expect(await template.json()).toMatchObject({ order: ['main'] });

    const search = await request('/admin/api/pages/dms_document?q=Shared');
    expect(await search.json()).toEqual([{ id, page: id, name: 'Shared fixture', slug: 'shared-fixture', label: '/shared-fixture' }]);

    async function createConsumer(slug: string) {
      expect((await request('/admin/pages', {
        name: slug, slug, page_type: 'consuming', '*dms_document': uuid,
      })).status).toBe(302);
      const value = await env.DB.prepare('SELECT id FROM pages WHERE slug = ?').bind(slug).first<number>('id');
      expect(value).not.toBeNull();
      return value!;
    }
    async function pointer(pageId: number) {
      const data = await view(`/admin/pages/${pageId}/edit`);
      return JSON.stringify(data).match(/"name":"dms_document"[^}]*"value":"([^"]*)"/)?.[1];
    }

    const a = await createConsumer('consumer-a');
    const b = await createConsumer('consumer-b');
    expect(await pointer(a)).toBe(uuid);
    expect(await pointer(b)).toBe(uuid);
    expect((await request(`/admin/pages/${a}`, {
      name: 'consumer-a', slug: 'consumer-a', page_type: 'consuming', '*dms_document': '',
    })).status).toBe(302);
    expect(await pointer(a)).toBe('');
    expect(await pointer(b)).toBe(uuid);
    expect(await env.DB.prepare('SELECT id, uuid FROM pages WHERE id = ?').bind(id).first()).toEqual(document);
  } finally {
    __clearInjectedFetchers();
    vi.unstubAllGlobals();
  }
});
