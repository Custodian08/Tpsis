import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export type ImportFormat = 'csv' | 'xls' | 'xlsx';

@Entity('import_batches')
export class ImportBatch {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'owner_user_id' })
  ownerUserId: number;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt: Date;

  @Column({ type: 'varchar', length: 4 })
  format: ImportFormat;

  @Column({ type: 'varchar', length: 8 })
  status: 'success' | 'rejected' | 'failure';

  @Column({ name: 'rows_in_file', type: 'integer', nullable: true })
  rowsInFile: number | null;

  @Column({ name: 'transactions_imported' })
  transactionsImported: number;

  @Column({ name: 'duplicate_rows' })
  duplicateRows: number;

  @Column({ name: 'conflict_rows' })
  conflictRows: number;
}
