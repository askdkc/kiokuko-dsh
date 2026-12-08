import { sqliteErrorCode } from '../db/sqlite-retry.js';
import { KiokukoError } from '../errors.js';

const operational = new Set([5, 6, 7, 8, 9, 10, 13, 14, 15, 22, 23]);
const integrity = new Set([11, 24, 26]);

export function contextDatabaseError(
  error: unknown,
  uniquenessFailures?: ReadonlySet<string>,
): 'CONFLICT' | 'INTEGRITY_ERROR' | 'DATABASE_ERROR' {
  if (error instanceof KiokukoError) throw error;
  const code = sqliteErrorCode(error);
  if (code === undefined) throw error;
  if ((code === 1555 || code === 2067) && error instanceof Error && uniquenessFailures?.has(error.message)) return 'CONFLICT';
  if (integrity.has(code & 0xff)) return 'INTEGRITY_ERROR';
  if (operational.has(code & 0xff)) return 'DATABASE_ERROR';
  throw error;
}
