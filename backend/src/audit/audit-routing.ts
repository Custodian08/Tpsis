import { AuditRequest } from './audit.service';

export function auditRoute(request: AuditRequest) {
  const path = (request.originalUrl ?? request.url ?? '')
    .split('?')[0]
    .toLowerCase()
    .replace(/^\/api\//, '/')
    .replace(/\/$/, '');
  const method = request.method?.toUpperCase() === 'HEAD' ? 'GET' : request.method?.toUpperCase();
  const routes = {
    'POST /auth/register': 'AUTH_REGISTER',
    'POST /auth/login': 'AUTH_LOGIN',
    'POST /auth/logout': 'AUTH_LOGOUT',
    'GET /users/admin/accounts': 'ACCOUNT_LIST',
    'POST /users/admin/accounts': 'ACCOUNT_CREATE',
    'PATCH /users/admin/accounts/:id': 'ACCOUNT_UPDATE',
    'DELETE /users/admin/accounts/:id': 'ACCOUNT_DELETE',
    'POST /data/import/:format/preview': 'IMPORT_PREVIEW',
    'POST /data/import/:format': 'IMPORT_COMMIT',
    'GET /data/import/history': 'DATA_STATS_READ',
    'GET /data/clients': 'CLIENT_LIST_READ',
    'GET /data/transactions': 'TRANSACTION_LIST_READ',
    'GET /data/stats': 'DATA_STATS_READ',
    'POST /rfm/analyze': 'RFM_ANALYZE',
    'GET /rfm/analyses': 'RFM_HISTORY_READ',
    'GET /rfm/compare': 'RFM_RESULT_READ',
    'GET /rfm/compare/clients': 'RFM_RESULT_READ',
    'GET /rfm/results/:id': 'RFM_RESULT_READ',
    'GET /rfm/results/:id/clients': 'RFM_RESULT_READ',
    'GET /rfm/results/:id/clients/:id': 'RFM_CLIENT_READ',
    'GET /rfm/segments': 'SEGMENT_READ',
    'GET /segments': 'SEGMENT_READ',
    'GET /segments/stats': 'SEGMENT_READ',
    'GET /segments/:id': 'SEGMENT_READ',
    'GET /users/admin/audit-events': 'AUDIT_QUERY',
    'GET /rfm/results/:id/export': 'RFM_EXPORT_REQUEST',
  } as const;
  const ids = path.split('/').map((part) => {
    try {
      const decoded = decodeURIComponent(part);
      return /^\d{1,10}$/.test(decoded) ? Number(decoded) : undefined;
    } catch {
      return undefined;
    }
  });
  const format = /^\/data\/import\/(csv|excel)(?:\/|$)/.exec(path)?.[1];
  const template = path
    .replace(/^\/rfm\/results\/[^/]+(?=\/|$)/, '/rfm/results/:id')
    .replace(/^(\/rfm\/results\/:id\/clients)\/[^/]+$/, '$1/:id')
    .replace(/^(\/users\/admin\/accounts)\/[^/]+$/, '$1/:id')
    .replace(/^\/segments\/(?!stats$)[^/]+$/, '/segments/:id')
    .replace(/^\/data\/import\/(csv|excel)(?=\/|$)/, '/data/import/:format');
  const type = routes[`${method} ${template}` as keyof typeof routes];
  const subjectId =
    type === 'RFM_CLIENT_READ'
      ? ids[5]
      : type?.startsWith('ACCOUNT_')
        ? ids[4]
        : type === 'SEGMENT_READ'
          ? ids[2]
          : ids[3];
  return { type, subjectId, format };
}
