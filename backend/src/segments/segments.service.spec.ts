import { NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { AnalysisConfig } from '../rfm/entities/analysis-config.entity';
import { RfmScore } from '../rfm/entities/rfm-score.entity';
import { Segment } from '../rfm/entities/segment.entity';
import { SegmentsService } from './segments.service';

function queryBuilder() {
  const query = {
    innerJoin: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    innerJoinAndMapOne: jest.fn().mockReturnThis(),
    innerJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(null),
    getMany: jest.fn().mockResolvedValue([]),
  };
  return query;
}

describe('SegmentsService', () => {
  const userId = 7;
  const segment = {
    id: 21,
    rfmPattern: '555',
    segmentName: 'Legacy name',
    description: 'Legacy description',
    clientCount: 123,
    avgMonetary: 123,
  } as Segment;
  const scores = [
    { rfmSegment: '555', rScore: 5, fScore: 5, mScore: 5, monetaryValue: 0.1 },
    { rfmSegment: '555', rScore: 5, fScore: 5, mScore: 5, monetaryValue: 0.2 },
  ] as RfmScore[];

  function fixture() {
    const configQuery = queryBuilder();
    const segmentQuery = queryBuilder();
    const scoreQuery = queryBuilder();
    segmentQuery.getMany.mockResolvedValue([segment]);
    scoreQuery.getMany.mockResolvedValue(scores);
    const configRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 40, quartilesCount: 10 }),
      createQueryBuilder: jest.fn().mockReturnValue(configQuery),
    };
    const segmentRepository = {
      findOne: jest.fn().mockResolvedValue(segment),
      createQueryBuilder: jest.fn().mockReturnValue(segmentQuery),
    };
    const scoreRepository = { createQueryBuilder: jest.fn().mockReturnValue(scoreQuery) };
    const service = new SegmentsService(
      segmentRepository as unknown as Repository<Segment>,
      configRepository as unknown as Repository<AnalysisConfig>,
      scoreRepository as unknown as Repository<RfmScore>,
    );
    return {
      service,
      configRepository,
      configQuery,
      segmentRepository,
      segmentQuery,
      scoreQuery,
      scoreRepository,
    };
  }

  it('uses the latest owner config for canonical display, not the shared legacy name', async () => {
    const { service, configRepository, segmentQuery, scoreQuery } = fixture();

    await expect(service.findAll(userId)).resolves.toEqual([
      {
        ...segment,
        segmentName: 'R средний · F средний · M средний (555)',
        description: 'Обычный сегмент',
        clientCount: 2,
        avgMonetary: 0.15,
        rfmScores: scores,
      },
    ]);
    expect(configRepository.findOne).toHaveBeenCalledWith({
      where: { userId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    expect(scoreQuery.where).toHaveBeenCalledWith('score.analysisConfigId = :configId', {
      configId: 40,
    });
    expect(scoreQuery.andWhere).toHaveBeenCalledWith('client.ownerUserId = :userId', { userId });
    expect(segmentQuery.where).toHaveBeenCalledWith('segment.rfmPattern IN (:...patterns)', {
      patterns: ['555'],
    });
    // The catalog row must not be modified to display another analysis.
    expect(segment.segmentName).toBe('Legacy name');
  });

  it('preserves canonical summary but omits full score rows in stats', async () => {
    const { service } = fixture();
    const stats = await service.getSegmentStats(userId);
    expect(stats[0].segmentName).toBe('R средний · F средний · M средний (555)');
    expect(stats[0].avgMonetary).toBe(0.15);
    expect(stats[0]).not.toHaveProperty('rfmScores');
  });

  it('opens a pattern in an older owned analysis using its own quartile count', async () => {
    const { service, configRepository, configQuery, scoreQuery } = fixture();
    configQuery.getOne.mockResolvedValue({ id: 12, quartilesCount: 5 });

    await expect(service.findOne(segment.id, userId)).resolves.toMatchObject({
      id: segment.id,
      segmentName: 'Лояльные клиенты (555)',
      description: 'Лояльные клиенты - покупают часто, много и недавно',
      clientCount: 2,
      rfmScores: scores,
    });
    expect(configRepository.findOne).not.toHaveBeenCalled();
    expect(configQuery.innerJoin).toHaveBeenCalledWith('config.rfmScores', 'score');
    expect(configQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('client.ownerUserId = :userId'),
      { id: segment.id, pattern: '555' },
    );
    expect(configQuery.where).toHaveBeenCalledWith('config.userId = :userId', { userId });
    expect(configQuery.orderBy).toHaveBeenCalledWith('config.createdAt', 'DESC');
    expect(configQuery.addOrderBy).toHaveBeenCalledWith('config.id', 'DESC');
    expect(configQuery.take).toHaveBeenCalledWith(1);
    expect(scoreQuery.where).toHaveBeenCalledWith('score.analysisConfigId = :configId', {
      configId: 12,
    });
    expect(scoreQuery.andWhere).toHaveBeenCalledWith('score.rfmSegment = :pattern', {
      pattern: '555',
    });
    expect(scoreQuery.andWhere).toHaveBeenCalledWith('client.ownerUserId = :userId', { userId });
  });

  it('uses the frozen identity when the shared catalog no longer has the segment', async () => {
    const { service, segmentRepository, configQuery, scoreQuery } = fixture();
    segmentRepository.findOne.mockResolvedValue(null);
    configQuery.getOne.mockResolvedValue({ id: 12, quartilesCount: 5, snapshotStatus: 'complete' });
    scoreQuery.getMany.mockResolvedValue(
      scores.map((score) => ({
        ...score,
        clientSnapshot: {
          segmentId: segment.id,
          segmentName: 'Historical name',
          segmentDescription: 'Historical description',
          clientExternalId: 'snapshot-client',
        },
      })),
    );
    await expect(service.findOne(segment.id, userId)).resolves.toMatchObject({
      id: segment.id,
      segmentName: 'Historical name',
      description: 'Historical description',
    });
    expect(scoreQuery.andWhere).toHaveBeenCalledWith('snapshot.segmentId = :id', {
      id: segment.id,
    });
  });
  it('does not expose a shared catalog entry without an owned matching analysis', async () => {
    const { service, configQuery, scoreRepository } = fixture();
    configQuery.getOne.mockResolvedValue(null);

    await expect(service.findOne(segment.id, userId)).rejects.toThrow(NotFoundException);
    expect(scoreRepository.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('returns an empty latest summary if the user has not run any analysis', async () => {
    const { service, configRepository, scoreRepository } = fixture();
    configRepository.findOne.mockResolvedValue(null);
    await expect(service.findAll(userId)).resolves.toEqual([]);
    expect(scoreRepository.createQueryBuilder).not.toHaveBeenCalled();
  });
});
