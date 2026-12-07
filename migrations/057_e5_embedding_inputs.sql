-- Fence outstanding queries and job leases before rebuilding the active E5 index.
UPDATE embedding_runtime SET generation = generation + 1
WHERE active_profile_id IN (SELECT profile_id FROM embedding_profiles WHERE input_contract = 'e5-query-passage-v1');

-- Inactive E5 profiles are requeued by the normal profile activation path.
DELETE FROM query_embeddings
WHERE profile_id IN (SELECT profile_id FROM embedding_profiles WHERE input_contract = 'e5-query-passage-v1');
DELETE FROM entry_embeddings
WHERE profile_id IN (SELECT profile_id FROM embedding_profiles WHERE input_contract = 'e5-query-passage-v1');
DELETE FROM embedding_jobs
WHERE profile_id IN (SELECT profile_id FROM embedding_profiles WHERE input_contract = 'e5-query-passage-v1');

INSERT INTO embedding_jobs (entry_id, profile_id, revision, content_hash, state, attempts, available_at, created_at, updated_at)
SELECT e.id, p.profile_id, e.current_revision, r.content_hash, 'pending', 0,
       strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM embedding_runtime AS rt
JOIN embedding_profiles AS p ON p.profile_id = rt.active_profile_id
CROSS JOIN entries AS e
JOIN entry_revisions AS r ON r.entry_id = e.id AND r.revision = e.current_revision
WHERE p.input_contract = 'e5-query-passage-v1';
