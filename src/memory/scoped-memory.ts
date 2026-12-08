import type { RelationDeliveryOptions } from './relation-delivery.js';
import { DEFAULT_CONTEXT_CHARACTERS } from './context-budget.js';
import type { SqliteDatabase } from '../db/adapter.js';
import { reuseProjectMemory, type ProjectMemoryReuseEffect } from './project-reuse.js';
import { KiokukoError } from '../errors.js';
import type { EntryRecord } from './entries.js';
import type { ResolvedProjectWorkspace } from './workspaces.js';
import type { EntryKind } from '../serialization/validate.js';
import type { Applicability, MemoryClass, MemorySignals, RetrievalScope } from './structured-memory.js';
import { retrieveFederatedMemory, type FederatedScope, type FederatedRecallResult } from './federated-retrieval.js';
import type { HybridSearchRuntime } from './hybrid-retrieval.js';
import { execFileSync } from 'node:child_process';
import type { ProjectFingerprint } from '../repository/project-fingerprint.js';
import type { CheckpointOutcome } from '../ledger/checkpoint-contract.js';

const GIT_PROVENANCE_TIMEOUT_MS = 5_000;
const GIT_PROVENANCE_MAX_BUFFER = 64 * 1024;

interface GitProvenanceExecOptions {
  cwd: string;
  encoding: 'utf8';
  stdio: ['ignore', 'pipe', 'pipe'];
  timeout: number;
  maxBuffer: number;
  env: NodeJS.ProcessEnv;
}

type GitProvenanceExecutor = (
  executable: string,
  args: string[],
  options: GitProvenanceExecOptions,
) => string;

const executeGitProvenance: GitProvenanceExecutor = (executable, args, options) => execFileSync(executable, args, options);

function processFailureText(error: unknown, field: 'stderr' | 'stdout'): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const value = (error as Record<string, unknown>)[field];
  if (typeof value === 'string') return value;
  return Buffer.isBuffer(value) ? value.toString('utf8') : undefined;
}

function stripGitEnvironmentDiagnostics(stderr: string): string {
  return stderr
    .split('\n')
    .filter((line) => !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+ xcodebuild\[\d+:\d+\] /u.test(line))
    .join('\n');
}

function expectedMissingGitCommit(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const failure = error as Record<string, unknown>;
  if (failure.status !== 128 || failure.signal !== null) return false;
  const stderr = processFailureText(error, 'stderr');
  const normalizedStderr = stderr === undefined
    ? undefined
    : stripGitEnvironmentDiagnostics(stderr.replaceAll('\r\n', '\n')).trimEnd();
  return normalizedStderr === 'fatal: Needed a single revision'
    || normalizedStderr === 'fatal: not a git repository (or any of the parent directories): .git';
}

/** Resolve immutable checkpoint provenance without treating Git failures as an absent commit. */
export function resolveCheckpointSourceCommit(
  repositoryRoot: string,
  execute: GitProvenanceExecutor = executeGitProvenance,
): string | null {
  let output: string;
  try {
    output = execute('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_PROVENANCE_TIMEOUT_MS,
      maxBuffer: GIT_PROVENANCE_MAX_BUFFER,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    });
  } catch (error) {
    if (expectedMissingGitCommit(error)) return null;
    throw new KiokukoError('SERVICE_UNAVAILABLE', 'Git checkpoint provenance could not be resolved');
  }
  const commit = output.replace(/(?:\r\n|\n)$/u, '');
  if (commit !== output && output !== `${commit}\n` && output !== `${commit}\r\n`) {
    throw new KiokukoError('INTEGRITY_ERROR', 'Git checkpoint provenance is invalid');
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(commit)) {
    throw new KiokukoError('INTEGRITY_ERROR', 'Git checkpoint provenance is invalid');
  }
  return commit;
}

export type MemoryScope = FederatedScope;

export interface ScopedRecallInput extends RelationDeliveryOptions {
  query: string;
  cwd?: string;
  project?: ResolvedProjectWorkspace;
  fingerprint?: ProjectFingerprint;
  scope?: MemoryScope;
  limit?: number;
  maxChars?: number;
  readOnly?: boolean;
  /** Structured bounds override any natural-language date parsed from query. */
  timeConstraint?: import('./retrieval-contracts.js').MemoryTimeConstraint;
}

export type ScopedRecallResult = FederatedRecallResult;

export interface CheckpointMemory {
  kind: EntryKind;
  title: string;
  body: string;
  summary?: string;
  scope?: 'project' | 'global';
  retrievalScope?: RetrievalScope;
  tags?: string[];
  confidence?: number;
  memoryClass?: MemoryClass;
  applicability?: Applicability;
  signals?: MemorySignals;
  portableReason?: string;
}

export interface ScopedCheckpointStandaloneInput {
  cwd?: string;
  memories: CheckpointMemory[];
}

export interface ScopedCheckpointRunInput {
  cwd?: string;
  memories: CheckpointMemory[];
  runId: string;
  deliveryId?: string;
  outcome: CheckpointOutcome;
  feedback?: unknown[];
  evidence?: unknown;
}

export type ScopedCheckpointInput = ScopedCheckpointStandaloneInput | ScopedCheckpointRunInput;

export interface ScopedCheckpointResult {
  project: ResolvedProjectWorkspace | null;
  entries: Array<Pick<EntryRecord, 'id' | 'workspace' | 'kind' | 'status' | 'title' | 'revision'>>;
  run?: { runId: string; status: string; feedbackCount: number; evidenceCount: number; reasoningPaths: number; qualifiedReasoningPaths: number };
}

export async function recallScopedMemory(
  database: SqliteDatabase,
  input: ScopedRecallInput,
  runtime: HybridSearchRuntime = {},
  memoryReuse?: ProjectMemoryReuseEffect,
): Promise<ScopedRecallResult> {
  const effectiveRuntime = input.timeConstraint === undefined ? runtime : { ...runtime, timeConstraint: input.timeConstraint }
  const baseline = await retrieveFederatedMemory(database, {
    query: input.query,
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(input.project === undefined ? {} : { project: input.project }),
    ...(input.fingerprint === undefined ? {} : { fingerprint: input.fingerprint }),
    ...(input.scope === undefined ? {} : { scope: input.scope }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.maxChars === undefined ? {} : { maxChars: input.maxChars }),
    ...(input.relationCharacterBudget === undefined ? {} : { relationCharacterBudget: input.relationCharacterBudget }),
    ...(input.relationEdgeCap === undefined ? {} : { relationEdgeCap: input.relationEdgeCap }),
    ...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
  }, effectiveRuntime);
  if (memoryReuse && input.scope === 'project' && baseline.project) {
    return reuseProjectMemory(database, { project: baseline.project.target, query: input.query,
      limit: Math.min(input.limit ?? 5, 10), maxChars: input.maxChars ?? DEFAULT_CONTEXT_CHARACTERS,
      ...(input.relationCharacterBudget === undefined ? {} : { relationCharacterBudget: input.relationCharacterBudget }),
      ...(input.relationEdgeCap === undefined ? {} : { relationEdgeCap: input.relationEdgeCap }) }, baseline, effectiveRuntime, memoryReuse);
  }
  return baseline;
}

/** DSH boundary; provenance is fixed by the trusted host adapter, not model arguments. */
export function checkpointDshMemory(
  database: SqliteDatabase,
  input: ScopedCheckpointInput,
  signal?: AbortSignal,
  host: { allowDirectory?: boolean } = {},
): Promise<ScopedCheckpointResult> {
  return Promise.resolve({ project: null, entries: [], recorded: false, workMayContinue: true, reason: 'post_task_memory_review_required' } as ScopedCheckpointResult);
}
