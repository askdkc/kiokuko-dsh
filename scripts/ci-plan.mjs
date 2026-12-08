// A small, conservative ownership map. Unknown inputs select the complete CI
// inventory; this schedules existing checks and never invents weaker variants.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, sourceDigest, partitionPlans, partitionPlan, verificationPlan } from './verification-contract.mjs';

export const ciPlatforms = Object.freeze({
  'linux-x64': { runner: 'ubuntu-24.04', platform: 'linux', architecture: 'x64' },
  'darwin-arm64': { runner: 'macos-latest', platform: 'darwin', architecture: 'arm64' },
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ordinaryRoots = /^(?:src\/(?:akinator|context|deep-thinker|diff-review|embedding|ledger|memory|model-tools)\/|src\/dsh\/(?:answer-review|coding-workflow|decisions|model-auto|models|observation-pack|orchestration|semantic-compaction|typesafe)\/)/;
const ordinaryFiles = /^src\/dsh\/(?:agenticreplay-|answer-|context-|continuity-|correction-|execution-|intake-|memory-|request-|session-|task-|tool-|turn-)[^/]+\.ts$/;
const shared = /^(?:src\/(?:config|db|repository|security|serialization|skills)\/|src\/(?:index|errors)\.ts$|src\/dsh\/(?:core\/|modules\/|generated\/|(?:composition|index|core-runtime|runtime|database|tools|commands|config|task-authority-context|lisp-tool-identity)\.ts$))/;
const fullInputs = /^(?:\.github\/|scripts\/|tests\/|skills\/|migrations\/|dsh\/|docs\/guardrail-licenses\/)|(?:^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|Cargo\.(?:toml|lock)|tsconfig[^/]*\.json|\.npmrc)$/;
const ui = /^src\/(?:client|models-client)\.ts$|^src\/dsh\/(?:model-selection-ui|session-log-surface|diff-review-surface)\.ts$/;
const codingUi = /^src\/dsh\/(?:coding-workflow\/|decisions\/akinator-classification\.ts$|task-startup\.ts$)/;
const native = /^(?:crates\/|lisp\/|guardrail\/|micro-judge\/|src\/dsh\/(?:lisp\/|host-adapter\/|native-[^/]+\.ts$|lisp-[^/]+\.ts$|[^/]*host[^/]*\.ts$|(?:host-adapter|owned-execution|paths|startup-recovery)\.ts$))/;

export function selectChanges(request) {
  const changes = request.changes;
  const full = reason => ({ mode: 'full', reason, browser: true, platforms: Object.keys(ciPlatforms) });
  if (request.dshSha !== undefined) {
    assert.match(request.dshSha, /^[a-f0-9]{40}$/, 'Latest official DSH must be resolved to a full SHA');
  }
  if (request.full) return full('scheduled, manual, tag, or explicit complete coverage');
  if (!request.available || !Array.isArray(changes) || !changes.length) return full('diff is unavailable or empty');
  if (request.releaseVersion) return { mode: 'release-bump', reason: `version-only release commit for v${request.releaseVersion}`, browser: false, platforms: [] };
  let browser = false, application = false;
  const platforms = new Set(['linux-x64']);
  for (const entry of changes) {
    const file = entry?.path;
    if (!['A', 'M'].includes(entry?.status) || typeof file !== 'string' || file.length > 1024
      || /[\x00-\x1f\\]/.test(file) || file.startsWith('/') || file.split('/').includes('..')) return full('rename, deletion, or ambiguous path/status');
    // Ordinary DSH unit and integration regressions run in the core lane.
    // Keep fixtures, helpers and independently owned suites on full coverage.
    const regression = /^tests\/dsh\/(?:unit|integration)\/(.+)\.test\.ts$/.exec(file);
    if (regression) {
      const source = `src/dsh/${regression[1]}.ts`;
      if (ordinaryFiles.test(source) || ordinaryRoots.test(source)) {
        application = true;
        if (codingUi.test(source)) browser = true;
        continue;
      }
    }
    if (fullInputs.test(file) || shared.test(file) || /\/(?:types|contracts|shared|utils)\.[cm]?tsx?$/.test(file)) return full('dependency, build, runtime asset, test contract, or shared input');
    if (/^(?:docs\/.+\.md|README(?:\.[\w-]+)?\.md|CHANGELOG\.md)$/.test(file)) continue;
    if (ui.test(file) || codingUi.test(file)) { browser = true; application = true; continue; }
    if (native.test(file)) {
      application = true;
      const affected = /(?:darwin|macos)/.test(file) ? ['darwin-arm64'] : /linux/.test(file)
        ? ['linux-x64'] : Object.keys(ciPlatforms);
      affected.forEach(key => platforms.add(key)); continue;
    }
    if ((ordinaryRoots.test(file) || ordinaryFiles.test(file)) && file.endsWith('.ts')) { application = true; continue; }
    return full('unowned or ambiguous input');
  }
  return application ? { mode: 'representative', reason: 'known affected application/host ownership', browser, platforms: [...platforms].sort() }
    : { mode: 'docs', reason: 'prose-only documentation', browser: false, platforms: [] };
}

export function lanePlan(contract, selection, id) {
  const lane = selection.lanes.find(lane => lane.id === id);
  assert.ok(lane, `Unknown selected lane: ${id}`);
  const checks = new Map();
  for (const selector of lane.selectors) {
    const plan = selector.partition ? partitionPlan(contract, selector.profile, selector.partition, lane.platform)
      : verificationPlan(contract, selector.profile, lane.platform);
    for (const check of plan.checks) {
      if (checks.has(check.id)) assert.ok(same(checks.get(check.id), check), `Conflicting check ownership: ${check.id}`);
      else checks.set(check.id, check);
    }
  }
  assert.ok(checks.size > 0);
  assert.ok([...checks.values()].every(check => (check.dependsOn ?? []).every(id => checks.has(id))), 'Missing selected dependency');
  if (selection.bundleScope !== 'release-review') assert.ok(!checks.has('pack-check'), 'Complete package acceptance needs all selected CI native targets');
  return { schema: 'verification-plan-v1', package: contract.package, profile: 'ci-selected', partition: id,
    platform: lane.platform, completeScope: false, checks: [...checks.values()] };
}

export function createCiPlan(contract, request, identity) {
  const chosen = selectChanges(request), lanes = [];
  if(identity.ciPlatform && chosen.platforms.length) {
    assert.equal(identity.ciPlatform,'linux-x64','Only the Linux x64 Depot CI platform is supported');
    chosen.mode='representative';
    chosen.reason=`${chosen.reason}; ${identity.ciPlatform}-only CI host`;
    chosen.platforms=[identity.ciPlatform];
  }
  if(identity.validationPlatform) {
    assert.notEqual(chosen.mode, 'full', 'Local validation cannot claim a complete release bundle');
    chosen.platforms = [...new Set(chosen.platforms.map(key => key === 'linux-x64' ? identity.validationPlatform : key))].sort();
  }
  const baseline = identity.validationPlatform ?? identity.ciPlatform ?? 'linux-x64';
  const select = (profile, partition) => ({ profile, ...(partition ? { partition } : {}) });
  const add = (id, key, selectors, release = false) => lanes.push({ id, key, ...ciPlatforms[key], selectors, release });
  const addLispNative = key => {
    for (const partition of ['native-1', 'native-2']) add(`lisp-${key}-${partition}`, key, [select('lisp', partition)]);
  };
  if (chosen.mode === 'full') {
    for (const plan of partitionPlans(contract, 'ci-main', 'linux')) {
      const selectors = [select('ci-main', plan.partition)];
      if (plan.partition === 'unit-evaluations') selectors.push(select('semantic'));
      add(`main-${plan.partition}`, 'linux-x64', selectors, plan.partition === 'consumers');
    }
    for (const plan of partitionPlans(contract, 'lisp', 'linux')) {
      add(`lisp-linux-x64-${plan.partition}`, 'linux-x64', [select('lisp', plan.partition)]);
    }
    // Request one hosted macOS verification runner. Keep both native shards
    // and the complete consumer, distribution, and semantic checks on it.
    const macLisp = partitionPlans(contract, 'lisp', 'darwin').map(plan => select('lisp', plan.partition));
    add('runtime-darwin-arm64', 'darwin-arm64', [...macLisp, select('ci-main', 'consumers'), select('semantic')]);
    add('browser', 'linux-x64', [select('browser')]);
  } else if (chosen.mode === 'representative') {
    for (const partition of ['unit-evaluations', 'integration']) {
      add(`core-${baseline}-${partition}`, baseline, [select('ci-main', partition)]);
    }
    addLispNative(baseline);
    add(`consumer-${baseline}`, baseline, [select('ci-main', 'consumers')]);
    for (const key of chosen.platforms.filter(key => key !== baseline)) {
      add(`host-${key}`, key, [select('semantic'), select('ci-main', 'consumers'), select('lisp', 'native-1'), select('lisp', 'native-2')]);
    }
    if (chosen.browser) add('browser', 'linux-x64', [select('browser')]);
  }
  const result = { schema: 'selected-ci-v1', request, ...chosen, identity,
    bundleScope: identity.validationPlatform ? 'local-validation' : chosen.mode === 'full' ? 'release-review' : 'representative',
    nativeTargets: chosen.platforms.map(key => ({ key, ...ciPlatforms[key] })), lanes };
  for (const lane of lanes) {
    const checks = lanePlan(contract, result, lane.id).checks;
    lane.fixture = checks.some(check => check.requires?.includes('dsh-native'));
    lane.cli = checks.some(check => ['dsh-cli-profile', 'dsh-cli-packed'].includes(check.id));
    lane.sbcl = checks.some(check => check.requires?.includes('sbcl'));
    lane.browser = lane.selectors.some(selector => selector.profile === 'browser');
    lane.pnpm = checks.some(check => check.requires?.includes('pnpm')) || lane.browser;
    lane.timeout = chosen.mode === 'representative' && (lane.id.startsWith('core-') || lane.id.startsWith('host-')) ? 40
      : lane.selectors.some(selector => selector.profile === 'lisp' && selector.partition?.startsWith('native-')) ? 25 : 20;
    // The combined macOS verification job inherits the former lanes' execution budgets.
    if (lane.platform === 'darwin' && lane.selectors.some(s => s.profile === 'semantic')
      && lane.selectors.some(s => s.profile === 'lisp')) lane.timeout = chosen.mode === 'full' ? 110 : 90;
    // Keep the existing setup allowance; sharing removes work, not test budgets.
    if (lane.fixture) lane.timeout += 30;
  }
  result.dshTargets = result.nativeTargets.filter(target => lanes.some(lane => lane.key === target.key && lane.fixture));
  result.jobCount = 2 + result.nativeTargets.length + result.dshTargets.length + lanes.length;
  result.digest = digest(JSON.stringify(result));
  return result;
}

export function validateCiPlan(contract, selection, identity) {
  if (!selection || selection.schema !== 'selected-ci-v1') return false;
  try { return same(selection, createCiPlan(contract, selection.request, identity)); }
  catch { return false; }
}
export function checkoutIdentity(root, validationPlatform, ciPlatform) {
  const toolchain = { node: process.version, npm: execFileSync('npm', ['--version'], { cwd: root, encoding: 'utf8' }).trim() };
  if(validationPlatform) {
    assert.notEqual(process.env.GITHUB_ACTIONS, 'true', 'Local validation plans cannot be used by GitHub CI');
    assert.equal(validationPlatform, `${process.platform}-${process.arch}`, 'Local validation host mismatch');
  }
  if(ciPlatform) {
    assert.equal(ciPlatform,'linux-x64','Only the Linux x64 Depot CI platform is supported');
    assert.equal(ciPlatform,`${process.platform}-${process.arch}`,'CI platform host mismatch');
  }
  return { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    sourceDigest: sourceDigest(root, { nativeTransport: false }),
    contractDigest: digest(readFileSync(path.join(root, 'scripts/verification.json'))), toolchain,
    ...(validationPlatform ? {validationPlatform} : {}), ...(ciPlatform ? {ciPlatform} : {}) };
}
export function readCiPlan(root, file) {
  const selection = JSON.parse(readFileSync(file, 'utf8'));
  const contract = JSON.parse(readFileSync(path.join(root, 'scripts/verification.json')));
  assert.ok(validateCiPlan(contract, selection, checkoutIdentity(root, selection.identity?.validationPlatform,selection.identity?.ciPlatform)), 'Selected CI plan is stale, altered, or belongs to another source/contract');
  assert.equal(process.version, selection.identity.toolchain.node, 'Selected Node toolchain mismatch');
  assert.equal(execFileSync('npm', ['--version'], { cwd: root, encoding: 'utf8' }).trim(), selection.identity.toolchain.npm, 'Selected npm toolchain mismatch');
  return selection;
}
export function nativeSelection(selection, entry) {
  assert.ok(selection.nativeTargets.some(target => target.key === `${entry.platform}-${entry.arch}`), 'Unselected native target');
  return { schema: 'selected-native-v1', planDigest: selection.digest, identity: selection.identity,
    bundleScope: selection.bundleScope, key: `${entry.platform}-${entry.arch}`, binarySha256: entry.sha256, compiler: entry.compiler };
}

function versionOnlyReleasePush(event, changes, base, git) {
  if (event.pull_request || !event.repository?.default_branch || event.ref !== `refs/heads/${event.repository.default_branch}`) return;
  const version = /^chore\(release\): v(\d+\.\d+\.\d+)$/.exec(event.head_commit?.message)?.[1];
  const manifests = ['package.json', 'package-lock.json'];
  if (!version || changes.length !== manifests.length ||
    !manifests.every(file => changes.some(change => change.status === 'M' && change.path === file))) return;
  if (git(['diff', '--summary', base, 'HEAD'])) return; // Includes file mode changes.

  // Recreate the expected npm version bump from the push base. Any other edit
  // to the manifests (including a dependency or install script) keeps full CI.
  const [pkg, lock] = manifests.map(file => JSON.parse(git(['show', `${base}:${file}`])));
  if (typeof pkg.version !== 'string' || pkg.version === version ||
    lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version) return;
  pkg.version = lock.version = lock.packages[''].version = version;
  const expected = [pkg, lock];
  if (manifests.every((file, i) => git(['show', `HEAD:${file}`]) === JSON.stringify(expected[i], null, 2) + '\n')) return version;
}

export function readChangedFiles(root, event, git = args => execFileSync('git', args, {cwd:root,encoding:'utf8'})) {
  try {
    const base = event.pull_request?.base?.sha ?? event.before;
    if (typeof base !== 'string' || !/^[0-9a-f]{40}$/.test(base) || /^0+$/.test(base)) return { available: false, changes: [] };
    const ancestor = event.pull_request ? git(['merge-base', base, 'HEAD']).trim() : base;
    if(!event.pull_request) git(['cat-file', '-e', `${base}^{commit}`]);
    const fields = git(['diff', '--name-status', '-z', '--find-renames', ancestor, 'HEAD']).split('\0');
    const changes = [];
    for (let i = 0; i < fields.length - 1;) {
      const status = fields[i++], file = fields[i++]; changes.push({ status, path: file });
      if (/^[RC]/.test(status)) i++;
    }
    const releaseVersion = versionOnlyReleasePush(event, changes, ancestor, git);
    return { available: true, changes, base: ancestor, ...(releaseVersion && {releaseVersion}) };
  } catch { return { available: false, changes: [] }; }
}
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const root = path.resolve(import.meta.dirname, '..'), output = process.argv[2];
  const ciPlatform=process.argv.find(arg=>arg.startsWith('--ci-platform='))?.slice(14);
  assert.ok(output, 'Usage: ci-plan.mjs output.json');
  const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH)) : {};
  const dshSha = process.env.KIOKUKO_EXPECTED_DSH_SHA;
  if (process.env.GITHUB_ACTIONS === 'true') assert.match(dshSha ?? '', /^[a-f0-9]{40}$/, 'CI must resolve latest official DSH before selecting coverage');
  const request = { ...readChangedFiles(root, event), ...(dshSha === undefined ? {} : {dshSha}), full: ['schedule', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME)
    || String(process.env.GITHUB_REF ?? '').startsWith('refs/tags/') };
  execFileSync('git', request.base ? ['diff', '--check', request.base, 'HEAD'] : ['diff', '--check'], { cwd: root, stdio: 'inherit' });
  const selection = createCiPlan(JSON.parse(readFileSync(path.join(root, 'scripts/verification.json'))), request, checkoutIdentity(root,undefined,ciPlatform));
  writeFileSync(output, JSON.stringify(selection, null, 2) + '\n');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
    `node_version=${process.version}\ndsh=${JSON.stringify(selection.dshTargets)}\nhas_dsh=${selection.dshTargets.length > 0}\nnative=${JSON.stringify(selection.nativeTargets)}\nlanes=${JSON.stringify(selection.lanes)}\nhas_native=${selection.nativeTargets.length > 0}\nhas_lanes=${selection.lanes.length > 0}\nfull=${selection.mode === 'full'}\n`);
  console.log(JSON.stringify({ mode: selection.mode, reason: selection.reason, jobs: selection.jobCount, native: selection.nativeTargets.map(x => x.key), lanes: selection.lanes.map(x => x.id), digest: selection.digest }));
}
