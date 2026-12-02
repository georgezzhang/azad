/* Copyright(c) 2026 Philip Mulcahy. */

import * as strategy from './strategy';
import * as transaction0 from './transaction0';
import * as transaction1 from './transaction1';
import * as transaction2 from './transaction2';
export interface Transaction {
  date: Date,
  cardInfo: string,
  orderIds: string[],
  amount: number,
  vendor: string,
}

type TransactionKey = keyof Transaction;

export function getTransactionKeys(): TransactionKey[] {
  return [
    'date',
    'cardInfo',
    'orderIds',
    'amount',
    'vendor'
  ];
}

export function extractPageOfTransactions(
  doc: Document
): Transaction[] {
  const strategies = [
    transaction0,
    transaction1,
    transaction2,
  ].map(
    t => () => t.extractPageOfTransactions(doc)
  );

  return strategy.bestMatchingStrategy(
    'extractPageOfTransactions',
    strategies,

    // More is better unless it's just too much.
    transactions => transactions.length < 1000 ? transactions.length : -1,

    [],
  );
}
