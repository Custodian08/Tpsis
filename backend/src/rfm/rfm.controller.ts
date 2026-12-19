import {
  Controller,
  Post,
  Get,
  Header,
  Body,
  Param,
  Query,
  ParseIntPipe,
  UseGuards,
  Request,
  StreamableFile,
} from '@nestjs/common';
import { RfmService } from './rfm.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AnalyzeRfmDto } from './dto/analyze-rfm.dto';
import { AnalysisClientFilterDto, AnalysisHistoryQueryDto } from './dto/analysis-history-query.dto';
import { auditContext } from '../audit/audit.service';
import { RfmExportQuery, RfmExportService } from './rfm-export.service';
import {
  RfmComparisonClientsQuery,
  RfmComparisonQuery,
  RfmComparisonService,
} from './rfm-comparison.service';

@Controller('rfm')
@UseGuards(JwtAuthGuard)
export class RfmController {
  constructor(
    private readonly rfmService: RfmService,
    private readonly exportService: RfmExportService,
    private readonly comparison: RfmComparisonService,
  ) {}

  @Get('compare')
  @Header('Cache-Control', 'no-store')
  compare(@Query() query: RfmComparisonQuery, @Request() request) {
    return this.comparison.compare(request.user.userId, query);
  }

  @Get('compare/clients')
  @Header('Cache-Control', 'no-store')
  compareClients(@Query() query: RfmComparisonClientsQuery, @Request() request) {
    return this.comparison.clients(request.user.userId, query);
  }

  @Post('analyze')
  analyze(@Body() analyzeDto: AnalyzeRfmDto, @Request() request) {
    return this.rfmService.analyze(analyzeDto, request.user.userId, auditContext(request));
  }

  @Get('results/:configId/export')
  @Header('Cache-Control', 'no-store')
  async exportResults(
    @Param('configId', ParseIntPipe) configId: number,
    @Query() query: RfmExportQuery,
    @Request() request,
  ) {
    const file = await this.exportService.generate(
      configId,
      request.user.userId,
      query,
      auditContext(request),
    );
    return new StreamableFile(Buffer.from(file.content), {
      type: (file.format === 'csv' ? 'text/csv' : 'application/json') + '; charset=utf-8',
      disposition: 'attachment; filename="' + file.fileName + '"',
    });
  }

  @Get('analyses')
  getAnalysisHistory(@Query() query: AnalysisHistoryQueryDto, @Request() request) {
    return this.rfmService.getAnalysisHistory(query, request.user.userId);
  }

  @Get('results/:configId')
  getResults(@Param('configId', ParseIntPipe) configId: number, @Request() request) {
    return this.rfmService.getResults(configId, request.user.userId);
  }

  @Get('results/:configId/clients')
  getAnalysisClients(
    @Param('configId', ParseIntPipe) configId: number,
    @Query() query: AnalysisClientFilterDto,
    @Request() request,
  ) {
    return this.rfmService.getAnalysisClients(configId, request.user.userId, query);
  }

  @Get('results/:configId/clients/:clientId')
  getAnalysisClient(
    @Param('configId', ParseIntPipe) configId: number,
    @Param('clientId', ParseIntPipe) clientId: number,
    @Request() request,
  ) {
    return this.rfmService.getAnalysisClient(configId, clientId, request.user.userId);
  }

  @Get('segments')
  getSegments(@Request() request) {
    return this.rfmService.getSegments(request.user.userId);
  }
}
