import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { DataSource } from 'typeorm';
import { Public } from './common/decorators/public.decorator';
import { AuditService } from './audit/audit.service';

@Controller('health')
export class HealthController {
  private previousReady: boolean | undefined;
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit?: AuditService,
  ) {}

  @Public()
  @Get()
  async check(@Res({ passthrough: true }) response: Response) {
    try {
      await this.dataSource.query('SELECT 1');
      await this.auditTransition(true);
      return {
        status: 'ok',
        components: { api: 'ok', database: 'ok' },
        checkedAt: new Date().toISOString(),
      };
    } catch {
      await this.auditTransition(false);
      response.status(503);
      return {
        status: 'error',
        components: { api: 'ok', database: 'unavailable' },
        checkedAt: new Date().toISOString(),
      };
    }
  }

  private async auditTransition(ready: boolean) {
    if (this.previousReady === ready) return;
    this.previousReady = ready;
    await this.audit?.bestEffort({
      type: 'READINESS_CHANGED',
      outcome: ready ? 'success' : 'unavailable',
    });
  }
}
