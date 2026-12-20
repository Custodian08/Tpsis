import { IsOptional } from 'class-validator';
import { QueryInteger } from '../../common/decorators/query-integer.decorator';

export class ImportHistoryQueryDto {
  @IsOptional()
  @QueryInteger('Страница', 1, 100000)
  page = 1;

  @IsOptional()
  @QueryInteger('Размер страницы', 1, 100)
  pageSize = 10;
}
