import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AnalyzeRfmDto } from './analyze-rfm.dto';

describe('AnalyzeRfmDto', () => {
  const period = { startDate: '2026-01-01', endDate: '2026-01-31' };

  it('accepts omitted quartiles or valid integer bounds', async () => {
    for (const values of [
      period,
      { ...period, quartilesCount: 3 },
      { ...period, quartilesCount: 10 },
    ]) {
      await expect(validate(plainToInstance(AnalyzeRfmDto, values))).resolves.toHaveLength(0);
    }
  });

  it.each([null, '5', 2, 11, 5.5])('rejects quartilesCount=%p', async (quartilesCount) => {
    const errors = await validate(plainToInstance(AnalyzeRfmDto, { ...period, quartilesCount }));
    expect(errors.some((error) => error.property === 'quartilesCount')).toBe(true);
  });
});
