import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { NodeSqliteAdapter } from '../../../src/db/adapter.js'
import { migrateDatabase } from '../../../src/db/migrate.js'
import { LocalTransformersEmbeddingProvider } from '../../../src/embedding/local-transformers-provider.js'
import { createEmbeddingProfile, createLocalEmbeddingProfile } from '../../../src/embedding/profile.js'
import { queryEmbeddingHash, queryEmbeddingHashV2, writeQueryEmbedding } from '../../../src/embedding/query-cache.js'
import { createEmbeddingRuntime } from '../../../src/embedding/runtime.js'
import { defaultEmbeddingConfig } from '../../../src/embedding/settings.js'
import { activateEmbeddingProfile, activateLocalEmbeddingProfile, readEntryEmbedding, upsertEntryEmbedding } from '../../../src/embedding/store.js'
import { recordEntry } from '../../../src/memory/entries.js'

const profile = createLocalEmbeddingProfile({
  id: 'local-small', schemaVersion: 1, displayName: 'fixture', sourceModel: 'intfloat/multilingual-e5-small',
  artifactRepository: 'Xenova/multilingual-e5-small', revision: 'a'.repeat(40), transformersJsVersion: 'fixture',
  dimensions: 384, maximumTokens: 512, dtype: 'q8', pooling: 'mean', normalize: true, distanceMetric: 'cosine',
  distanceCeiling: 0.8, inputContract: 'e5-query-passage-v1', queryPrefix: 'query: ', documentPrefix: 'passage: ', files: [],
})
const config = { ...defaultEmbeddingConfig(), mode: 'required' } as const
const query = '作業を再開したい'

test('E5 upgrade fences old runtimes and rebuilds searchable vectors from the current memory', async () => {
  const db = new NodeSqliteAdapter(':memory:', new DatabaseSync(':memory:'))
  const previous = mkdtempSync(join(tmpdir(), 'e5-upgrade-'))
  try {
    for (const name of readdirSync('migrations').filter(name => name.endsWith('.sql') && name < '057_'))
      copyFileSync(join('migrations', name), join(previous, name))
    migrateDatabase(db, previous)
    const calls: string[] = []
    const provider = new LocalTransformersEmbeddingProvider({
      profile: profile.identity, modelDirectory: '.', loader: { load: async () => ({
        embed: async inputs => {
          calls.push(...inputs)
          return inputs.map(() => new Float32Array(384).fill(1))
        },
      }) },
    })
    const remoteConfig = { ...config, baseUrl: 'http://127.0.0.1/v1', model: 'fixture', dimensions: 2, distanceCeiling: 0.8 }
    const remote = createEmbeddingProfile(remoteConfig)
    activateEmbeddingProfile(db, remote, { replace: false })
    writeQueryEmbedding(db, { profileId: remote.profileId, queryHash: queryEmbeddingHash(query), vector: [1, 0] })
    const { profileId } = activateLocalEmbeddingProfile(db, profile, { replace: true })
    const entry = recordEntry(db, { workspace: 'project:test', kind: 'lesson', title: '復元', body: '保存済みの状態を復元する' })
    const old = createEmbeddingRuntime(db, config, { provider })
    const vector = new Float32Array(384).fill(0)
    vector[0] = 1
    upsertEntryEmbedding(db, { entryId: entry.id, profileId, revision: entry.revision, contentHash: entry.contentHash,
      documentHash: 'b'.repeat(64), vector, createdAt: new Date().toISOString() })
    db.prepare('DELETE FROM embedding_jobs').run()
    writeQueryEmbedding(db, { profileId, queryHash: queryEmbeddingHash(query), vector })

    migrateDatabase(db)
    await assert.rejects(old.prepareQuery(db, query), /profile changed/i)
    assert.equal(readEntryEmbedding(db, { profileId, entryId: entry.id }), undefined)
    assert.equal(db.prepare('SELECT count(*) AS n FROM query_embeddings WHERE profile_id = ?').get(profileId)?.n, 0)
    assert.equal(db.prepare('SELECT query_hash FROM query_embeddings WHERE profile_id = ?').get(remote.profileId)?.query_hash, queryEmbeddingHash(query))
    const runtime = createEmbeddingRuntime(db, config, { provider })
    assert.equal((await runtime.drain({ maxJobs: 4, deadlineMs: 5000 })).completed, 1)
    assert.match(calls[0]!, /^passage: kiokuko-memory-v2\n/)
    assert.ok(calls[0]!.endsWith(entry.body))
    const prepared = await runtime.prepareQuery(db, '  ' + query)
    assert.ok(prepared)
    await runtime.prepareQuery(db, query)
    assert.deepEqual(calls.slice(1), ['query: ' + query])
    assert.equal(db.prepare('SELECT query_hash FROM query_embeddings WHERE profile_id = ?').get(profileId)?.query_hash, queryEmbeddingHashV2(query))
    assert.equal(runtime.backend!.search(db, { profileId, dimensions: 384, queryVector: prepared.vector,
      distanceCeiling: 0.8, limit: 1 })[0]?.entryId, entry.id)
    assert.deepEqual(migrateDatabase(db).applied, [])
    assert.equal((await runtime.drain({ maxJobs: 4, deadlineMs: 5000 })).claimed, 0)
    const maxQuery = 'x'.repeat(32 * 1024)
    await runtime.embedSearchCorpus!(maxQuery, [maxQuery], new AbortController().signal)
    assert.deepEqual(calls.slice(-2), ['query: ' + maxQuery, 'passage: ' + maxQuery])
    await runtime.close()
    await old.close()
    await provider.close()
  } finally {
    db.close()
    rmSync(previous, { recursive: true, force: true })
  }
})
