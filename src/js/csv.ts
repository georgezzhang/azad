/* Copyright(c) 2017-2020 Philip Mulcahy. */

import * as save_file from './save_file';
import * as util from './util';

const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const CURRENCY = new RegExp(`^${util.currencyRegex().source} *`);
const FORMULA_PREFIX = /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]|^[\t\r\n]/u;

function quoteCell(value: string): string {
  return /[",\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
}

export function make_csv_string(
  table: HTMLTableElement,
  includeTotals: boolean,
): string {
  const totals: number[] = [];
  const rows = Array.from(table.rows).filter(row => row.parentElement !== table.tFoot);
  const lines = rows.map(row => Array.from(row.cells, (cell, index) => {
    let value = cell.textContent ?? '';
    if (cell.classList.contains('azad_numeric_yes')) {
      value = value.replace(CURRENCY, '').trim();
      if (DECIMAL.test(value) && Number.isFinite(Number(value))) {
        totals[index] = (totals[index] ?? 0) + Number(value);
        return quoteCell(value);
      }
    }
    return quoteCell(FORMULA_PREFIX.test(value) ? "'" + value : value);
  }).join(','));

  if (includeTotals && rows.length > 1) {
    lines.push(Array.from(rows[0].cells, (_, index) => {
      if (index === 0) {
        return 'Totals';
      }
      const total = totals[index];
      return Number.isFinite(total) ? total.toFixed(2) : '';
    }).join(','));
  }
  return '\ufeff' + lines.join('\r\n');
}

export async function download(
  table: HTMLTableElement,
  includeTotals: boolean,
): Promise<void> {
  await save_file.save(make_csv_string(table, includeTotals), 'amazon_order_history.csv');
}
