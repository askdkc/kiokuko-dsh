import assert from 'node:assert/strict';
import test from 'node:test';
import type { SqliteDatabase } from '../../../src/db/adapter.js';
import { recordContextDeliveryInTransaction, scopedDeliveryId } from '../../../src/context/delivery.js';
import { recordRunFeedbackInTransaction } from '../../../src/context/feedback.js';
import { KiokukoError } from '../../../src/errors.js';

const run = { workspace: 'project:test', runId: 'run', createdAt: '2026-12-11T00:00:00.000Z' };
const delivery = {
  ...run, throughSequence: 0, intakeSessionId: null, taskProfileHash: 'a'.repeat(64),
  queryHash: 'b'.repeat(64), policyVersion: 'context-ranking-v6', charBudget: 100,
  charCount: 0, truncated: false, items: [],
};
const feedback = { ...run, feedbackId: 'feedback', actor: 'test', rating: 1, idempotencyKey: 'key' };

function failingDatabase(error: Error): SqliteDatabase {
  function fail(): never { throw error; }
  return { filePath: ':memory:', prepare: fail, exec: fail, close() {} };
}

for (const [name, write, uniqueTarget] of [
  ['delivery', (db: SqliteDatabase) => recordContextDeliveryInTransaction(db, {
    ...delivery, deliveryId: scopedDeliveryId(delivery),
  }), 'context_deliveries.delivery_id'],
  ['feedback', (db: SqliteDatabase) => recordRunFeedbackInTransaction(db, feedback), 'run_feedback.feedback_id'],
] as const) {
  test(name + ' preserves numeric SQLite diagnostics for classified write failures', () => {
    for (const [sqliteCode, sqlitePrimaryCode, code] of [
      [13, 13, 'DATABASE_ERROR'], [266, 10, 'DATABASE_ERROR'],
      [267, 11, 'INTEGRITY_ERROR'], [2067, 19, 'CONFLICT'],
    ] as const) {
      const message = code === 'CONFLICT' ? 'UNIQUE constraint failed: ' + uniqueTarget : 'private database path';
      const cause = Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode: sqliteCode });
      assert.throws(() => write(failingDatabase(cause)), error => {
        assert.ok(error instanceof KiokukoError);
        assert.equal(error.code, code);
        assert.notEqual(error.message, message);
        assert.deepEqual(error.details, { sqliteCode, sqlitePrimaryCode });
        return true;
      });
    }
  });
}
