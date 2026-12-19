import { ConfigService } from '@nestjs/config';
import { IntelligenceService, unavailableInterpretation } from './intelligence.service';

describe('IntelligenceService', () => {
  const service = new IntelligenceService({
    get: () => 'http://example.test',
  } as unknown as ConfigService);

  afterEach(() => jest.restoreAllMocks());

  it('returns the common persisted fallback when the external request times out', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Timeout'));
    await expect(service.interpret(0, 5, [])).resolves.toEqual(unavailableInterpretation());
  });

  it('returns the common persisted fallback for invalid responses', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({ ok: true, json: async () => ({ summary: null }) } as Response);
    await expect(service.interpret(0, 5, [])).resolves.toEqual(unavailableInterpretation());
  });

  it('uses a fresh fallback object on each call', () => {
    const first = unavailableInterpretation();
    first.insights.push('test');
    expect(unavailableInterpretation().insights).toEqual([]);
  });
});
