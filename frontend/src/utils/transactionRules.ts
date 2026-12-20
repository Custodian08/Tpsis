import { TransactionStatus } from '../types';

export const transactionStatusLabels: Record<TransactionStatus, string> = {
  sale: 'Продажа',
  refund: 'Возврат',
  cancelled: 'Отмена',
};

export const transactionRulesDescription =
  'Продажи учитываются во всех показателях. Возвраты уменьшают Monetary, но не меняют Recency и Frequency. Отменённые транзакции исключаются. Клиенты только с возвратами не сегментируются.';
