import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { QueryInteger } from '../common/decorators/query-integer.decorator';
import { IsOptional, Matches } from 'class-validator';
import { DataSource, In } from 'typeorm';
import { AnalysisConfig } from './entities/analysis-config.entity';
import { getSegmentName, LEGACY_RFM_TRANSACTION_RULES_VERSION } from './rfm-rules';

export class RfmComparisonQuery {
  @QueryInteger('Исходный анализ', 1, 2147483647)
  fromId: number;

  @QueryInteger('Целевой анализ', 1, 2147483647)
  toId: number;
}

export class RfmComparisonClientsQuery extends RfmComparisonQuery {
  @IsOptional()
  @Matches(/^(?:10|[1-9]){3}$/)
  fromPattern?: string;

  @IsOptional()
  @Matches(/^(?:10|[1-9]){3}$/)
  toPattern?: string;

  @IsOptional()
  @QueryInteger('Страница', 1, 10000)
  page = 1;

  @IsOptional()
  @QueryInteger('Размер страницы', 1, 100)
  pageSize = 25;
}

const savedScores = `
  SELECT score.client_id, score.analysis_config_id, score.rfm_segment AS pattern,
         score.r_score, score.f_score, score.m_score,
         snapshot.segment_name, snapshot.client_external_id, snapshot.full_name
  FROM rfm_scores score
  JOIN analysis_configs config ON config.id = score.analysis_config_id AND config.user_id = $3
  LEFT JOIN analysis_client_snapshots snapshot
    ON snapshot.rfm_score_id = score.id AND config.snapshot_status = 'complete'
  WHERE score.analysis_config_id IN ($1, $2)
    AND (config.snapshot_status = 'complete' OR EXISTS (
      SELECT 1 FROM clients client WHERE client.id = score.client_id AND client.owner_user_id = $3
    ))
`;

const pairs = `
  WITH scores AS (${savedScores}),
       source AS (SELECT * FROM scores WHERE analysis_config_id = $1),
       target AS (SELECT * FROM scores WHERE analysis_config_id = $2)
`;

interface TransitionRow {
  fromPattern: string | null;
  toPattern: string | null;
  fromName: string | null;
  toName: string | null;
  fromR: number | null;
  fromF: number | null;
  fromM: number | null;
  toR: number | null;
  toF: number | null;
  toM: number | null;
  count: number;
}

@Injectable()
export class RfmComparisonService {
  constructor(private readonly dataSource: DataSource) {}

  async compare(userId: number, query: RfmComparisonQuery) {
    const { from, to } = await this.getOwnedPair(userId, query);
    const rows: TransitionRow[] = await this.dataSource.query(
      `
      ${pairs}
      SELECT source.pattern AS "fromPattern", target.pattern AS "toPattern",
             MIN(source.segment_name) AS "fromName", MIN(target.segment_name) AS "toName",
             MIN(source.r_score) AS "fromR", MIN(source.f_score) AS "fromF",
             MIN(source.m_score) AS "fromM", MIN(target.r_score) AS "toR",
             MIN(target.f_score) AS "toF", MIN(target.m_score) AS "toM",
             COUNT(*)::int AS count
      FROM source FULL OUTER JOIN target USING (client_id)
      GROUP BY source.pattern, target.pattern
      ORDER BY count DESC, source.pattern NULLS FIRST, target.pattern NULLS FIRST
      `,
      [from.id, to.id, userId],
    );

    return {
      from: this.summary(from),
      to: this.summary(to),
      quartilesDiffer: from.quartilesCount !== to.quartilesCount,
      transactionRulesDiffer: from.transactionRulesVersion !== to.transactionRulesVersion,
      transitions: rows.map((row) => ({
        fromPattern: row.fromPattern,
        toPattern: row.toPattern,
        fromName:
          row.fromName ??
          (row.fromR === null
            ? null
            : getSegmentName(row.fromR, row.fromF!, row.fromM!, from.quartilesCount)),
        toName:
          row.toName ??
          (row.toR === null
            ? null
            : getSegmentName(row.toR, row.toF!, row.toM!, to.quartilesCount)),
        count: row.count,
      })),
    };
  }

  async clients(userId: number, query: RfmComparisonClientsQuery) {
    const { from, to } = await this.getOwnedPair(userId, query);
    const { fromPattern, toPattern, page, pageSize } = query;
    if (!fromPattern && !toPattern) throw new BadRequestException('Укажите переход сегмента.');

    const [result] = await this.dataSource.query(
      `
      ${pairs},
      matching AS (
        SELECT COALESCE(target.client_id, source.client_id) AS "clientId",
               CASE WHEN target.client_external_id IS NOT NULL THEN target.client_external_id
                    ELSE source.client_external_id END AS "clientExternalId",
               CASE WHEN target.client_external_id IS NOT NULL THEN target.full_name
                    ELSE source.full_name END AS "fullName"
        FROM source FULL OUTER JOIN target USING (client_id)
        WHERE source.pattern IS NOT DISTINCT FROM $4::text
          AND target.pattern IS NOT DISTINCT FROM $5::text
      ),
      page_rows AS (
        SELECT * FROM matching ORDER BY "clientId" LIMIT $6 OFFSET $7
      )
      SELECT COALESCE((SELECT json_agg(page_rows ORDER BY "clientId") FROM page_rows), '[]'::json) AS items,
             (SELECT count(*)::int FROM matching) AS total
      `,
      [
        from.id,
        to.id,
        userId,
        fromPattern ?? null,
        toPattern ?? null,
        pageSize,
        (page - 1) * pageSize,
      ],
    );
    return { ...result, page, pageSize };
  }

  private async getOwnedPair(userId: number, { fromId, toId }: RfmComparisonQuery) {
    const configs = await this.dataSource.getRepository(AnalysisConfig).find({
      where: { userId, id: In([fromId, toId]) },
    });
    const from = configs.find((config) => config.id === fromId);
    const to = configs.find((config) => config.id === toId);
    if (!from || !to) throw new NotFoundException('Анализ не найден.');
    if (from.id === to.id) throw new BadRequestException('Выберите два разных анализа.');
    return { from, to };
  }

  private summary({
    id,
    configName,
    quartilesCount,
    snapshotStatus,
    transactionRulesVersion,
  }: AnalysisConfig) {
    return {
      id,
      configName,
      quartilesCount,
      snapshotStatus,
      transactionRulesVersion: transactionRulesVersion ?? LEGACY_RFM_TRANSACTION_RULES_VERSION,
    };
  }
}
