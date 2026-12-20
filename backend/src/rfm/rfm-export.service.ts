import { Injectable, NotFoundException } from '@nestjs/common';
import { IsIn } from 'class-validator';
import { DataSource } from 'typeorm';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AnalysisClientFilterDto } from './dto/analysis-history-query.dto';
import { AnalysisConfig } from './entities/analysis-config.entity';
import { RfmService } from './rfm.service';

export class RfmExportQuery extends AnalysisClientFilterDto {
  @IsIn(['csv', 'json'], { message: 'Выберите формат выгрузки CSV или JSON.' })
  format: 'csv' | 'json';
}

function csvCell(value: string | number | null, protectFormula = false): string {
  let text = String(value ?? '');
  if (protectFormula && /^\s*[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

@Injectable()
export class RfmExportService {
  constructor(
    private readonly rfm: RfmService,
    private readonly audit: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  async generate(id: number, userId: number, query: RfmExportQuery, context: AuditContext) {
    const config = await this.dataSource.getRepository(AnalysisConfig).findOneBy({ id, userId });
    if (!config) throw new NotFoundException('Анализ не найден');
    const { format, ...filters } = query;
    await this.audit.append({
      type: 'RFM_EXPORT_REQUEST',
      outcome: 'success',
      context,
      subjectId: id,
      metadata: { format },
    });
    const result = await this.rfm.getAnalysisClients(id, userId, {
      ...filters,
      page: 1,
      pageSize: 100_000,
    });
    const { analysisConfig: analysis, scores, totalClients, totalMonetary } = result;
    const exportedAt = new Date().toISOString();
    const fileName =
      ['rfm_analysis', id, analysis.periodStart || 'legacy', analysis.periodEnd || 'legacy'].join(
        '_',
      ) +
      '.' +
      format;
    const content =
      format === 'csv'
        ? this.csv(result, exportedAt)
        : JSON.stringify(
            {
              exportedAt,
              analysis,
              filters: result.filters,
              totalClients,
              totalMonetary,
              units: { monetary: 'BYN', recency: 'days', frequency: 'transactions' },
              clients: scores,
            },
            null,
            2,
          );
    await this.audit.append({
      type: 'RFM_EXPORT_GENERATED',
      outcome: 'success',
      context,
      subjectId: id,
      metadata: { format, rows: scores.length },
    });
    return { fileName, content, format };
  }

  private csv(result: Awaited<ReturnType<RfmService['getAnalysisClients']>>, exportedAt: string) {
    const { analysisConfig: analysis, scores } = result;
    const metadata = [
      ['Анализ', analysis.configName],
      ['ID анализа', analysis.id],
      ['Дата запуска', new Date(analysis.createdAt).toISOString()],
      ['Период', (analysis.periodStart || '—') + ' — ' + (analysis.periodEnd || '—')],
      ['Дата отсчёта Recency', analysis.referenceDate || '—'],
      ['Количество квантилей', analysis.quartilesCount],
      ['Версия расчёта', analysis.scoringMethodVersion],
      ['Правила учёта операций', analysis.transactionRulesVersion],
      ['Статус снимка', analysis.snapshotStatus],
      [
        'Время снимка',
        analysis.snapshotCapturedAt ? new Date(analysis.snapshotCapturedAt).toISOString() : '',
      ],
      ['Дата экспорта', exportedAt],
      ['Применённые фильтры', JSON.stringify(result.filters)],
      [],
    ];
    const headers = [
      'ID клиента',
      'Имя клиента',
      'Recency (дней)',
      'Frequency (транзакций)',
      'Monetary (BYN)',
      'Оценка R',
      'Оценка F',
      'Оценка M',
      'RFM-паттерн',
    ];
    const rows = scores.map((score) =>
      [
        csvCell(score.clientExternalId, true),
        csvCell(score.fullName, true),
        csvCell(score.recencyDays),
        csvCell(score.frequencyCount),
        csvCell(score.monetaryValue),
        csvCell(score.rScore),
        csvCell(score.fScore),
        csvCell(score.mScore),
        csvCell(score.rfmSegment, true),
      ].join(';'),
    );
    return (
      '\uFEFF' +
      [
        ...metadata.map((row) =>
          row.map((cell) => csvCell(cell, typeof cell === 'string')).join(';'),
        ),
        headers.map((cell) => csvCell(cell, true)).join(';'),
        ...rows,
      ].join('\r\n')
    );
  }
}
