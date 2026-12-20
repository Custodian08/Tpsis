import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { Client } from './client.entity';

export type TransactionStatus = 'sale' | 'refund' | 'cancelled';

@Entity('transactions')
export class Transaction {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'client_id' })
  clientId: number;

  @Column({ name: 'import_owner_user_id', type: 'integer', nullable: true, select: false })
  importOwnerUserId: number | null;

  @Column({
    name: 'external_transaction_id',
    type: 'varchar',
    length: 255,
    nullable: true,
    select: false,
  })
  externalTransactionId: string | null;

  @Column({ name: 'transaction_status', type: 'varchar', length: 9, nullable: true })
  transactionStatus: TransactionStatus | null;

  @Column({ name: 'import_batch_id', type: 'integer', nullable: true })
  importBatchId: number | null;

  @Column({ name: 'transaction_date', type: 'date' })
  transactionDate: Date;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  amount: number;

  @Column({ name: 'items_count', default: 1 })
  itemsCount: number;

  @Column({ name: 'payment_method', nullable: true })
  paymentMethod: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @ManyToOne(() => Client, (client) => client.transactions)
  @JoinColumn({ name: 'client_id' })
  client: Client;
}
