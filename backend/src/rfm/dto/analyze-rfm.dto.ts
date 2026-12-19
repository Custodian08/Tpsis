import { IsDateString, IsInt, Matches, Max, Min, ValidateIf } from 'class-validator';

export class AnalyzeRfmDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(3)
  @Max(10)
  quartilesCount?: number;
}
