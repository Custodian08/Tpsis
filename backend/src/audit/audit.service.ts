import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'crypto';

export const AUDIT_TYPES = [
  'AUTH_REGISTER',
  'AUTH_LOGIN',
  'AUTH_LOGOUT',
  'AUTH_DENIED',
  'RATE_LIMITED',
  'ACCOUNT_CREATE',
  'ACCOUNT_UPDATE',
  'ACCOUNT_DISABLE',
  'ACCOUNT_ROLE_CHANGE',
  'ACCOUNT_PASSWORD_RESET',
  'ACCOUNT_DELETE',
  'ACCOUNT_LIST',
  'IMPORT_PREVIEW',
  'IMPORT_COMMIT',
  'CLIENT_LIST_READ',
  'TRANSACTION_LIST_READ',
  'DATA_STATS_READ',
  'RFM_ANALYZE',
  'RFM_HISTORY_READ',
  'RFM_RESULT_READ',
  'RFM_CLIENT_READ',
  'SEGMENT_READ',
  'RFM_INTERPRETATION',
  'RFM_EXPORT_REQUEST',
  'RFM_EXPORT_GENERATED',
  'APP_STARTED',
  'READINESS_CHANGED',
  'AI_SERVICE_UNAVAILABLE',
  'AUDIT_WRITE_FAILED',
  'AUDIT_RETENTION_PURGE',
  'AUDIT_QUERY',
] as const;
const OUTCOMES = ['success', 'rejected', 'failure', 'unavailable'] as const;
const REASONS = [
  'validation',
  'denied',
  'not_found',
  'conflict',
  'rate_limit',
  'unexpected',
] as const;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
type AuditType = (typeof AUDIT_TYPES)[number];
type Outcome = (typeof OUTCOMES)[number];
type Reason = (typeof REASONS)[number];
export type AuditContext = { requestId: string; actorId?: number };
export type AuditRequest = {
  requestId?: string;
  user?: { userId?: number };
  method?: string;
  originalUrl?: string;
  url?: string;
};
type AuditEvent = {
  type: AuditType;
  outcome: Outcome;
  context?: AuditContext;
  subjectId?: number;
  reason?: Reason;
  metadata?: { format?: string; rows?: number; clients?: number; fields?: string[] };
};

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

export function auditContext(request: AuditRequest): AuditContext {
  const requestId =
    request.requestId && UUID.test(request.requestId) ? request.requestId : randomUUID();
  request.requestId = requestId;
  return { requestId, actorId: positiveId(request.user?.userId) ? request.user.userId : undefined };
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  constructor(private readonly dataSource: DataSource) {}

  async append(event: AuditEvent, manager?: EntityManager) {
    const { type, outcome, context, reason, subjectId, metadata } = event;
    if (
      !AUDIT_TYPES.includes(type) ||
      !OUTCOMES.includes(outcome) ||
      (reason !== undefined && !REASONS.includes(reason))
    )
      throw new Error('Invalid audit event');
    const safe: Record<string, unknown> = {};
    if (metadata) {
      if (
        ['IMPORT_PREVIEW', 'IMPORT_COMMIT', 'RFM_EXPORT_REQUEST', 'RFM_EXPORT_GENERATED'].includes(
          type,
        ) &&
        ['csv', 'xls', 'xlsx', 'excel', 'json'].includes(metadata.format ?? '')
      )
        safe.format = metadata.format;
      if (
        ['IMPORT_PREVIEW', 'IMPORT_COMMIT', 'RFM_EXPORT_GENERATED', 'AUDIT_QUERY'].includes(type)
      ) {
        for (const key of ['rows', 'clients'] as const) {
          const value = metadata[key];
          if (value !== undefined && Number.isSafeInteger(value) && value >= 0) safe[key] = value;
        }
      }
      if (type === 'ACCOUNT_UPDATE' && Array.isArray(metadata.fields)) {
        safe.fields = ['email', 'fullName', 'role', 'isActive', 'password'].filter((field) =>
          metadata.fields.includes(field),
        );
      }
    }
    const kind =
      type === 'SEGMENT_READ'
        ? 'segment'
        : type === 'RFM_CLIENT_READ'
          ? 'client'
          : type.startsWith('RFM_')
            ? 'analysis'
            : type.startsWith('ACCOUNT_') || type === 'AUTH_REGISTER'
              ? 'account'
              : null;
    try {
      await (manager ?? this.dataSource.manager).query(
        'INSERT INTO audit_events (request_id,event_type,outcome,actor_user_id,subject_kind,subject_id,reason_code,metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING',
        [
          context && UUID.test(context.requestId) ? context.requestId : null,
          type,
          outcome,
          positiveId(context?.actorId) ? context.actorId : null,
          positiveId(subjectId) ? kind : null,
          kind && positiveId(subjectId) ? String(subjectId) : null,
          reason ?? null,
          JSON.stringify(safe),
        ],
      );
    } catch {
      this.logger.error('AUDIT_WRITE_FAILED');
      throw new ServiceUnavailableException('Журнал действий временно недоступен.');
    }
  }

  async bestEffort(event: AuditEvent) {
    try {
      await this.append(event);
    } catch {
      /* append reports storage failures independently */
    }
  }

  async list(query: Record<string, unknown>, context: AuditContext) {
    const allowed = [
      'pageSize',
      'cursor',
      'from',
      'to',
      'eventType',
      'outcome',
      'actorId',
      'requestId',
    ];
    const bad = () => new BadRequestException('Некорректный фильтр журнала.');
    if (
      Object.entries(query).some(
        ([key, value]) => !allowed.includes(key) || typeof value !== 'string',
      )
    )
      throw bad();
    const filters = query as Record<string, string>;
    const size = filters.pageSize === undefined ? 50 : Number(filters.pageSize);
    if (
      !Number.isInteger(size) ||
      size < 1 ||
      size > 100 ||
      (filters.pageSize !== undefined && !/^\d+$/.test(filters.pageSize))
    )
      throw bad();
    const conditions: string[] = [];
    const params: unknown[] = [];
    const bind = (value: unknown) => '$' + params.push(value);
    function validTime(value: string) {
      const ms = Date.parse(value);
      return (
        UTC_TIME.test(value) &&
        Number.isFinite(ms) &&
        new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19)
      );
    }
    for (const key of ['from', 'to'] as const) {
      const value = filters[key];
      if (value !== undefined) {
        if (!validTime(value)) throw bad();
        conditions.push(
          'occurred_at ' + (key === 'from' ? '>=' : '<=') + ' ' + bind(value) + '::timestamptz',
        );
      }
    }
    if (
      filters.from &&
      filters.to &&
      (Date.parse(filters.from) > Date.parse(filters.to) ||
        Date.parse(filters.to) - Date.parse(filters.from) > 180 * 86400000)
    )
      throw bad();
    if (filters.eventType !== undefined) {
      if (!AUDIT_TYPES.includes(filters.eventType as AuditType)) throw bad();
      conditions.push('event_type = ' + bind(filters.eventType));
    }
    if (filters.outcome !== undefined) {
      if (!OUTCOMES.includes(filters.outcome as Outcome)) throw bad();
      conditions.push('outcome = ' + bind(filters.outcome));
    }
    if (filters.actorId !== undefined) {
      if (!/^\d+$/.test(filters.actorId) || !positiveId(Number(filters.actorId))) throw bad();
      conditions.push('actor_user_id = ' + bind(Number(filters.actorId)));
    }
    if (filters.requestId !== undefined) {
      if (!UUID.test(filters.requestId)) throw bad();
      conditions.push('request_id = ' + bind(filters.requestId));
    }
    if (filters.cursor !== undefined) {
      if (!/^[\w-]{1,100}$/.test(filters.cursor)) throw bad();
      const [time, id, extra] = Buffer.from(filters.cursor, 'base64url')
        .toString('utf8')
        .split('|');
      if (
        extra !== undefined ||
        !validTime(time) ||
        !/^[1-9]\d{0,18}$/.test(id ?? '') ||
        BigInt(id) > 9223372036854775807n
      )
        throw bad();
      conditions.push(
        '(occurred_at, id) < (' + bind(time) + '::timestamptz, ' + bind(id) + '::bigint)',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock($1::integer, $2::integer)', [0x52464d, 1]);
      const actor = await manager.query(
        "SELECT id FROM users WHERE id=$1 AND role='admin' AND is_active=true",
        [context.actorId ?? null],
      );
      if (!actor.length) throw new ForbiddenException('Недостаточно прав.');
      const rows = await manager.query(
        `
        SELECT id::text AS id, to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt",
          request_id AS "requestId",event_type AS "eventType",outcome,actor_user_id AS "actorUserId",
          subject_kind AS "subjectKind",subject_id AS "subjectId",reason_code AS "reasonCode"
        FROM audit_events ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
        ORDER BY occurred_at DESC,id DESC LIMIT ${bind(size + 1)}
      `,
        params,
      );
      const items = rows.slice(0, size);
      const last = items[items.length - 1];
      await this.append(
        { type: 'AUDIT_QUERY', outcome: 'success', context, metadata: { rows: items.length } },
        manager,
      );
      return {
        items,
        nextCursor:
          rows.length > size
            ? Buffer.from(last.occurredAt + '|' + last.id).toString('base64url')
            : null,
      };
    });
  }
}
