import { AuditContext, AuditService } from '../audit/audit.service';
import {
  AnalysisClientSnapshot,
  AnalysisTransactionSnapshot,
} from './entities/analysis-snapshot.entity';
import { Injectable, BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, DataSource, SelectQueryBuilder, EntityManager } from 'typeorm';
import { RfmScore } from './entities/rfm-score.entity';
import { Segment } from './entities/segment.entity';
import { AnalysisConfig } from './entities/analysis-config.entity';
import { Transaction } from '../data/entities/transaction.entity';
import { IntelligenceService, unavailableInterpretation } from './intelligence.service';
import { AnalysisClientFilterDto, AnalysisHistoryQueryDto } from './dto/analysis-history-query.dto';
import {
  calculateClientMetrics,
  calculateRankScores,
  getInclusivePeriodDays,
  getScoreLevel,
  getSegmentName,
  LEGACY_RFM_TRANSACTION_RULES_VERSION,
  parseUtcCalendarDate,
  RFM_SCORING_METHOD_VERSION,
  RFM_TRANSACTION_RULES_VERSION,
} from './rfm-rules';

interface AnalyzeDto {
  startDate: string;
  endDate: string;
  quartilesCount?: number;
}

type SegmentIdentity = Pick<
  Segment,
  'id' | 'rfmPattern' | 'segmentName' | 'description' | 'createdAt'
>;

const MAX_ANALYSIS_TRANSACTIONS = 100_000;
const SCORE_WRITE_BATCH_SIZE = 500;

@Injectable()
export class RfmService {
  private readonly logger = new Logger(RfmService.name);
  private reportedAiUnavailable = false;

  constructor(
    @InjectRepository(RfmScore)
    private rfmScoreRepository: Repository<RfmScore>,
    @InjectRepository(Segment)
    private segmentRepository: Repository<Segment>,
    @InjectRepository(AnalysisConfig)
    private analysisConfigRepository: Repository<AnalysisConfig>,
    private readonly dataSource: DataSource,
    private readonly intelligenceService: IntelligenceService,
    private readonly audit: AuditService,
  ) {}

  async analyze(analyzeDto: AnalyzeDto, userId: number, context?: AuditContext) {
    const { startDate, endDate, quartilesCount = 5 } = analyzeDto;

    if (!Number.isInteger(quartilesCount) || quartilesCount < 3 || quartilesCount > 10) {
      throw new BadRequestException('Число квантилей должно быть целым числом от 3 до 10');
    }

    const start = this.parseDateOnly(startDate, 'Дата начала');
    const end = this.parseDateOnly(endDate, 'Дата окончания');
    const analysisPeriod = getInclusivePeriodDays(start, end);
    if (analysisPeriod === null) {
      throw new BadRequestException('Дата начала не может быть позже даты окончания.');
    }

    const fallback = unavailableInterpretation();

    // Persist the numeric result, segment catalog/links and fallback atomically.
    const { savedConfig, rfmScores, segmentSummaries } = await this.dataSource.transaction(
      'READ COMMITTED',
      async (manager) => {
        const transactions = await manager
          .getRepository(Transaction)
          .createQueryBuilder('transaction')
          .innerJoinAndSelect('transaction.client', 'client')
          .where('transaction.transactionDate BETWEEN :startDate AND :endDate', {
            startDate: startDate,
            endDate: endDate,
          })
          .andWhere('client.ownerUserId = :userId', { userId })
          .orderBy('transaction.id', 'ASC')
          .limit(MAX_ANALYSIS_TRANSACTIONS + 1)
          .getMany();

        const capturedAt = new Date();

        if (transactions.length > MAX_ANALYSIS_TRANSACTIONS) {
          throw new BadRequestException(
            `За период найдено более ${MAX_ANALYSIS_TRANSACTIONS} транзакций. Уточните период анализа.`,
          );
        }

        if (transactions.length === 0) {
          throw new BadRequestException('Нет транзакций за указанный период');
        }

        // Calculate RFM metrics for each client
        const clientMetrics = calculateClientMetrics(transactions, end);
        if (clientMetrics.length === 0) {
          throw new BadRequestException('Нет покупок для расчёта RFM за указанный период.');
        }
        const analyzedClients = new Set(clientMetrics.map((metric) => metric.clientId));
        const analyzedTransactions = transactions.filter(
          (transaction) =>
            transaction.transactionStatus !== 'cancelled' &&
            analyzedClients.has(transaction.clientId),
        );

        // Rank tied values as one group so duplicate metric values do not get
        // split across different RFM scores or collapse into an extreme score.
        const recencyScores = calculateRankScores(
          clientMetrics.map((metric) => metric.recency),
          quartilesCount,
          true,
        );
        const frequencyScores = calculateRankScores(
          clientMetrics.map((metric) => metric.frequency),
          quartilesCount,
          false,
        );
        const monetaryScores = calculateRankScores(
          clientMetrics.map((metric) => metric.monetary),
          quartilesCount,
          false,
        );

        // Ensure only observed segment patterns are present in the shared catalog.
        const patterns = [
          ...new Set(
            clientMetrics.map(
              (_, index) =>
                `${recencyScores[index]}${frequencyScores[index]}${monetaryScores[index]}`,
            ),
          ),
        ].sort();

        const configRepository = manager.getRepository(AnalysisConfig);
        const scoreRepository = manager.getRepository(RfmScore);
        const segments = await this.getOrCreateSegments(manager.getRepository(Segment), patterns);
        const segmentsByPattern = new Map(segments.map((segment) => [segment.rfmPattern, segment]));
        const analysisConfig = configRepository.create({
          userId,
          configName: `Анализ ${startDate} - ${endDate}`,
          analysisPeriod,
          periodStart: startDate,
          periodEnd: endDate,
          referenceDate: endDate,
          quartilesCount,
          scoringMethodVersion: RFM_SCORING_METHOD_VERSION,
          transactionRulesVersion: RFM_TRANSACTION_RULES_VERSION,
          aiInterpretation: fallback,
        });
        const config = await configRepository.save(analysisConfig);
        const scoreEntities = clientMetrics.map((metric, index) => {
          const rScore = recencyScores[index];
          const fScore = frequencyScores[index];
          const mScore = monetaryScores[index];
          return scoreRepository.create({
            clientId: metric.clientId,
            analysisConfigId: config.id,
            recencyDays: metric.recency,
            frequencyCount: metric.frequency,
            monetaryValue: metric.monetary,
            rScore,
            fScore,
            mScore,
            rfmSegment: `${rScore}${fScore}${mScore}`,
            analysisDate: new Date(),
          });
        });
        const savedScores = await scoreRepository.save(scoreEntities, {
          chunk: SCORE_WRITE_BATCH_SIZE,
        });

        const scoresByPattern = new Map<string, RfmScore[]>();
        for (const score of savedScores) {
          const grouped = scoresByPattern.get(score.rfmSegment) || [];
          grouped.push(score);
          scoresByPattern.set(score.rfmSegment, grouped);
        }
        for (const [pattern, groupedScores] of scoresByPattern) {
          const segment = segmentsByPattern.get(pattern);
          if (!segment) throw new Error('Missing segment for saved RFM scores');
          // TypeORM binds two parameters per link in a single insert.
          for (let offset = 0; offset < groupedScores.length; offset += SCORE_WRITE_BATCH_SIZE) {
            await scoreRepository
              .createQueryBuilder()
              .relation(RfmScore, 'segments')
              .of(groupedScores.slice(offset, offset + SCORE_WRITE_BATCH_SIZE))
              .add(segment);
          }
        }

        await this.saveSnapshots(
          manager,
          savedScores,
          analyzedTransactions,
          end,
          quartilesCount,
          segmentsByPattern,
        );
        config.snapshotStatus = 'complete';
        config.snapshotCapturedAt = capturedAt;
        const completed = await configRepository.update(config.id, {
          snapshotStatus: config.snapshotStatus ?? 'legacy',
          snapshotCapturedAt: capturedAt,
        });
        if (completed.affected !== 1) throw new Error('RFM snapshot could not be completed');

        await this.audit.append(
          { type: 'RFM_ANALYZE', outcome: 'success', context, subjectId: config.id },
          manager,
        );

        return {
          savedConfig: config,
          rfmScores: savedScores,
          segmentSummaries: this.summarizeSegments(savedScores, quartilesCount, segments),
        };
      },
    );

    // AI interpretation is optional and happens only after the numeric commit.
    // On any failure, return the fallback already persisted in that transaction.
    let interpretation = fallback;
    let aiResponded = false;
    try {
      const candidate = await this.intelligenceService.interpret(
        rfmScores.length,
        quartilesCount,
        segmentSummaries.map((segment) => ({
          segmentName: segment.segmentName,
          rfmPattern: segment.rfmPattern,
          clientCount: segment.clientCount,
          avgMonetary: Number(segment.avgMonetary),
        })),
      );
      aiResponded = true;
      await this.observeAiStatus(candidate.status, context);
      await this.dataSource.transaction(async (manager) => {
        if (candidate.status === 'available') {
          const updated = await manager
            .getRepository(AnalysisConfig)
            .update({ id: savedConfig.id, userId }, { aiInterpretation: candidate });
          if (updated.affected !== 1) throw new Error('Expected exactly one owned analysis update');
        }
        await this.audit.append(
          {
            type: 'RFM_INTERPRETATION',
            outcome: candidate.status === 'available' ? 'success' : 'unavailable',
            context,
            subjectId: savedConfig.id,
          },
          manager,
        );
      });
      interpretation = candidate;
    } catch {
      if (!aiResponded) await this.observeAiStatus('unavailable', context);
      try {
        await this.audit.append({
          type: 'RFM_INTERPRETATION',
          outcome: 'unavailable',
          context,
          subjectId: savedConfig.id,
        });
      } catch {
        // AuditService reports storage failures independently of the numeric result.
      }
      this.logger.warn('Не удалось сохранить интеллектуальную интерпретацию RFM-анализа');
    }

    return {
      analysisConfigId: savedConfig.id,
      analysisConfig: this.toPublicConfig(savedConfig),
      clientsAnalyzed: rfmScores.length,
      rfmScores: rfmScores.map((score) => ({
        clientId: score.clientId,
        rScore: score.rScore,
        fScore: score.fScore,
        mScore: score.mScore,
        rfmSegment: score.rfmSegment,
        recencyDays: score.recencyDays,
        frequencyCount: score.frequencyCount,
        monetaryValue: score.monetaryValue,
      })),
      segments: segmentSummaries,
      interpretation,
    };
  }

  private async observeAiStatus(status: 'available' | 'unavailable', context?: AuditContext) {
    if (status === 'available') {
      this.reportedAiUnavailable = false;
      return;
    }
    if (this.reportedAiUnavailable) return;
    this.reportedAiUnavailable = true;
    try {
      await this.audit.append({
        type: 'AI_SERVICE_UNAVAILABLE',
        outcome: 'unavailable',
        context: context ? { requestId: context.requestId } : undefined,
      });
    } catch {
      // The audit service reports storage failures independently.
    }
  }

  private async saveSnapshots(
    manager: EntityManager,
    scores: RfmScore[],
    transactions: Transaction[],
    referenceDate: Date,
    quartilesCount: number,
    segmentsByPattern: ReadonlyMap<string, Segment>,
  ) {
    const scoresForClient = new Map(scores.map((score) => [score.clientId, score]));
    const profiles = new Map<number, AnalysisClientSnapshot>();
    const purchases = transactions.map((transaction) => {
      const score = scoresForClient.get(transaction.clientId);
      if (!score || !transaction.client) throw new Error('Missing client for RFM snapshot');
      const client = transaction.client;
      if (!profiles.has(score.id)) {
        const segment = segmentsByPattern.get(score.rfmSegment);
        if (!segment) throw new Error('Missing segment for RFM snapshot');
        profiles.set(score.id, {
          segmentId: segment.id,
          segmentCreatedAt: segment.createdAt,
          rfmScoreId: score.id,
          clientExternalId: client.clientExternalId,
          fullName: client.fullName,
          email: client.email,
          phone: client.phone,
          clientType: client.clientType,
          clientCreatedAt: client.createdAt,
          clientUpdatedAt: client.updatedAt,
          segmentName: getSegmentName(score.rScore, score.fScore, score.mScore, quartilesCount),
          segmentDescription: this.getSegmentDescription(
            score.rScore,
            score.fScore,
            score.mScore,
            quartilesCount,
          ),
        });
      }
      return {
        rfmScoreId: score.id,
        sourceTransactionId: transaction.id,
        transactionDate: transaction.transactionDate,
        amount: transaction.amount,
        itemsCount: transaction.itemsCount,
        paymentMethod: transaction.paymentMethod,
        transactionStatus: transaction.transactionStatus ?? null,
        importBatchId: transaction.importBatchId ?? null,
      };
    });

    const capturedMetrics = calculateClientMetrics(
      purchases.map((purchase) => ({ ...purchase, clientId: purchase.rfmScoreId })),
      referenceDate,
    );
    const metricsForScore = new Map(capturedMetrics.map((metric) => [metric.clientId, metric]));
    if (
      profiles.size !== scores.length ||
      scores.some((score) => {
        const metric = metricsForScore.get(score.id);
        return (
          !metric ||
          metric.frequency !== score.frequencyCount ||
          metric.recency !== score.recencyDays ||
          Math.round(metric.monetary * 100) !== Math.round(Number(score.monetaryValue) * 100)
        );
      })
    ) {
      throw new Error('RFM snapshot does not match persisted scores');
    }

    const profileRows = [...profiles.values()];
    for (let offset = 0; offset < profileRows.length; offset += SCORE_WRITE_BATCH_SIZE) {
      await manager.insert(
        AnalysisClientSnapshot,
        profileRows.slice(offset, offset + SCORE_WRITE_BATCH_SIZE),
      );
    }
    for (let offset = 0; offset < purchases.length; offset += SCORE_WRITE_BATCH_SIZE) {
      await manager.insert(
        AnalysisTransactionSnapshot,
        purchases.slice(offset, offset + SCORE_WRITE_BATCH_SIZE),
      );
    }
  }
  private parseDateOnly(value: string, label: string): Date {
    const date = parseUtcCalendarDate(value);
    if (!date) {
      throw new BadRequestException(`${label} должна быть существующей датой в формате ГГГГ-ММ-ДД`);
    }
    return date;
  }

  async getAnalysisHistory(query: AnalysisHistoryQueryDto, userId: number) {
    const periodStart = query.periodStart
      ? this.parseDateOnly(query.periodStart, 'Дата начала фильтра')
      : undefined;
    const periodEnd = query.periodEnd
      ? this.parseDateOnly(query.periodEnd, 'Дата окончания фильтра')
      : undefined;
    if (periodStart && periodEnd && periodStart > periodEnd) {
      throw new BadRequestException('Дата начала фильтра должна быть раньше даты окончания');
    }

    const page = query.page || 1;
    const pageSize = query.pageSize || 20;
    const historyQuery = this.analysisConfigRepository
      .createQueryBuilder('config')
      .where('config.userId = :userId', { userId });
    if (periodStart) {
      historyQuery.andWhere('config.periodEnd >= :periodStart', {
        periodStart: query.periodStart,
      });
    }
    if (periodEnd) {
      historyQuery.andWhere('config.periodStart <= :periodEnd', {
        periodEnd: query.periodEnd,
      });
    }

    const [configs, total] = await historyQuery
      .orderBy('config.createdAt', 'DESC')
      .addOrderBy('config.id', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    const scoresByConfig = new Map<number, number>();
    if (configs.length) {
      const counts = await this.rfmScoreRepository
        .createQueryBuilder('score')
        .leftJoin('score.client', 'client')
        .select('score.analysisConfigId', 'configId')
        .addSelect('COUNT(score.id)', 'clientCount')
        .where('score.analysisConfigId IN (:...ids)', { ids: configs.map((config) => config.id) })
        .andWhere('(client.ownerUserId = :userId OR score.analysisConfigId = ANY(:completeIds))', {
          userId,
          completeIds: configs
            .filter((config) => config.snapshotStatus === 'complete')
            .map((config) => config.id),
        })
        .groupBy('score.analysisConfigId')
        .getRawMany();
      counts.forEach((row) => scoresByConfig.set(Number(row.configId), Number(row.clientCount)));
    }

    return {
      items: configs.map((config) => {
        const clientsAnalyzed = scoresByConfig.get(config.id) || 0;
        return {
          ...this.toPublicConfig(config),
          clientsAnalyzed,
          status: clientsAnalyzed > 0 ? 'completed' : 'incomplete',
        };
      }),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getAnalysisClients(
    analysisConfigId: number,
    userId: number,
    filters: AnalysisClientFilterDto,
  ) {
    const config = await this.analysisConfigRepository.findOne({
      where: { id: analysisConfigId, userId },
    });
    if (!config) throw new NotFoundException('Анализ не найден');

    this.validateClientFilters(filters, config.quartilesCount);
    const filteredQuery = this.buildFilteredScoresQuery(config, userId, filters);
    const page = filters.page || 1;
    const pageSize = filters.pageSize || 25;
    const totalClients = await filteredQuery.clone().getCount();
    const totalMonetaryRow = await filteredQuery
      .clone()
      .select('COALESCE(SUM(score.monetaryValue), 0)', 'totalMonetary')
      .getRawOne();
    const totalMonetary = Number(totalMonetaryRow?.totalMonetary || 0);

    const complete = config.snapshotStatus === 'complete';
    const segmentQuery = filteredQuery
      .clone()
      .select('score.rfmSegment', 'rfmPattern')
      .addSelect('score.rScore', 'rScore')
      .addSelect('score.fScore', 'fScore')
      .addSelect('score.mScore', 'mScore')
      .addSelect('COUNT(score.id)', 'clientCount')
      .addSelect('SUM(score.monetaryValue)', 'monetaryTotal')
      .addSelect('AVG(score.monetaryValue)', 'avgMonetary')
      .groupBy('score.rfmSegment')
      .addGroupBy('score.rScore')
      .addGroupBy('score.fScore')
      .addGroupBy('score.mScore');
    if (complete) segmentQuery.addSelect('MIN(client.segmentName)', 'segmentName');
    const rawSegments = await segmentQuery.getRawMany();

    const segments = rawSegments
      .map((row) => {
        const clientCount = Number(row.clientCount);
        const monetaryTotal = Number(row.monetaryTotal);
        return {
          rfmPattern: row.rfmPattern,
          rScore: Number(row.rScore),
          fScore: Number(row.fScore),
          mScore: Number(row.mScore),
          segmentName:
            row.segmentName ??
            getSegmentName(
              Number(row.rScore),
              Number(row.fScore),
              Number(row.mScore),
              config.quartilesCount,
            ),
          clientCount,
          clientShare: totalClients ? Number(((clientCount / totalClients) * 100).toFixed(1)) : 0,
          monetaryTotal,
          monetaryShare:
            totalMonetary > 0 ? Number(((monetaryTotal / totalMonetary) * 100).toFixed(1)) : null,
          avgMonetary: Number(row.avgMonetary),
        };
      })
      .sort((a, b) => b.clientCount - a.clientCount);

    const scorePage = filteredQuery
      .clone()
      .skip((page - 1) * pageSize)
      .take(pageSize);
    if (complete) {
      scorePage
        .orderBy('client.fullName', 'ASC', 'NULLS LAST')
        .addOrderBy('client.clientExternalId', 'ASC');
    }
    const scores = await scorePage.addOrderBy('score.id', 'ASC').getMany();

    return {
      analysisConfig: this.toPublicConfig(config),
      filters: this.toPublicFilters(filters),
      totalClients,
      totalMonetary,
      page,
      pageSize,
      totalPages: Math.ceil(totalClients / pageSize),
      segments,
      scores: scores.map((score) => ({
        id: score.id,
        clientId: score.clientId,
        clientExternalId: score.clientSnapshot?.clientExternalId || '',
        fullName: score.clientSnapshot?.fullName || '',
        recencyDays: score.recencyDays,
        frequencyCount: score.frequencyCount,
        monetaryValue: Number(score.monetaryValue),
        rScore: score.rScore,
        fScore: score.fScore,
        mScore: score.mScore,
        rfmSegment: score.rfmSegment,
      })),
    };
  }

  async getAnalysisClient(analysisConfigId: number, clientId: number, userId: number) {
    const config = await this.analysisConfigRepository.findOne({
      where: { id: analysisConfigId, userId },
    });
    if (!config) throw new NotFoundException('Анализ не найден');

    const score = await this.buildHistoricalScoresQuery(config, userId)
      .andWhere('score.clientId = :clientId', { clientId })
      .getOne();
    if (!score) throw new NotFoundException('Клиент не найден в выбранном анализе');

    const snapshot = score.clientSnapshot;
    const complete = config.snapshotStatus === 'complete';
    const [transactions, transactionsTotal] = complete
      ? await this.dataSource.getRepository(AnalysisTransactionSnapshot).findAndCount({
          where: { rfmScoreId: score.id },
          order: { transactionDate: 'DESC', sourceTransactionId: 'DESC' },
          take: 100,
        })
      : ([[], null] as const);

    return {
      analysisConfig: this.toPublicConfig(config),
      clientSource: snapshot ? 'snapshot' : 'unavailable',
      transactionSource: complete ? 'snapshot' : 'unavailable',
      client: {
        id: score.clientId,
        clientExternalId: snapshot?.clientExternalId ?? '',
        fullName: snapshot?.fullName ?? null,
        email: snapshot?.email ?? null,
        phone: snapshot?.phone ?? null,
        clientType: snapshot?.clientType ?? null,
      },
      rfm: {
        recencyDays: score.recencyDays,
        frequencyCount: score.frequencyCount,
        monetaryValue: Number(score.monetaryValue),
        rScore: score.rScore,
        fScore: score.fScore,
        mScore: score.mScore,
        rfmPattern: score.rfmSegment,
        segmentName:
          snapshot?.segmentName ??
          getSegmentName(score.rScore, score.fScore, score.mScore, config.quartilesCount),
      },
      transactions: transactions.map((transaction) => ({
        id: transaction.sourceTransactionId,
        transactionDate: transaction.transactionDate,
        amount: Number(transaction.amount),
        itemsCount: transaction.itemsCount,
        paymentMethod: transaction.paymentMethod,
        transactionStatus: transaction.transactionStatus ?? null,
        importBatchId: transaction.importBatchId ?? null,
      })),
      transactionsTotal,
      transactionsTruncated: transactionsTotal !== null && transactionsTotal > transactions.length,
    };
  }

  private buildHistoricalScoresQuery(config: AnalysisConfig, userId: number) {
    const query = this.rfmScoreRepository
      .createQueryBuilder('score')
      .where('score.analysisConfigId = :analysisConfigId', { analysisConfigId: config.id });
    if (config.snapshotStatus === 'complete') {
      return query.innerJoinAndMapOne(
        'score.clientSnapshot',
        AnalysisClientSnapshot,
        'client',
        'client.rfmScoreId = score.id',
      );
    }
    return query
      .innerJoin('score.client', 'ownerClient')
      .andWhere('ownerClient.ownerUserId = :userId', { userId });
  }

  private buildFilteredScoresQuery(
    config: AnalysisConfig,
    userId: number,
    filters: AnalysisClientFilterDto,
  ): SelectQueryBuilder<RfmScore> {
    const query = this.buildHistoricalScoresQuery(config, userId);
    if (filters.segmentPattern) {
      query.andWhere('score.rfmSegment = :segmentPattern', {
        segmentPattern: filters.segmentPattern,
      });
    }
    for (const [key, column] of [
      ['minR', 'score.rScore'],
      ['maxR', 'score.rScore'],
      ['minF', 'score.fScore'],
      ['maxF', 'score.fScore'],
      ['minM', 'score.mScore'],
      ['maxM', 'score.mScore'],
    ] as const) {
      const value = filters[key];
      if (value !== undefined) {
        const operator = key.startsWith('min') ? '>=' : '<=';
        query.andWhere(`${column} ${operator} :${key}`, { [key]: value });
      }
    }
    const search = filters.search?.trim();
    if (search && config.snapshotStatus !== 'complete') query.andWhere('1 = 0');
    if (search && config.snapshotStatus === 'complete') {
      query.andWhere(
        '(client.fullName ILIKE :search OR client.clientExternalId ILIKE :search OR client.email ILIKE :search)',
        { search: `%${search}%` },
      );
    }
    return query;
  }

  private validateClientFilters(filters: AnalysisClientFilterDto, quartilesCount: number) {
    for (const dimension of ['R', 'F', 'M'] as const) {
      const minimum = filters[`min${dimension}`];
      const maximum = filters[`max${dimension}`];
      if (
        (minimum !== undefined && minimum > quartilesCount) ||
        (maximum !== undefined && maximum > quartilesCount)
      ) {
        throw new BadRequestException(`Оценка ${dimension} не может превышать ${quartilesCount}`);
      }
      if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
        throw new BadRequestException(`Минимальная оценка ${dimension} больше максимальной`);
      }
    }
  }

  private toPublicFilters(filters: AnalysisClientFilterDto) {
    return {
      search: filters.search || '',
      segmentPattern: filters.segmentPattern || '',
      minR: filters.minR ?? null,
      maxR: filters.maxR ?? null,
      minF: filters.minF ?? null,
      maxF: filters.maxF ?? null,
      minM: filters.minM ?? null,
      maxM: filters.maxM ?? null,
    };
  }

  private async getOrCreateSegments(
    repository: Repository<Segment>,
    patterns: string[],
  ): Promise<Segment[]> {
    // Deterministic order prevents opposite lock acquisition orders when analyses
    // concurrently insert overlapping keys into the shared unique catalog.
    await repository
      .createQueryBuilder()
      .insert()
      .into(Segment)
      .values(
        patterns.map((rfmPattern) => ({
          segmentName: `RFM pattern (${rfmPattern})`,
          rfmPattern,
          description: 'Уровни сегмента определяются числом квантилей конкретного анализа.',
        })),
      )
      .orIgnore()
      .execute();

    // Conflict-safe insert may have skipped rows (e.g. another transaction
    // created them). Always read by exact pattern and reject incomplete sets.
    const segments = await repository.find({ where: { rfmPattern: In(patterns) } });
    const foundPatterns = new Set(segments.map((segment) => segment.rfmPattern));
    if (
      segments.length !== patterns.length ||
      patterns.some((pattern) => !foundPatterns.has(pattern))
    ) {
      throw new Error('Incomplete RFM segment catalog');
    }
    return segments;
  }

  private getSegmentDescription(r: number, f: number, m: number, max: number): string {
    const rLevel = getScoreLevel(r, max);
    const fLevel = getScoreLevel(f, max);
    const mLevel = getScoreLevel(m, max);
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

  async getResults(analysisConfigId: number, userId: number) {
    const config = await this.analysisConfigRepository.findOne({
      where: { id: analysisConfigId, userId },
    });

    if (!config) {
      throw new NotFoundException('Анализ не найден');
    }

    const complete = config.snapshotStatus === 'complete';
    const query = this.buildHistoricalScoresQuery(config, userId);
    if (!complete) query.leftJoinAndSelect('score.segments', 'segments');
    const scores = await query.getMany();
    const allScoreCount = await this.rfmScoreRepository.count({ where: { analysisConfigId } });
    const segmentSummaries = await this.buildSegmentSummaries(scores, config);
    const summariesByPattern = new Map(
      segmentSummaries.map((segment) => [segment.rfmPattern, segment]),
    );
    return {
      analysisConfig: this.toPublicConfig(config),
      rfmScores: scores.map(({ clientSnapshot, segments, ...score }) => ({
        ...score,
        client: clientSnapshot
          ? {
              id: score.clientId,
              ownerUserId: userId,
              clientExternalId: clientSnapshot.clientExternalId,
              fullName: clientSnapshot.fullName,
              email: clientSnapshot.email,
              phone: clientSnapshot.phone,
              clientType: clientSnapshot.clientType,
              createdAt: clientSnapshot.clientCreatedAt,
              updatedAt: clientSnapshot.clientUpdatedAt,
            }
          : null,
        segments: clientSnapshot ? [summariesByPattern.get(score.rfmSegment)] : segments,
      })),
      segments: segmentSummaries,
      // Legacy analyses may have been calculated from shared client data. Do not
      // expose their aggregate interpretation when some scored clients are not owned
      // by the requesting account after the ownership migration.
      interpretation: scores.length === allScoreCount ? config.aiInterpretation : null,
    };
  }

  private toPublicConfig(config: AnalysisConfig) {
    return {
      id: config.id,
      configName: config.configName,
      createdAt: config.createdAt,
      periodStart: config.periodStart,
      periodEnd: config.periodEnd,
      referenceDate: config.referenceDate,
      analysisPeriod: config.analysisPeriod,
      quartilesCount: config.quartilesCount,
      scoringMethodVersion: config.scoringMethodVersion,
      transactionRulesVersion:
        config.transactionRulesVersion ?? LEGACY_RFM_TRANSACTION_RULES_VERSION,
      snapshotStatus: config.snapshotStatus ?? 'legacy',
      snapshotCapturedAt: config.snapshotCapturedAt ?? null,
    };
  }

  async getSegments(userId: number) {
    const latestConfig = await this.analysisConfigRepository.findOne({
      where: { userId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });

    if (!latestConfig) {
      return [];
    }

    const scores = await this.buildHistoricalScoresQuery(latestConfig, userId).getMany();

    return this.buildSegmentSummaries(scores, latestConfig);
  }

  private async buildSegmentSummaries(scores: RfmScore[], config: AnalysisConfig) {
    if (!scores.length) return [];

    if (config.snapshotStatus === 'complete') {
      const byPattern = new Map<string, SegmentIdentity>();
      for (const score of scores) {
        const captured = score.clientSnapshot;
        if (!captured || byPattern.has(score.rfmSegment)) continue;
        byPattern.set(score.rfmSegment, {
          id: captured.segmentId,
          rfmPattern: score.rfmSegment,
          segmentName: captured.segmentName,
          description: captured.segmentDescription,
          createdAt: captured.segmentCreatedAt,
        });
      }
      return this.summarizeSegments(scores, config.quartilesCount, [...byPattern.values()]);
    }

    const patterns = [...new Set(scores.map((score) => score.rfmSegment))];
    const segments = await this.segmentRepository.find({
      where: { rfmPattern: In(patterns) },
    });
    return this.summarizeSegments(scores, config.quartilesCount, segments);
  }

  private summarizeSegments(
    scores: RfmScore[],
    quartilesCount: number,
    segments: SegmentIdentity[],
  ) {
    const scoresByPattern = new Map<string, RfmScore[]>();
    for (const score of scores) {
      const group = scoresByPattern.get(score.rfmSegment) || [];
      group.push(score);
      scoresByPattern.set(score.rfmSegment, group);
    }
    return segments.map((segment) => {
      const segmentScores = scoresByPattern.get(segment.rfmPattern) || [];
      const totalMonetaryCents = segmentScores.reduce(
        (sum, score) => sum + Math.round(Number(score.monetaryValue) * 100),
        0,
      );
      const representative = segmentScores[0];

      return {
        ...segment,
        segmentName:
          representative.clientSnapshot?.segmentName ??
          getSegmentName(
            representative.rScore,
            representative.fScore,
            representative.mScore,
            quartilesCount,
          ),
        description:
          representative.clientSnapshot?.segmentDescription ??
          this.getSegmentDescription(
            representative.rScore,
            representative.fScore,
            representative.mScore,
            quartilesCount,
          ),
        clientCount: segmentScores.length,
        avgMonetary: totalMonetaryCents / segmentScores.length / 100,
      };
    });
  }
}
