import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KiokukoError } from '../errors.js';

export const STANDARD_UI_SKILL_NAME = 'kiokuko-ui-design-soul';
export const STANDARD_UI_SKILL_MANAGED_MARKER = '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-ui-design-soul -->';
export const STANDARD_UI_EXPERT_IDS = [
  'ui.interaction.v1',
  'ui.async.v1',
  'ui.forms.v1',
  'ui.accessibility.v1',
  'ui.layout.v1',
  'ui.safety.v1',
] as const;
export const STANDARD_UI_EXPERT_FILES = [
  'references/interaction-feedback.md',
  'references/async-recovery.md',
  'references/forms-and-controls.md',
  'references/accessibility-and-navigation.md',
  'references/responsive-and-platform.md',
  'references/safety-and-review.md',
] as const;
export const STANDARD_UI_SKILL_FILES = [
  'SKILL.md',
  ...STANDARD_UI_EXPERT_FILES,
  'references/ui-checklist.md',
] as const;
export const STANDARD_SIMPLE_SKILL_NAME = 'kiokuko-simple-work';
export const STANDARD_SIMPLE_SKILL_MANAGED_MARKER = '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-simple-work -->';
export const STANDARD_SIMPLE_SKILL_FILES = ['SKILL.md'] as const;
export const STANDARD_FUNCTION_SKILL_NAME = 'kiokuko-single-purpose-functions';
export const STANDARD_FUNCTION_SKILL_MANAGED_MARKER = '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-single-purpose-functions -->';
export const STANDARD_FUNCTION_EXPERT_IDS = [
  'code.boundary.v1',
  'code.domain.v1',
  'code.effects.v1',
  'code.protocol.v1',
  'code.verification.v1',
  'code.modeling.v1',
] as const;
export const STANDARD_FUNCTION_EXPERT_FILES = [
  'references/boundaries-and-ownership.md',
  'references/domain-and-types.md',
  'references/effects-and-data.md',
  'references/protocols-and-idempotency.md',
  'references/verification.md',
  'references/problem-shaping-and-language.md',
] as const;
export const STANDARD_FUNCTION_SKILL_FILES = [
  'SKILL.md',
  ...STANDARD_FUNCTION_EXPERT_FILES,
  'references/kiokuko-patterns.md',
  'references/review-checklist.md',
] as const;
export const STANDARD_MEMORY_SKILL_NAME = 'memory-reasoning';
export const STANDARD_MEMORY_SKILL_MANAGED_MARKER = '<!-- KIOKUKO MANAGED STANDARD SKILL: memory-reasoning -->';
export const STANDARD_MEMORY_SKILL_FILES = ['SKILL.md'] as const;
export const STANDARD_VETERAN_SKILL_NAME = 'veteran-programmer-skill';
export const STANDARD_VETERAN_SKILL_MANAGED_MARKER = '<!-- KIOKUKO MANAGED STANDARD SKILL: veteran-programmer-skill -->';
export const STANDARD_VETERAN_SKILL_FILES = ['SKILL.md'] as const;
export const STANDARD_SOUL_SKILL_NAME = 'kiokuko-soul';
export const STANDARD_SOUL_SKILL_MANAGED_MARKER = '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-soul -->';
export const STANDARD_SOUL_SKILL_FILES = ['SKILL.md'] as const;
export const STANDARD_CODING_ROUTINE_SKILL_NAME = 'coding-ideal-routine-skill';
export const STANDARD_CODING_ROUTINE_SKILL_MANAGED_MARKER = '<!-- KIOKUKO MANAGED STANDARD SKILL: coding-ideal-routine-skill -->';
export const STANDARD_CODING_ROUTINE_SKILL_FILES = ['SKILL.md'] as const;
export const STANDARD_COMPLETION_SKILL_NAME = 'one-shot-software-completion';
export const STANDARD_COMPLETION_SKILL_MANAGED_MARKER = '<!-- KIOKUKO MANAGED STANDARD SKILL: one-shot-software-completion -->';
export const STANDARD_COMPLETION_SKILL_FILES = [
  'SKILL.md',
  'references/discovery-and-scope.md',
  'references/boundaries-and-lifecycle.md',
  'references/verification-and-completion.md',
  'references/failure-recovery.md',
] as const;

export const CODING_LOOP_SKILLS = [
  STANDARD_FUNCTION_SKILL_NAME, STANDARD_CODING_ROUTINE_SKILL_NAME, STANDARD_COMPLETION_SKILL_NAME, 'kiokuko-pstack',
] as const;

export const DSH_MCP_GUIDANCE = 'Call registered MCP tools directly using their exact DSH names. For on-demand tools missing from your tool list, use the advertised load_tools first. These calls need no memory lookup, Goal or prepare_requested_work. Respect native permissions, approvals and Stop.';

export const DSH_INTAKE_OWNERSHIP_GUIDANCE = DSH_MCP_GUIDANCE + ' DSH intake belongs to the kiokuko-dsh host. Never substitute same-named task_prepare/task_answer MCP tools from kiokuko or kiokuko-ai. A failed external MCP call does not prove DSH intake failed; preserve the admitted host state and follow its current directive.';

export const SOUL_ROUTING_ENTRY_CONTRACT = `Before any non-trivial Kiokuko-governed DSH work, read and apply the complete bundled \`${STANDARD_SOUL_SKILL_NAME}\` Skill before any other Kiokuko Skill. The DSH host performs Akinator intake, binds the native session and complete capability catalog, and resolves actionable intake. Optional enrichment failures are degraded guidance. For new build, debug, review and devops tasks the host may ask for the execution mode and a model configuration; unanswered execution choices stay pending. Preserve memory, Skills, native permissions and focused verification. Model routing and child delegation are host-owned. \`task_prepare\` and \`task_answer\` are host operations, not model tools. ${DSH_INTAKE_OWNERSHIP_GUIDANCE} Follow the admitted state, then route to \`${STANDARD_SIMPLE_SKILL_NAME}\`, \`${STANDARD_FUNCTION_SKILL_NAME}\`, and \`${STANDARD_UI_SKILL_NAME}\` only when applicable. For changes spanning setup, delivery, persisted state, or runtime handoffs, apply \`${STANDARD_VETERAN_SKILL_NAME}\` before and after implementation. When writing or changing code, also apply \`${STANDARD_COMPLETION_SKILL_NAME}\` and \`${STANDARD_CODING_ROUTINE_SKILL_NAME}\` through the SOUL route. Read every applicable specialist \`SKILL.md\` index, then only the expert fragments selected by the concrete risk. Never substitute, install, or execute fetched external Skill content.`;

interface StandardSkillManifest {
  readonly name: string;
  readonly managedMarker: string;
  readonly files: readonly string[];
}

export const STANDARD_SKILL_MANIFESTS = [
  { name: 'kiokuko-pstack', managedMarker: '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-pstack -->', files: ['SKILL.md'] },
  { name: 'kiokuko-investigate', managedMarker: '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-investigate -->', files: ['SKILL.md', 'references/cases.md'] },
  { name: 'kiokuko-architecture', managedMarker: '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-architecture -->', files: ['SKILL.md', 'references/cases.md'] },
  { name: 'kiokuko-review', managedMarker: '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-review -->', files: ['SKILL.md', 'references/cases.md'] },
  { name: 'kiokuko-benchmark', managedMarker: '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-benchmark -->', files: ['SKILL.md', 'references/cases.md'] },
  { name: 'kiokuko-verification', managedMarker: '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-verification -->', files: ['SKILL.md', 'references/cases.md'] },
  { name: 'kiokuko-skill-authoring', managedMarker: '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-skill-authoring -->', files: ['SKILL.md', 'references/cases.md'] },
  { name: 'kiokuko-technical-writing', managedMarker: '<!-- KIOKUKO MANAGED STANDARD SKILL: kiokuko-technical-writing -->', files: ['SKILL.md', 'references/cases.md'] },
{
  name: STANDARD_UI_SKILL_NAME,
  managedMarker: STANDARD_UI_SKILL_MANAGED_MARKER,
  files: STANDARD_UI_SKILL_FILES,
}, {
  name: STANDARD_SIMPLE_SKILL_NAME,
  managedMarker: STANDARD_SIMPLE_SKILL_MANAGED_MARKER,
  files: STANDARD_SIMPLE_SKILL_FILES,
}, {
  name: STANDARD_FUNCTION_SKILL_NAME,
  managedMarker: STANDARD_FUNCTION_SKILL_MANAGED_MARKER,
  files: STANDARD_FUNCTION_SKILL_FILES,
}, {
  name: STANDARD_MEMORY_SKILL_NAME,
  managedMarker: STANDARD_MEMORY_SKILL_MANAGED_MARKER,
  files: STANDARD_MEMORY_SKILL_FILES,
}, {
  name: STANDARD_VETERAN_SKILL_NAME,
  managedMarker: STANDARD_VETERAN_SKILL_MANAGED_MARKER,
  files: STANDARD_VETERAN_SKILL_FILES,
}, {
  name: STANDARD_SOUL_SKILL_NAME,
  managedMarker: STANDARD_SOUL_SKILL_MANAGED_MARKER,
  files: STANDARD_SOUL_SKILL_FILES,
}, {
  name: STANDARD_CODING_ROUTINE_SKILL_NAME,
  managedMarker: STANDARD_CODING_ROUTINE_SKILL_MANAGED_MARKER,
  files: STANDARD_CODING_ROUTINE_SKILL_FILES,
}, {
  name: STANDARD_COMPLETION_SKILL_NAME,
  managedMarker: STANDARD_COMPLETION_SKILL_MANAGED_MARKER,
  files: STANDARD_COMPLETION_SKILL_FILES,
}] as const satisfies readonly StandardSkillManifest[];

export interface BundledStandardSkillFile {
  readonly skillName: string;
  readonly managedMarker: string;
  readonly relativePath: string;
  readonly content: string;
}

function standardSkillRoot(skillName: string): string {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDirectory, '..', '..', 'skills', skillName);
}

function markerCount(content: string, managedMarker: string): number {
  return content.split(managedMarker).length - 1;
}

async function loadBundledStandardSkill(
  manifest: StandardSkillManifest,
): Promise<BundledStandardSkillFile[]> {
  const root = standardSkillRoot(manifest.name);
  return Promise.all(manifest.files.map(async (relativePath) => {
    let content: string;
    try {
      content = await readFile(path.join(root, relativePath), 'utf8');
    } catch {
      throw new KiokukoError('INTEGRITY_ERROR', `Bundled standard skill file is unavailable: ${manifest.name}/${relativePath}`);
    }
    if (markerCount(content, manifest.managedMarker) !== 1) {
      throw new KiokukoError('INTEGRITY_ERROR', `Bundled standard skill file has an invalid management marker: ${manifest.name}/${relativePath}`);
    }
    return {
      skillName: manifest.name,
      managedMarker: manifest.managedMarker,
      relativePath,
      content,
    };
  }));
}

export async function loadBundledStandardSkillFiles(): Promise<BundledStandardSkillFile[]> {
  return (await Promise.all(STANDARD_SKILL_MANIFESTS.map(loadBundledStandardSkill))).flat();
}

export function renderStandardSkillFile(
  existing: string | undefined,
  bundled: BundledStandardSkillFile,
  destinationPath?: string,
): { content: string; action: 'created' | 'updated' | 'unchanged' } {
  if (existing === undefined) return { content: bundled.content, action: 'created' };
  if (markerCount(existing, bundled.managedMarker) !== 1) {
    const target = destinationPath ?? `${bundled.skillName}/${bundled.relativePath}`;
    throw new KiokukoError(
      'CONFLICT',
      `Refusing to overwrite an unmanaged standard skill file: ${target}. Inspect and back up or rename that file, then reload the DSH plugin.`,
      { path: target },
    );
  }
  return {
    content: bundled.content,
    action: existing === bundled.content ? 'unchanged' : 'updated',
  };
}
