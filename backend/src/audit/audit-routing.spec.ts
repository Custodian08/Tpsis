import { auditRoute } from './audit-routing';

describe('auditRoute', () => {
  it('classifies case-insensitive Express requests and tolerates a trailing slash', () => {
    expect(
      auditRoute({
        method: 'gEt',
        originalUrl: '/API/RFM/RESULTS/5/CLIENTS/%31%32/?private=canary',
      }),
    ).toEqual({
      type: 'RFM_CLIENT_READ',
      subjectId: 12,
      format: undefined,
    });
    expect(auditRoute({ method: 'HEAD', originalUrl: '/API/SEGMENTS/15/' }).type).toBe(
      'SEGMENT_READ',
    );
  });

  it('classifies a validation failure without copying the invalid input', () => {
    expect(
      auditRoute({ method: 'PATCH', originalUrl: '/api/users/admin/accounts/invalid-canary' }),
    ).toEqual({
      type: 'ACCOUNT_UPDATE',
      subjectId: undefined,
      format: undefined,
    });
  });
});
