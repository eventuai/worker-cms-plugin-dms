import {
  clientViewResponse,
  CmsClient,
  handleTenantEnroll,
  handleTenantRevoke,
  requireTenant,
  serveViewAsset,
  tenantClientEnv,
} from '@lionrockjs/worker-cms-plugin';
import manifest from './manifest.json';

type PluginEnv = Env & { CMS_URL?: string; PLUGIN_SECRET?: string };

const PAGE_TYPE = 'dms_document';
const PAGE_SIZE = 25;
const ADMIN_PREFIX = '/__plugin/admin';
const DOCUMENTS_PATH = '/admin/plugins/dms/documents';

export default {
  async fetch(request: Request, env: PluginEnv): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/__plugin/tenants/enroll') {
      return handleTenantEnroll(request, env, { pluginId: manifest.id });
    }
    if (path === '/__plugin/tenants/revoke') {
      return handleTenantRevoke(request, env);
    }

    if (path === '/__plugin/manifest' && request.method === 'GET') {
      return Response.json(env.CF_VERSION_METADATA
        ? { ...manifest, workerVersion: env.CF_VERSION_METADATA }
        : manifest);
    }
    if (path.startsWith('/__plugin/views/') && request.method === 'GET') {
      return serveViewAsset(env.VIEWS, path.slice('/__plugin/views'.length));
    }
    if (path !== ADMIN_PREFIX && !path.startsWith(ADMIN_PREFIX + '/')) {
      return new Response('Not found', { status: 404 });
    }

    const tenant = await requireTenant(request, env);
    if (tenant instanceof Response) return tenant;
    if (request.method !== 'GET') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
    }

    const adminPath = path.slice(ADMIN_PREFIX.length);
    if (adminPath.startsWith('/views/')) {
      return serveViewAsset(env.VIEWS, adminPath.slice('/views'.length));
    }
    if (adminPath !== '' && adminPath !== '/' && adminPath !== '/documents') {
      return new Response('Not found', { status: 404 });
    }
    if (!canBrowse(request)) {
      return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
    }

    return listDocuments(url, new CmsClient(tenantClientEnv(env, tenant), manifest.id));
  },
} satisfies ExportedHandler<PluginEnv>;

function canBrowse(request: Request): boolean {
  try {
    const user = JSON.parse(request.headers.get('x-cms-user') ?? 'null');
    const id = user?.id;
    return (typeof id === 'string' || typeof id === 'number')
      && /^[1-9]\d*$/.test(String(id))
      && Number.isSafeInteger(Number(id))
      && Array.isArray(user.permissions)
      && user.permissions.includes('dms:browse');
  } catch {
    return false;
  }
}

function listHref(query: string, page: number): string {
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (page > 1) params.set('page', String(page));
  return params.size ? `${DOCUMENTS_PATH}?${params}` : DOCUMENTS_PATH;
}

async function listDocuments(url: URL, cms: CmsClient): Promise<Response> {
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
  const page = Number(url.searchParams.get('page') ?? '1');
  if (!Number.isSafeInteger(page) || page < 1 || page > Math.floor(Number.MAX_SAFE_INTEGER / PAGE_SIZE)) {
    return new Response('Invalid page number', { status: 400 });
  }

  const offset = (page - 1) * PAGE_SIZE;
  try {
    const { pages, total } = await cms.list(PAGE_TYPE, {
      q: query, limit: PAGE_SIZE, offset, fields: ['uuid', 'name'],
    });
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > pageCount) {
      return new Response(null, { status: 302, headers: { Location: listHref(query, pageCount) } });
    }
    const response = clientViewResponse('Documents', '/templates/documents.json', {
      query,
      documents: pages.map(({ uuid, name }) => ({ uuid, name })),
      pagination: pageCount > 1 ? {
        page,
        pageCount,
        previousHref: page > 1 ? listHref(query, page - 1) : '',
        nextHref: page < pageCount ? listHref(query, page + 1) : '',
      } : null,
    });
    response.headers.set('cache-control', 'no-store');
    return response;
  } catch (error) {
    console.error({ event: 'dms.document_list_failed', errorType: error instanceof Error ? error.name : 'unknown' });
    return new Response('The CMS document list is temporarily unavailable.', {
      status: 502, headers: { 'cache-control': 'no-store' },
    });
  }
}

export { CmsReplay } from '@lionrockjs/worker-cms-plugin';
