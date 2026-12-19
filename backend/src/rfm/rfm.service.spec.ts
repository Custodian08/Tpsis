import { AuditService } from '../audit/audit.service';
import { Transaction } from '../data/entities/transaction.entity';
import {
  AnalysisClientSnapshot,
  AnalysisTransactionSnapshot,
} from './entities/analysis-snapshot.entity';
import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { AnalysisConfig } from './entities/analysis-config.entity';
import { IntelligenceService, unavailableInterpretation } from './intelligence.service';
import { RfmService } from './rfm.service';
import { RfmScore } from './entities/rfm-score.entity';
import { Segment } from './entities/segment.entity';

describe('RfmService access control', () => {
  it('does not return an analysis owned by another user', async () => {
    const analysisConfigs = { findOne: jest.fn().mockResolvedValue(null) };
    const service = new RfmService(
      {} as Repository<RfmScore>,
      {} as Repository<Segment>,
      analysisConfigs as unknown as Repository<AnalysisConfig>,
      {} as DataSource,
      {} as IntelligenceService,
      { append: jest.fn() } as unknown as AuditService,
    );

    await expect(service.getResults(41, 7)).rejects.toThrow(NotFoundException);
    expect(analysisConfigs.findOne).toHaveBeenCalledWith({ where: { id: 41, userId: 7 } });
  });
});

describe('RfmService analysis persistence', () => {
  const analysisDto = { startDate: '2026-01-01', endDate: '2026-01-31' };
  const userId = 7;
  const available = {
    status: 'available',
    summary: 'OK',
    insights: ['Insight'],
    recommendations: [],
  };

  function fixture({ missingCatalog = false } = {}) {
    let activeTransaction = false;
    let committed = false;
    const catalog = new Map<string, Partial<Segment>>([
      ['535', { id: 100, rfmPattern: '535', segmentName: 'Previously inserted' }],
    ]);
    let insertValues: Partial<Segment>[] = [];
    const insertBuilder = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockImplementation((values) => {
        expect(activeTransaction).toBe(true);
        insertValues = values;
        return insertBuilder;
      }),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockImplementation(async () => {
        for (const value of insertValues) {
          if (!catalog.has(value.rfmPattern)) {
            catalog.set(value.rfmPattern, { ...value, id: catalog.size + 100 });
          }
        }
      }),
    };
    const segmentRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(insertBuilder),
      find: jest.fn().mockImplementation(async ({ where }) => {
        expect(activeTransaction).toBe(true);
        const found = where.rfmPattern.value.map((pattern) => catalog.get(pattern));
        return missingCatalog ? found.slice(0, -1) : found;
      }),
    };
    const configRepository = {
      create: jest.fn().mockImplementation((values) => values),
      save: jest.fn().mockImplementation(async (values) => ({ ...values, id: 41 })),
      update: jest
        .fn()
        .mockImplementation((target, changes) =>
          typeof target === 'number'
            ? { affected: 1 }
            : analysisConfigRepository.update(target, changes),
        ),
    };
    const relationBuilder = {
      relation: jest.fn().mockReturnThis(),
      of: jest.fn().mockReturnThis(),
      add: jest.fn().mockImplementation(async () => {
        expect(activeTransaction).toBe(true);
      }),
    };
    const scoreRepository = {
      create: jest.fn().mockImplementation((values) => values),
      save: jest
        .fn()
        .mockImplementation(async (values) =>
          values.map((value, index) => ({ ...value, id: index + 1 })),
        ),
      createQueryBuilder: jest.fn().mockReturnValue(relationBuilder),
    };
    const transactionRepository = {
      createQueryBuilder: jest.fn().mockReturnValue({
        innerJoin: jest.fn().mockReturnThis(),
        innerJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          {
            id: 11,
            clientId: 1,
            client: { clientExternalId: 'one' },
            transactionDate: '2026-01-31',
            amount: 10,
          },
          {
            id: 12,
            clientId: 2,
            client: { clientExternalId: 'two' },
            transactionDate: '2026-01-01',
            amount: 1,
          },
        ]),
      }),
    };
    const insertSnapshots = jest
      .fn()
      .mockImplementation(async () => expect(activeTransaction).toBe(true));
    const dataSource = {
      transaction: jest.fn().mockImplementation(async (isolationOrCallback, work) => {
        const callback = typeof isolationOrCallback === 'function' ? isolationOrCallback : work;
        activeTransaction = true;
        try {
          const result = await callback({
            insert: insertSnapshots,
            getRepository: (entity) =>
              entity === AnalysisConfig
                ? configRepository
                : entity === RfmScore
                  ? scoreRepository
                  : entity === Transaction
                    ? transactionRepository
                    : segmentRepository,
          });
          committed = true;
          return result;
        } finally {
          activeTransaction = false;
        }
      }),
    };
    const outsideSegmentRepository = { find: jest.fn(), findOne: jest.fn(), save: jest.fn() };
    const analysisConfigRepository = {
      update: jest.fn().mockImplementation(async () => {
        expect(activeTransaction).toBe(true);
        expect(committed).toBe(true);
        return { affected: 1 };
      }),
      save: jest.fn(),
    };
    const intelligenceService = {
      interpret: jest.fn().mockImplementation(async () => {
        expect(activeTransaction).toBe(false);
        expect(committed).toBe(true);
        return available;
      }),
    };
    const appendAudit = jest.fn();
    const service = new RfmService(
      {} as Repository<RfmScore>,
      outsideSegmentRepository as unknown as Repository<Segment>,
      analysisConfigRepository as unknown as Repository<AnalysisConfig>,
      dataSource as unknown as DataSource,
      intelligenceService as unknown as IntelligenceService,
      { append: appendAudit } as unknown as AuditService,
    );
    return {
      service,
      catalog,
      insertBuilder,
      segmentRepository,
      configRepository,
      scoreRepository,
      relationBuilder,
      outsideSegmentRepository,
      analysisConfigRepository,
      intelligenceService,
      transactionRepository,
      dataSource,
      insertSnapshots,
      appendAudit,
      isCommitted: () => committed,
    };
  }

  beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('uses a sorted conflict-safe insert, reuses catalog rows, and links every score before commit', async () => {
    const f = fixture();
    const result = await f.service.analyze(analysisDto, userId);

    expect(f.insertBuilder.values.mock.calls[0][0].map((segment) => segment.rfmPattern)).toEqual([
      '131',
      '535',
    ]);
    expect(f.insertBuilder.orIgnore).toHaveBeenCalledTimes(1);
    expect(f.segmentRepository.find.mock.calls[0][0].where.rfmPattern.value).toEqual([
      '131',
      '535',
    ]);
    expect(f.catalog.size).toBe(2);
    expect(f.catalog.get('535').id).toBe(100);
    expect(f.relationBuilder.add.mock.calls.map(([segment]) => segment.rfmPattern).sort()).toEqual([
      '131',
      '535',
    ]);
    expect(f.configRepository.save.mock.calls[0][0].aiInterpretation).toEqual(
      unavailableInterpretation(),
    );
    expect(f.outsideSegmentRepository.find).not.toHaveBeenCalled();
    expect(f.outsideSegmentRepository.findOne).not.toHaveBeenCalled();
    expect(f.outsideSegmentRepository.save).not.toHaveBeenCalled();
    expect(f.analysisConfigRepository.update).toHaveBeenCalledWith(
      { id: 41, userId },
      { aiInterpretation: available },
    );
    expect(f.analysisConfigRepository.save).not.toHaveBeenCalled();
    expect(result.interpretation).toEqual(available);
    expect(result.clientsAnalyzed).toBe(2);
    expect(result.segments).toHaveLength(2);
  });

  it('stores captured purchases and profile rows before completing the snapshot', async () => {
    const f = fixture();
    const result = await f.service.analyze(analysisDto, userId);
    expect(f.insertSnapshots).toHaveBeenNthCalledWith(1, AnalysisClientSnapshot, [
      expect.objectContaining({ rfmScoreId: 1, clientExternalId: 'one' }),
      expect.objectContaining({ rfmScoreId: 2, clientExternalId: 'two' }),
    ]);
    expect(f.insertSnapshots).toHaveBeenNthCalledWith(2, AnalysisTransactionSnapshot, [
      expect.objectContaining({ rfmScoreId: 1, sourceTransactionId: 11, amount: 10 }),
      expect.objectContaining({ rfmScoreId: 2, sourceTransactionId: 12, amount: 1 }),
    ]);
    expect(result.analysisConfig.snapshotStatus).toBe('complete');
    expect(result.analysisConfig.snapshotCapturedAt).toBeInstanceOf(Date);
  });

  it('rolls back before completion if inserting the purchase snapshot fails', async () => {
    const f = fixture();
    f.insertSnapshots
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('purchase insert failed'));
    await expect(f.service.analyze(analysisDto, userId)).rejects.toThrow('purchase insert failed');
    expect(f.configRepository.update).not.toHaveBeenCalled();
    expect(f.isCommitted()).toBe(false);
    expect(f.intelligenceService.interpret).not.toHaveBeenCalled();
  });
  it('rolls back the complete snapshot when mandatory audit persistence fails', async () => {
    const f = fixture();
    f.appendAudit.mockRejectedValueOnce(new Error('audit insert failed'));
    await expect(f.service.analyze(analysisDto, userId)).rejects.toThrow('audit insert failed');
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'RFM_ANALYZE', subjectId: 41 }),
      expect.objectContaining({ insert: f.insertSnapshots }),
    );
    expect(f.isCommitted()).toBe(false);
    expect(f.intelligenceService.interpret).not.toHaveBeenCalled();
  });
  it('links a large single segment in bounded batches before committing', async () => {
    const f = fixture();
    f.transactionRepository.createQueryBuilder().getMany.mockResolvedValue(
      Array.from({ length: 501 }, (_, index) => ({
        id: index + 1,
        clientId: index + 1,
        client: { clientExternalId: String(index + 1) },
        transactionDate: '2026-01-31',
        amount: 10,
      })),
    );

    const result = await f.service.analyze(analysisDto, userId);

    expect(result.clientsAnalyzed).toBe(501);
    expect(f.relationBuilder.of.mock.calls.map(([scores]) => scores.length)).toEqual([500, 1]);
    expect(f.isCommitted()).toBe(true);
  });

  it('rejects an incomplete catalog before creating partial numeric results', async () => {
    const f = fixture({ missingCatalog: true });
    await expect(f.service.analyze(analysisDto, userId)).rejects.toThrow(
      'Incomplete RFM segment catalog',
    );
    expect(f.isCommitted()).toBe(false);
    expect(f.configRepository.save).not.toHaveBeenCalled();
    expect(f.scoreRepository.save).not.toHaveBeenCalled();
    expect(f.intelligenceService.interpret).not.toHaveBeenCalled();
  });

  it('does not commit or interpret when creating segment links fails', async () => {
    const f = fixture();
    f.relationBuilder.add.mockRejectedValue(new Error('link insert failed'));
    await expect(f.service.analyze(analysisDto, userId)).rejects.toThrow('link insert failed');
    expect(f.isCommitted()).toBe(false);
    expect(f.intelligenceService.interpret).not.toHaveBeenCalled();
    expect(f.analysisConfigRepository.update).not.toHaveBeenCalled();
  });

  it('returns the fallback persisted with numeric scores if AI is unavailable', async () => {
    const f = fixture();
    f.intelligenceService.interpret.mockResolvedValue(unavailableInterpretation());
    const result = await f.service.analyze(analysisDto, userId);
    expect(f.isCommitted()).toBe(true);
    expect(f.analysisConfigRepository.update).not.toHaveBeenCalled();
    expect(result.interpretation).toEqual(unavailableInterpretation());
  });

  it('does not lose committed results even if the interpretation call rejects', async () => {
    const f = fixture();
    f.intelligenceService.interpret.mockRejectedValue(new Error('timeout'));
    const result = await f.service.analyze(analysisDto, userId);
    expect(f.isCommitted()).toBe(true);
    expect(f.analysisConfigRepository.update).not.toHaveBeenCalled();
    expect(result.interpretation).toEqual(unavailableInterpretation());
    expect(result.clientsAnalyzed).toBe(2);
  });

  it.each(['rejected update', 'zero affected rows'])(
    'returns the saved fallback on %s',
    async (mode) => {
      const f = fixture();
      if (mode === 'rejected update') {
        f.analysisConfigRepository.update.mockRejectedValue(new Error('write failed'));
      } else {
        f.analysisConfigRepository.update.mockResolvedValue({ affected: 0 });
      }
      const result = await f.service.analyze(analysisDto, userId);
      expect(f.isCommitted()).toBe(true);
      expect(result.interpretation).toEqual(unavailableInterpretation());
      expect(result.clientsAnalyzed).toBe(2);
      expect(f.analysisConfigRepository.update).toHaveBeenCalledWith(
        { id: 41, userId },
        { aiInterpretation: available },
      );
    },
  );

  it('rejects null quartiles before accessing any data', async () => {
    const f = fixture();
    await expect(
      f.service.analyze({ ...analysisDto, quartilesCount: null }, userId),
    ).rejects.toThrow(BadRequestException);
    expect(f.transactionRepository.createQueryBuilder).not.toHaveBeenCalled();
  });
});

describe('RfmService segment summary', () => {
  it('adds monetary amounts as integer cents before calculating averages', async () => {
    const scores = [0.1, 0.2].map((monetaryValue) => ({
      rfmSegment: '333',
      rScore: 3,
      fScore: 3,
      mScore: 3,
      monetaryValue,
    }));
    const scoreRepository = {
      createQueryBuilder: jest.fn().mockReturnValue({
        innerJoin: jest.fn().mockReturnThis(),
        innerJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(scores),
      }),
    };
    const segmentRepository = { find: jest.fn().mockResolvedValue([{ rfmPattern: '333' }]) };
    const configRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 41, quartilesCount: 5 }),
    };
    const service = new RfmService(
      scoreRepository as unknown as Repository<RfmScore>,
      segmentRepository as unknown as Repository<Segment>,
      configRepository as unknown as Repository<AnalysisConfig>,
      {} as DataSource,
      {} as IntelligenceService,
      { append: jest.fn() } as unknown as AuditService,
    );
    expect(await service.getSegments(7)).toEqual([
      expect.objectContaining({ clientCount: 2, avgMonetary: 0.15 }),
    ]);
    expect(configRepository.findOne).toHaveBeenCalledWith({
      where: { userId: 7 },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  });
});
