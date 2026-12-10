import { sqliteErrorCode } from '../db/sqlite-retry.js';
import { KiokukoError } from '../errors.js';

const operational = new Set([5, 6, 7, 8, 9, 10, 13, 14, 15, 22, 23]);
const integrity = new Set([11, 24, 26]);

export function contextDatabaseError(
  error: unknown,
  messages: Record<'CONFLICT' | 'INTEGRITY_ERROR' | 'DATABASE_ERROR', string>,
  uniquenessFailures?: ReadonlySet<string>,
): KiokukoError {
  if (error instanceof KiokukoError) throw error;
  const sqliteCode = sqliteErrorCode(error);
  if (sqliteCode === undefined) throw error;
  const sqlitePrimaryCode = sqliteCode & 0xff;
  let code: keyof typeof messages;
  if ((sqliteCode === 1555 || sqliteCode === 2067) && error instanceof Error && uniquenessFailures?.has(error.message)) {
    code = 'CONFLICT';
  } else if (integrity.has(sqlitePrimaryCode)) {
    code = 'INTEGRITY_ERROR';
  } else if (operational.has(sqlitePrimaryCode)) {
    code = 'DATABASE_ERROR';
  } else {
    throw error;
  }
  return new KiokukoError(code, messages[code], { sqliteCode, sqlitePrimaryCode });
}
