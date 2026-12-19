import { AnalysisClientSnapshot } from '../rfm/entities/analysis-snapshot.entity';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Segment } from '../rfm/entities/segment.entity';
import { AnalysisConfig } from '../rfm/entities/analysis-config.entity';
import { RfmScore } from '../rfm/entities/rfm-score.entity';
import { getScoreLevel, getSegmentName } from '../rfm/rfm-rules';

type SegmentIdentity = Pick<
  Segment,
  'id' | 'rfmPattern' | 'segmentName' | 'description' | 'createdAt'
>;

@Injectable()
export class SegmentsService {
  constructor(
    @InjectRepository(Segment)
    private segmentRepository: Repository<Segment>,
    @InjectRepository(AnalysisConfig)
    private analysisConfigRepository: Repository<AnalysisConfig>,
    @InjectRepository(RfmScore)
    private rfmScoreRepository: Repository<RfmScore>,
  ) {}

  async findAll(userId: number) {
    const config = await this.getLatestConfig(userId);
    if (!config) return [];

    const scores = await this.scoresForConfig(config, userId).getMany();
    return this.summarizeSegments(scores, config);
  }

  async findOne(id: number, userId: number) {
    const liveSegment = await this.segmentRepository.findOne({ where: { id } });

    // A complete analysis owns its frozen segment identity. A legacy analysis
    // can refer only to a currently known pattern and owned client scores.
    const config = await this.analysisConfigRepository
      .createQueryBuilder('config')
      .innerJoin('config.rfmScores', 'score')
      .leftJoin(AnalysisClientSnapshot, 'snapshot', 'snapshot.rfmScoreId = score.id')
      .leftJoin('score.client', 'client')
      .where('config.userId = :userId', { userId })
      .andWhere(
        "((config.snapshotStatus = 'complete' AND snapshot.segmentId = :id) OR " +
          "(config.snapshotStatus = 'legacy' AND client.ownerUserId = :userId AND score.rfmSegment = :pattern))",
        { id, pattern: liveSegment?.rfmPattern ?? null },
      )
      .orderBy('config.createdAt', 'DESC')
      .addOrderBy('config.id', 'DESC')
      .take(1)
      .getOne();
    if (!config) throw new NotFoundException('Сегмент не найден');

    const query = this.scoresForConfig(config, userId);
    if (config.snapshotStatus === 'complete') {
      query.andWhere('snapshot.segmentId = :id', { id });
    } else {
      query.andWhere('score.rfmSegment = :pattern', { pattern: liveSegment?.rfmPattern ?? null });
    }
    const scores = await query.getMany();
    if (!scores.length) throw new NotFoundException('Сегмент не найден');
    const segment = this.capturedSegment(scores[0]) ?? liveSegment;
    if (!segment) throw new NotFoundException('Сегмент не найден');

    return this.summarizeSegment(segment, scores, config.quartilesCount);
  }
  async getSegmentStats(userId: number) {
    return (await this.findAll(userId)).map((summary) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Stats return the segment summary without individual scores.
      const { rfmScores, ...segment } = summary;
      return segment;
    });
  }

  private scoresForConfig(config: AnalysisConfig, userId: number) {
    const query = this.rfmScoreRepository
      .createQueryBuilder('score')
      .where('score.analysisConfigId = :configId', { configId: config.id });
    if (config.snapshotStatus === 'complete') {
      return query.innerJoinAndMapOne(
        'score.clientSnapshot',
        AnalysisClientSnapshot,
        'snapshot',
        'snapshot.rfmScoreId = score.id',
      );
    }
    return query
      .innerJoin('score.client', 'client')
      .andWhere('client.ownerUserId = :userId', { userId });
  }

  private async getLatestConfig(userId: number) {
    return this.analysisConfigRepository.findOne({
      where: { userId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }

  private capturedSegment(score: RfmScore): SegmentIdentity | undefined {
    const snapshot = score.clientSnapshot;
    if (!snapshot) return undefined;
    return {
      id: snapshot.segmentId,
      rfmPattern: score.rfmSegment,
      segmentName: snapshot.segmentName,
      description: snapshot.segmentDescription,
      createdAt: snapshot.segmentCreatedAt,
    };
  }

  private async summarizeSegments(scores: RfmScore[], config: AnalysisConfig) {
    if (!scores.length) return [];
    const groups = new Map<string, RfmScore[]>();
    for (const score of scores) {
      const group = groups.get(score.rfmSegment);
      if (group) group.push(score);
      else groups.set(score.rfmSegment, [score]);
    }
    const segments =
      config.snapshotStatus === 'complete'
        ? [...groups.values()].map((group) => this.capturedSegment(group[0]))
        : await this.segmentRepository
            .createQueryBuilder('segment')
            .where('segment.rfmPattern IN (:...patterns)', { patterns: [...groups.keys()] })
            .getMany();
    return segments.map((segment) => {
      if (!segment) throw new Error('Missing captured segment identity');
      return this.summarizeSegment(segment, groups.get(segment.rfmPattern)!, config.quartilesCount);
    });
  }

  private summarizeSegment(segment: SegmentIdentity, scores: RfmScore[], quartilesCount: number) {
    // Every score for a pattern has the same R/F/M triplet. Use the actual
    // values rather than splitting the pattern (which may contain score 10).
    const { rScore, fScore, mScore, clientSnapshot } = scores[0];
    const monetaryCents = scores.reduce(
      (sum, score) => sum + Math.round(Number(score.monetaryValue) * 100),
      0,
    );
    return {
      ...segment,
      segmentName:
        clientSnapshot?.segmentName ?? getSegmentName(rScore, fScore, mScore, quartilesCount),
      description:
        clientSnapshot?.segmentDescription ??
        this.getSegmentDescription(rScore, fScore, mScore, quartilesCount),
      clientCount: scores.length,
      avgMonetary: monetaryCents / (100 * scores.length),
      rfmScores: scores.map(({ clientSnapshot: profile, ...score }) =>
        profile
          ? {
              ...score,
              client: {
                id: score.clientId,
                clientExternalId: profile.clientExternalId,
                fullName: profile.fullName,
                email: profile.email,
                phone: profile.phone,
                clientType: profile.clientType,
                createdAt: profile.clientCreatedAt,
                updatedAt: profile.clientUpdatedAt,
              },
            }
          : score,
      ),
    };
  }

  private getSegmentDescription(r: number, f: number, m: number, quartilesCount: number): string {
    const rLevel = getScoreLevel(r, quartilesCount);
    const fLevel = getScoreLevel(f, quartilesCount);
    const mLevel = getScoreLevel(m, quartilesCount);

    if (rLevel === 'high' && fLevel === 'high' && mLevel === 'high') {
      return 'Лояльные клиенты - покупают часто, много и недавно';
    }
    if (rLevel === 'low' && fLevel === 'high' && mLevel === 'high') {
      return 'Клиенты в зоне риска - покупали часто и много, но давно';
    }
    if (rLevel === 'high' && fLevel === 'low' && mLevel === 'high') {
      return 'Новые ценные клиенты - недавно начали покупать, но много';
    }
    if (rLevel === 'low' && fLevel === 'low' && mLevel === 'low') {
      return 'Потерянные клиенты - покупали редко, мало и давно';
    }
    return 'Обычный сегмент';
  }
}
