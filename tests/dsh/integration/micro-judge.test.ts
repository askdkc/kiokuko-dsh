import { DecisionService } from '../../../src/dsh/decisions/service.js'
import { TypedDecisionsConfig } from '../../../src/dsh/decisions/config.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import childProcess from 'node:child_process'
import fs, { existsSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import {
  encodeFiniteDomain,
  MICRO_JUDGE_VERSION,
  runMicroJudge,
  type FiniteDomainProblem,
} from '../../../src/dsh/decisions/micro-judge.js'
import {
  assessRequestIntent,
  buildIntentAssessmentBatch,
  compileIntentRelations,
} from '../../../src/dsh/decisions/intent-assessment.js'
import {
  createRequestIntentContext,
  validateMainModelRequestIntent,
  requestIntentReferenceIds,
} from '../../../src/dsh/decisions/request-intent.js'
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const signal = () => new AbortController().signal
const problem: FiniteDomainProblem = {
  domains: [{ kind: 'bool', values: [0, 1] }],
  constraints: [],
  query: { variable: 0 },
}
test('typed finite domains preserve unknown and reject integer truthiness and unbounded graphs', () => {
  assert.equal(encodeFiniteDomain(problem), '200000 1 0 b 2 0 1 @0')
  assert.throws(() =>
    encodeFiniteDomain({ ...problem, query: { op: 'and', args: [1, true] } }),
  )
  assert.throws(() =>
    encodeFiniteDomain({
      ...problem,
      domains: [{ kind: 'bool', values: [2] }],
    }),
  )
  assert.throws(() => encodeFiniteDomain({ ...problem, workBudget: 0 }))
  assert.throws(() =>
    encodeFiniteDomain({
      ...problem,
      domains: Array(129).fill({ kind: 'bool', values: [0] }),
    }),
  )
})
test('independent source comparison uses a distinct purpose and source, not extraction probabilities', () => {
  const context = createRequestIntentContext({
    task: 'Explain why the implementation behaves this way. Do not edit files.',
    messageRefs: [{ id: 'human-1', digest: hash('human-1') }],
  })!
  const parsed = validateMainModelRequestIntent(
    {
      relation: 'new',
      action: 'change',
      changeScope: 'implementation',
      evidenceRefs: requestIntentReferenceIds(context),
    },
    context,
  )
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const batch = buildIntentAssessmentBatch(context, parsed.decision)
  assert.equal(batch.purpose, 'intent-semantic-match')
  assert.equal((batch.state as any).source.task, context.task)
  assert.equal((batch.state as any).candidate.action, 'change')
  assert.equal(JSON.stringify(batch).includes('topProbability'), false)
  assert.equal(batch.questions.length, 4)
  assert.doesNotThrow(() =>
    encodeFiniteDomain(
      compileIntentRelations(context, parsed.decision, 'insufficient'),
    ),
  )
})
test('missing or unsupported binary is explicit unavailable, never an allow', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'fd-missing-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.deepEqual(
    (await runMicroJudge(problem, hash('x'), signal(), { artifactRoot: root }))
      .state,
    'unavailable',
  )
  await writeFile(
    join(root, 'manifest.json'),
    JSON.stringify({ version: 'kiokuko-fd-v1', artifacts: [] }),
  )
  const result = await runMicroJudge(problem, hash('x'), signal(), {
    artifactRoot: root,
  })
  assert.equal(result.state, 'unavailable')
  if (result.state === 'unavailable')
    assert.equal(result.reason, 'unsupported_platform')
})
test('corrupt executable is rejected before spawning', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'fd-corrupt-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = `${process.platform}-${process.arch}/kiokuko-micro-judge`
  await mkdir(join(root, `${process.platform}-${process.arch}`))
  await writeFile(join(root, file), 'corruption', { mode: 0o755 })
  await writeFile(
    join(root, 'manifest.json'),
    JSON.stringify({
      version: 'kiokuko-fd-v1',
      artifacts: [
        {
          file,
          platform: process.platform,
          arch: process.arch,
          bytes: 10,
          sha256: hash('different!'),
          nativeVerified: false,
        },
      ],
    }),
  )
  const result = await runMicroJudge(problem, hash('x'), signal(), {
    artifactRoot: root,
  })
  assert.equal(result.state, 'unavailable')
  if (result.state === 'unavailable')
    assert.equal(result.reason, 'artifact_mismatch')
})
test('verified micro-judge descriptor survives a pathname replacement before spawn', async (t) => {
  if (!['linux-x64','linux-arm64','darwin-arm64'].includes(`${process.platform}-${process.arch}`)) return
  const root = await mkdtemp(join(tmpdir(), 'fd-replaced-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = `${process.platform}-${process.arch}/kiokuko-micro-judge`, executable=join(root,file), replacement=join(root,'replacement'),marker=join(root,'replacement-ran')
  await mkdir(join(root, `${process.platform}-${process.arch}`))
  // The shell reads the inherited descriptor directly, including after unlink on Linux.
  const originalScript = [
    '#!/bin/sh',
    'IFS="\t" read -r version input_id digest payload || exit 1',
    `printf '{"version":"%s","inputId":"%s","inputDigest":"%s","complete":true,"status":"entailed","solutions":1,"truth":1,"nodes":1,"work":1,"elapsedMicros":1,"peakRssBytes":null}' "$version" "$input_id" "$digest"`,
    '',
  ].join('\n')
  const replacementScript = `#!/bin/sh\n: > '${marker.replaceAll("'", "'\\''")}'\nexit 1\n`
  await writeFile(executable,originalScript,{mode:0o755});await writeFile(replacement,replacementScript,{mode:0o755})
  await writeFile(join(root,'manifest.json'),JSON.stringify({version:MICRO_JUDGE_VERSION,artifacts:[{file,platform:process.platform,arch:process.arch,bytes:Buffer.byteLength(originalScript),sha256:hash(originalScript),nativeVerified:false}]}))
  const originalSpawn=childProcess.spawn
  childProcess.spawn=((command:any,args:any,options:any)=>{fs.renameSync(replacement,executable);return originalSpawn(command,args,options)}) as typeof childProcess.spawn
  syncBuiltinESMExports()
  try {
    const result=await runMicroJudge(problem,hash('descriptor-race'),signal(),{artifactRoot:root})
    assert.equal(result.state,'available','the opened original inode, not the replacement pathname, must answer')
    assert.equal(existsSync(marker),false,'the replacement executable must never run')
  } finally {childProcess.spawn=originalSpawn;syncBuiltinESMExports()}
})
// These are deliberately required by the native Rust acceptance invocation, never skipped as proof.
if (process.env.KIOKUKO_REQUIRE_MICRO_JUDGE === '1') {
  const nativeOptions = process.env.KIOKUKO_SKILL_PACKAGE_ROOT
    ? { artifactRoot: join(process.env.KIOKUKO_SKILL_PACKAGE_ROOT, 'micro-judge') }
    : {}
  const cleanupFaults = process.platform === 'darwin'
    ? ['close', 'remove', 'both', 'snapshot-and-remove']
    : ['close']
  for (const fault of cleanupFaults) {
    test(`native cleanup failure (${fault}) is reported after all releases are attempted`, async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'fd-cleanup-'))
      const { open, rm: remove, mkdtemp: makeDirectory } = fs.promises
      t.after(() => remove(root, { recursive: true, force: true }))
      let closes = 0, removals = 0
      t.mock.method(fs.promises, 'mkdtemp', () => makeDirectory(join(root, 'launch-')))
      t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof open>) => {
        const handle = await open(...args)
        const close = handle.close.bind(handle)
        t.mock.method(handle, 'close', async () => {
          closes++
          await close()
          if (fault === 'close' || fault === 'both') throw new Error('close failed')
        })
        return handle
      })
      t.mock.method(fs.promises, 'rm', async (...args: Parameters<typeof remove>) => {
        removals++
        if (fault !== 'close') throw new Error('remove failed')
        await remove(...args)
      })
      if (fault === 'snapshot-and-remove') {
        t.mock.method(fs.promises, 'writeFile', async () => { throw new Error('snapshot failed') })
      }
      syncBuiltinESMExports()
      try {
        const result = await runMicroJudge(problem, hash('cleanup'), signal(), nativeOptions)
        assert.equal(closes, 1)
        assert.equal(removals, process.platform === 'darwin' ? 1 : 0)
        assert.equal(result.state, 'unavailable')
        assert.equal(result.reason, 'cleanup_failed')
        assert.equal(result.inputDigest, hash(encodeFiniteDomain(problem)))
        assert.match(result.binaryHash ?? '', /^[a-f0-9]{64}$/)
      } finally {
        t.mock.restoreAll()
        syncBuiltinESMExports()
      }
    })
  }
  const check = async (p: FiniteDomainProblem) => {
    const r = await runMicroJudge(
      p,
      hash(JSON.stringify(p)),
      signal(),
      nativeOptions,
    )
    assert.equal(r.state, 'available', JSON.stringify(r))
    if (r.state !== 'available') throw new Error('Rust unavailable')
    return r
  }
  test('actual packaged executable distinguishes all four complete statuses and incomplete budget exhaustion', async () => {
    for (const [p, status] of [
      [{ ...problem, query: true }, 'entailed'],
      [{ ...problem, query: false }, 'refuted'],
      [problem, 'undetermined'],
      [{ ...problem, constraints: [false] }, 'inconsistent'],
      [{ ...problem, workBudget: 1 }, 'resource_limit'],
    ] as [FiniteDomainProblem, string][]) {
      const r = await check(p)
      assert.equal(r.result.status, status)
      assert.equal(r.result.complete, status !== 'resource_limit')
      assert.equal(r.result.peakRssBytes, null)
    }
  })
  for (const [n, count] of [
    [4, 2],
    [6, 4],
    [8, 92],
  ])
    test(`actual Rust MRV ${n} queens has ${count} solutions`, async () => {
      const constraints: FiniteDomainProblem['constraints'] = []
      for (let i = 0; i < n!; i++)
        for (let j = i + 1; j < n!; j++)
          constraints.push(
            { op: 'ne', args: [{ variable: i }, { variable: j }] },
            { op: 'diag', args: [{ variable: i }, { variable: j }, j - i] },
          )
      const r = await check({
        domains: Array.from({ length: n! }, () => ({
          kind: 'int',
          values: Array.from({ length: n! }, (_, i) => i),
        })),
        constraints,
        query: true,
        workBudget: 2000000,
      })
      assert.equal(r.result.complete, true)
      assert.equal(r.result.solutions, count)
    })
  test('actual Rust agrees with an independent exhaustive oracle on 200 deterministic small problems', async () => {
    let seed = 7319
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }
    for (let sample = 0; sample < 200; sample++) {
      const count = 2 + (next() % 3),
        domains = Array.from({ length: count }, () => ({
          kind: 'int' as const,
          values: [-1, 0, 1],
        }))
      const pairs = Array.from({ length: next() % 6 }, () => ({
        a: next() % count,
        b: next() % count,
        operation: next() % 3,
      }))
      const evaluate = (p: (typeof pairs)[number], v: number[]) =>
        p.operation === 0
          ? v[p.a] === v[p.b]
          : p.operation === 1
            ? v[p.a] !== v[p.b]
            : v[p.a]! < v[p.b]!
      const query = {
        a: next() % count,
        b: next() % count,
        operation: next() % 3,
      }
      let solutions = 0,
        truth = 0
      function enumerate(v: number[]) {
        if (v.length === count) {
          if (pairs.every((p) => evaluate(p, v))) {
            solutions++
            if (evaluate(query, v)) truth++
          }
          return
        }
        for (const value of [-1, 0, 1]) enumerate([...v, value])
      }
      enumerate([])
      const expression = (p: typeof query) => ({
        op: (['eq', 'ne', 'lt'] as const)[p.operation]!,
        args: [{ variable: p.a }, { variable: p.b }],
      })
      const result = (
        await check({
          domains,
          constraints: pairs.map(expression),
          query: expression(query),
        })
      ).result
      assert.equal(result.complete, true, `sample ${sample}`)
      assert.equal(result.solutions, solutions, `sample ${sample}`)
      assert.equal(result.truth, truth, `sample ${sample}`)
      assert.equal(
        result.status,
        !solutions
          ? 'inconsistent'
          : !truth
            ? 'refuted'
            : truth === solutions
              ? 'entailed'
              : 'undetermined',
      )
    }
  })
  test('all eight proposals with current Task and Goal fit the declared host bounds', async () => {
    const context = createRequestIntentContext({
      task: 'Adopt all proposals and implement them.',
      messageRefs: [{ id: 'h', digest: hash('h') }],
      activeGoal: {
        runId: 'run',
        workflowRevision: 1,
        goalRevision: 1,
        scopeRevision: 1,
        outOfScope: [],
        constraints: [],
      },
      activeTask: {
        taskId: 'run',
        runId: 'run',
        sessionId: 'session',
        repositoryRoot: '/repo',
        type: 'build',
        state: 'Working',
        revision: 1,
        generation: 1,
        runStatus: 'active',
        reason: 'fixture',
        evidence: [],
        allowedOps: [],
        request: 'Build',
        sourceSessionId: 'session',
        resumedFromTerminal: false,
      },
      proposals: Array.from({ length: 8 }, (_, i) => ({
        id: `p${i}`,
        revision: 1,
        digest: hash(`proposal${i}`),
        text: `proposal${i}`,
      })),
    })!
    const candidate = validateMainModelRequestIntent(
      {
        relation: 'scope_change',
        action: 'change',
        changeScope: 'implementation',
        evidenceRefs: requestIntentReferenceIds(context),
      },
      context,
    )
    assert(candidate.ok)
    if (!candidate.ok) return
    const problem = compileIntentRelations(
      context,
      candidate.decision,
      'supported',
    )
    assert.ok(problem.domains.length <= 128)
    assert.equal((await check(problem)).result.status, 'entailed')
  })
  test('host source/candidate relation graph detects stale source and preserves semantic unknown', async () => {
    const context = createRequestIntentContext({
      task: 'Change the implementation in src/example.ts.',
      messageRefs: [{ id: 'human-1', digest: hash('human-1') }],
    })!
    const c = validateMainModelRequestIntent(
      {
        relation: 'new',
        action: 'change',
        changeScope: 'implementation',
        evidenceRefs: requestIntentReferenceIds(context),
      },
      context,
    )
    assert(c.ok)
    if (!c.ok) return
    assert.equal(
      (await check(compileIntentRelations(context, c.decision, 'supported')))
        .result.status,
      'entailed',
    )
    assert.equal(
      (await check(compileIntentRelations(context, c.decision, 'contradicted')))
        .result.status,
      'refuted',
    )
    assert.equal(
      (await check(compileIntentRelations(context, c.decision, 'insufficient')))
        .result.status,
      'undetermined',
    )
    assert.equal(
      (
        await check(
          compileIntentRelations(
            { ...context, task: 'Other request' },
            c.decision,
            'supported',
          ),
        )
      ).result.status,
      'refuted',
    )
  })
}

for (const fault of [
  'valid',
  'malformed',
  'version',
  'digest',
  'output_limit',
  'timeout',
  'process_failed',
] as const)
  test(
    fault === 'valid'
      ? 'subprocess valid response is accepted'
      : `subprocess ${fault} is explicit unavailable`,
    { timeout: 5000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'fd-process-fault-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const file = `${process.platform}-${process.arch}/kiokuko-micro-judge`
      await mkdir(join(root, `${process.platform}-${process.arch}`))
      const readyFile = join(root, 'ready')
      const body =
        fault === 'malformed'
          ? `process.stdout.write('malformed')`
          : fault === 'output_limit'
            ? `process.stdout.write('x'.repeat(20000))`
            : fault === 'timeout'
              ? `require('node:fs').writeFileSync(${JSON.stringify(readyFile)},'ready');setInterval(()=>{},1000)`
              : fault === 'process_failed'
                ? `process.exit(2)`
                : `let s='';for await(const chunk of process.stdin)s+=chunk;const f=s.trimEnd().split(String.fromCharCode(9));console.log(JSON.stringify({version:${JSON.stringify(fault === 'version' ? 'other' : 'kiokuko-fd-v1')},inputId:f[1],inputDigest:${fault === 'digest' ? JSON.stringify('0'.repeat(64)) : 'f[2]'},complete:true,status:'entailed',solutions:1,truth:1,nodes:1,work:1,elapsedMicros:1,peakRssBytes:null}))`
      const script = `#!${process.execPath}\n${body}\n`
      await writeFile(join(root, file), script, { mode: 0o755 })
      await writeFile(
        join(root, 'manifest.json'),
        JSON.stringify({
          version: 'kiokuko-fd-v1',
          artifacts: [
            {
              file,
              platform: process.platform,
              arch: process.arch,
              bytes: Buffer.byteLength(script),
              sha256: hash(script),
              nativeVerified: false,
            },
          ],
        }),
      )
      // Schema/identity faults must not race the real Node executable's startup.
      // Only the deadline case advances this clock, after the hung child is ready.
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const schedule = globalThis.setTimeout
      let deadlineFired = false
      t.mock.method(
        globalThis,
        'setTimeout',
        (
          callback: (...args: unknown[]) => void,
          delay?: number,
          ...args: unknown[]
        ) => {
          assert.equal(delay, 100, 'the subprocess deadline remains 100ms')
          return schedule(() => {
            deadlineFired = true
            callback(...args)
          }, delay)
        },
      )
      const controller = new AbortController()
      t.after(() => controller.abort())
      let settled = false
      const pending = runMicroJudge(problem, hash('fault'), controller.signal, {
        artifactRoot: root,
        timeoutMs: 100,
      }).then((result) => {
        settled = true
        return result
      })
      if (fault === 'timeout') {
        while (!existsSync(readyFile)) {
          controller.signal.throwIfAborted()
          await setImmediate()
        }
        t.mock.timers.tick(99)
        assert.equal(deadlineFired, false, 'the deadline must not fire at 99ms')
        assert.equal(
          settled,
          false,
          'a ready, hung child must not expire before the deadline',
        )
        t.mock.timers.tick(1)
        assert.equal(deadlineFired, true, 'the deadline must fire at 100ms')
      }
      const result = await pending
      t.mock.timers.tick(100)
      assert.equal(
        deadlineFired,
        fault === 'timeout',
        'completed children must clear their deadline',
      )
      if (fault === 'valid') {
        assert.equal(result.state, 'available', JSON.stringify(result))
        if (result.state === 'available')
          assert.equal(
            result.result.inputDigest,
            hash(encodeFiniteDomain(problem)),
          )
        return
      }
      assert.equal(result.state, 'unavailable')
      if (result.state === 'unavailable')
        assert.equal(
          result.reason,
          ['malformed', 'version', 'digest'].includes(fault)
            ? 'malformed_response'
            : fault,
        )
    },
  )

test('explicit typed-decision OFF does not fabricate a solver verdict; missing enabled provider remains advisory', async () => {
  const context = createRequestIntentContext({
    task: 'Implement src/example.ts.',
    messageRefs: [{ id: 'current-user', digest: hash('current-user') }],
  })!
  const candidate = validateMainModelRequestIntent(
    {
      relation: 'new',
      action: 'change',
      changeScope: 'implementation',
      evidenceRefs: requestIntentReferenceIds(context),
    },
    context,
  )
  assert(candidate.ok)
  if (!candidate.ok) return
  const service = new DecisionService(
    TypedDecisionsConfig.parse({ mode: 'off' }),
    () => assert.fail('Explicit OFF must not contact a provider'),
  )
  assert.equal(
    await assessRequestIntent(
      service,
      'disabled-intent',
      context,
      candidate.decision,
      signal(),
    ),
    undefined,
  )
  const missing = await assessRequestIntent(
    undefined,
    'missing-provider',
    context,
    candidate.decision,
    signal(),
  )
  assert.equal(missing?.outcome, 'advisory')
  assert.equal(missing?.semantic, 'unavailable')
})

test('removed Intel host is unavailable even with a stale artifact root and cannot fall back', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!,
    arch = Object.getOwnPropertyDescriptor(process, 'arch')!
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    Object.defineProperty(process, 'arch', { value: 'x64' })
    const result = await runMicroJudge(
      problem,
      hash('intel-unsupported'),
      signal(),
      { artifactRoot: '/nonexistent-intel-fixture' },
    )
    assert.equal(result.state, 'unavailable')
    if (result.state === 'unavailable')
      assert.equal(result.reason, 'unsupported_platform')
  } finally {
    Object.defineProperty(process, 'platform', platform)
    Object.defineProperty(process, 'arch', arch)
  }
})

test('independent comparison reports only bounded failed criterion names, without raw provider output', async () => {
  const context = createRequestIntentContext({
    task: 'Implement src/parser.ts; preserve other files.',
    messageRefs: [{ id: 'current-human', digest: hash('current-human') }],
  })!
  const candidate = validateMainModelRequestIntent(
    {
      relation: 'new',
      action: 'change',
      changeScope: 'implementation',
      evidenceRefs: requestIntentReferenceIds(context),
    },
    context,
  )
  assert.ok(candidate.ok)
  if (!candidate.ok) return
  const service = new DecisionService(
    TypedDecisionsConfig.parse({
      provider: 'laya-coreml',
      'laya-coreml': {
        protocol: 'v1',
        model: 'laya-rl-agent',
        socketPath: '/tmp/unused-criterion-fixture.sock',
      },
    }),
    () => ({
      capabilities: { maxQuestions: 256, maxChoices: 256, maxBytes: 262144 },
      async evaluate(batch) {
        return {
          provider: 'fixture',
          requestedModel: 'fixture',
          policyVersion: 'criterion-diagnostics',
          answers: batch.questions.map((question) =>
            question.id === 'semantic-constraints'
              ? {
                  id: question.id,
                  status: 'abstained' as const,
                  reason: 'insufficient' as const,
                }
              : {
                  id: question.id,
                  status: 'selected' as const,
                  choiceId:
                    question.id === 'semantic-reference'
                      ? 'contradicted'
                      : 'supported',
                },
          ),
        }
      },
    }),
  )
  const result = await assessRequestIntent(
    service,
    'criterion-diagnostics',
    context,
    candidate.decision,
    signal(),
  )
  assert.equal(result?.semantic, 'contradicted')
  assert.deepEqual(result?.semanticIssues, ['reference', 'constraints'])
})
