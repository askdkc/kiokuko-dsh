import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { buildDshMessageSources } from '../../../src/dsh/message-sources.js'
import { compileSkillBundle } from '../../../src/dsh/skill-compiler.js'
import { DshSkillPrompts } from '../../../src/dsh/skill-prompts.js'
import { loadSkillSources } from '../../../src/dsh/skill-sources.js'
import { createStandardSkillProvider } from '../../../src/dsh/standard-skill-provider.js'

const name = 'one-shot-software-completion'
const admitted = {
  task: 'Complete the requested code change.', intakeStatus: 'ready', nextAction: 'proceed',
  memoryPolicy: { memoryReasoningRequired: false, contextWithheld: false }, context: null,
} as const

test('completion guidance is discoverable and delivers only the selected reference in full and compiled modes', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'completion-skill-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sources = await loadSkillSources()
  const entry = sources.find(source => source.name === name && source.relativePath === 'SKILL.md')
  assert.ok(entry, 'completion Skill must be in the packaged inventory')
  const references = sources.filter(source => source.name === name && source.relativePath.startsWith('references/'))
  assert.equal(references.length, 4)
  // Byte budgets are reproducible input-size limits, not model token counts.
  // The actual delivered core + selected reference budget is enforced below.
  const artifact = pathToFileURL(path.join(directory, 'bundle.json'))
  await writeFile(artifact, JSON.stringify(compileSkillBundle(sources)))
  for (const mode of ['full', 'compiled'] as const) {
    const prompts = new DshSkillPrompts({ mode }, artifact)
    const provider = createStandardSkillProvider(prompts)
    try {
      const listed = await provider.list({})
      const candidates = 'candidates' in listed ? listed.candidates : listed
      const candidate = candidates.find(skill => skill.name === name)
      assert.ok(candidate)
      assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true })
      const definition = await provider.get(candidate, {})
      assert.ok(definition)
      const unrelated = await buildDshMessageSources({ ...admitted, skillPrompts: prompts })
      assert.ok(!unrelated.some(source => source.name === name))
      for (const reference of references) {
        const messages = await buildDshMessageSources({ ...admitted, skillPrompts: prompts,
          routeSkillNames: [name] })
        assert.equal(messages.find(source => source.name === name)?.text, definition.content)
        assert.deepEqual(messages.filter(source => source.kind === 'route-skill').map(source => source.text), [definition.content])
        assert.ok(messages.filter(source => source.kind === 'route-skill')
          .reduce((bytes, source) => bytes + Buffer.byteLength(source.text), 0) <= 14_336)
      }
      assert.ok(prompts.diagnostics().every(diagnostic => !diagnostic.fallback))
    } finally { provider.dispose() }
  }
})


test('admitted DSH prompts distinguish direct MCP calls from host intake in both SOUL contexts', async () => {
  for (const soulInSystemPrompt of [false, true]) {
    const sources = await buildDshMessageSources({ ...admitted, soulInSystemPrompt })
    const admission = sources.find(source => source.kind === 'soul')!.text
    assert.match(admission, /Call registered MCP tools directly.*no memory lookup, Goal or prepare_requested_work/)
    assert.match(admission, /native permissions, approvals and Stop/)
    assert.match(admission, /Never substitute same-named task_prepare\/task_answer MCP tools from kiokuko or kiokuko-ai/)
    assert.match(admission, /A failed external MCP call does not prove DSH intake failed/)
    assert.match(admission, /nextAction=proceed/)
  }
})
