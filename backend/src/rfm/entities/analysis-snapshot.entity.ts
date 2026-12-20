import { Column, Entity, PrimaryColumn } from 'typeorm';
import { RfmTransactionStatus } from '../rfm-rules';

@Entity('analysis_client_snapshots')
export class AnalysisClientSnapshot {
  @PrimaryColumn({ name: 'rfm_score_id', type: 'integer' })
  rfmScoreId: number;

  @Column({ name: 'client_external_id' })
  clientExternalId: string;

  @Column({ name: 'full_name', type: 'varchar', nullable: true })
  fullName: string | null;

  @Column({ type: 'varchar', nullable: true })
  email: string | null;

  @Column({ type: 'varchar', nullable: true })
  phone: string | null;

  @Column({ name: 'client_type', type: 'varchar', nullable: true })
  clientType: string | null;

  @Column({ name: 'client_created_at', type: 'timestamptz', nullable: true })
  clientCreatedAt: Date | null;

  @Column({ name: 'client_updated_at', type: 'timestamptz', nullable: true })
  clientUpdatedAt: Date | null;

  @Column({ name: 'segment_id', type: 'integer' })
  segmentId: number;

  @Column({ name: 'segment_created_at', type: 'timestamptz' })
  segmentCreatedAt: Date;

  @Column({ name: 'segment_name', type: 'text' })
  segmentName: string;

  @Column({ name: 'segment_description', type: 'text' })
  segmentDescription: string;
}

@Entity('analysis_transaction_snapshots')
export class AnalysisTransactionSnapshot {
  @PrimaryColumn({ name: 'rfm_score_id', type: 'integer' })
  rfmScoreId: number;

  @PrimaryColumn({ name: 'source_transaction_id', type: 'integer' })
  sourceTransactionId: number;

  @Column({ name: 'transaction_date', type: 'date' })
  transactionDate: Date;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  amount: number;

  @Column({ name: 'items_count', type: 'integer' })
  itemsCount: number;

  @Column({ name: 'payment_method', type: 'varchar', nullable: true })
  paymentMethod: string | null;

  @Column({ name: 'transaction_status', type: 'varchar', nullable: true })
  transactionStatus: RfmTransactionStatus | null;

  @Column({ name: 'import_batch_id', type: 'integer', nullable: true })
  importBatchId: number | null;
}
