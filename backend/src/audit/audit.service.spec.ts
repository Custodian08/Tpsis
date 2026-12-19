import { ServiceUnavailableException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService, auditContext } from './audit.service';

describe('AuditService', () => {
  const requestId = '006b839d-4559-421d-81ed-0918bfdb139f';
  const query = jest.fn();
  const transactionQuery = jest.fn();
  const audit = new AuditService({ manager: { query } } as unknown as DataSource);

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('uses the supplied transaction and only persists bounded allowlisted metadata', async () => {
    const metadata = {
      format: 'csv',
      rows: 4,
      clients: 1,
      email: 'email-canary@example.invalid',
      payload: { password: 'secret-canary' },
    };
    await audit.append(
      { type: 'IMPORT_COMMIT', outcome: 'success', context: { requestId, actorId: 7 }, metadata },
      { query: transactionQuery } as unknown as EntityManager,
    );
    expect(query).not.toHaveBeenCalled();
    const [sql, values] = transactionQuery.mock.calls[0];
    expect(sql).toContain('INSERT INTO audit_events');
    expect(values).toEqual([
      requestId,
      'IMPORT_COMMIT',
      'success',
      7,
      null,
      null,
      null,
      JSON.stringify({ format: 'csv', rows: 4, clients: 1 }),
    ]);
  });

  it('does not store unrecognized field names or an unverified actor', async () => {
    await audit.append({
      type: 'ACCOUNT_UPDATE',
      outcome: 'success',
      context: auditContext({ requestId }),
      subjectId: 7,
      metadata: { fields: ['email', 'token-canary', 'isActive', 'email'] },
    });
    expect(query.mock.calls[0][1]).toEqual([
      requestId,
      'ACCOUNT_UPDATE',
      'success',
      null,
      'account',
      '7',
      null,
      JSON.stringify({ fields: ['email', 'isActive'] }),
    ]);
  });

  it('fails closed if mandatory storage fails', async () => {
    transactionQuery.mockRejectedValueOnce(new Error('private-canary'));
    await expect(
      audit.append({ type: 'RFM_ANALYZE', outcome: 'success' }, {
        query: transactionQuery,
      } as unknown as EntityManager),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(query).not.toHaveBeenCalled();
  });
});
