import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { mergeMap } from 'rxjs';
import { AuditRequest, AuditService, auditContext } from './audit.service';
import { auditRoute } from './audit-routing';

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}
  intercept(execution: ExecutionContext, next: CallHandler) {
    const request = execution.switchToHttp().getRequest<AuditRequest>();
    const { type, subjectId, format } = auditRoute(request);
    if (
      !type ||
      [
        'AUTH_REGISTER',
        'AUTH_LOGIN',
        'ACCOUNT_CREATE',
        'ACCOUNT_UPDATE',
        'ACCOUNT_DELETE',
        'IMPORT_COMMIT',
        'RFM_ANALYZE',
        'AUDIT_QUERY',
        'RFM_EXPORT_REQUEST',
      ].includes(type)
    )
      return next.handle();

    return next.handle().pipe(
      mergeMap(async (result) => {
        const event = {
          type,
          subjectId,
          outcome: 'success' as const,
          context: auditContext(request),
          metadata:
            type === 'IMPORT_PREVIEW'
              ? { format, rows: result?.transactionsInFile, clients: result?.clientsInFile }
              : undefined,
        };
        if (
          [
            'ACCOUNT_LIST',
            'CLIENT_LIST_READ',
            'TRANSACTION_LIST_READ',
            'RFM_RESULT_READ',
            'RFM_CLIENT_READ',
            'SEGMENT_READ',
            'IMPORT_PREVIEW',
          ].includes(type)
        ) {
          await this.audit.append(event);
        } else {
          await this.audit.bestEffort(event);
        }
        return result;
      }),
    );
  }
}
