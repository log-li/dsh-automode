/**
 * Workflow regression guard (no external deps).
 *
 * Two GitHub Actions behaviours are easy to break and invisible to local CLI
 * checks:
 *   1. On `schedule`, `inputs.*` are null — a matrix fallback using
 *      `format('["{0}"]', inputs.target_tag)` yields `[""]` instead of both
 *      `alpha` and `next`, silently disabling half the canary.
 *   2. `gh release create/edit` does not infer `--prerelease` from a semver
 *      tag, and `npm publish` defaults to `latest` even for prereleases.
 *
 * This evaluates the real matrix expression from the committed workflow under
 * all trigger shapes and simulates the real shell blocks from release.yml with
 * stub binaries, so both branches are asserted without touching GitHub or npm.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const canary = readFileSync(new URL('../.github/workflows/dsh-alpha-canary.yml', import.meta.url), 'utf8');
const release = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

for (const [name, text] of [['dsh-alpha-canary.yml', canary], ['release.yml', release]]) {
  assert.ok(!text.includes('\t'), `${name} must not contain tabs`);
  assert.ok(!text.includes('\r'), `${name} must use LF line endings`);
}

console.log('canary matrix expression (schedule + workflow_dispatch)');
const matrixLine = canary.split('\n').find((l) => /^\s+tag:\s*\$\{\{\s*fromJSON\(/.test(l));
assert.ok(matrixLine, 'canary matrix tag expression missing');
const expr = matrixLine.match(/\$\{\{\s*(.+?)\s*\}\}/)?.[1];
assert.ok(expr, 'cannot extract canary matrix expression');
assert.ok(!expr.includes('format('), 'matrix must not interpolate nullable inputs through format()');
// GHA && / || / == and null semantics match JS for this expression; fromJSON is JSON.parse.
const evalMatrix = new Function('inputs', 'fromJSON', `return (${expr});`);
const cases = [
  ['schedule', {}, ['alpha', 'next']],
  ['dispatch-all', { target_tag: 'all', target_version: '' }, ['alpha', 'next']],
  ['dispatch-alpha', { target_tag: 'alpha', target_version: '' }, ['alpha']],
  ['dispatch-next', { target_tag: 'next', target_version: '' }, ['next']],
  ['dispatch-version (next default)', { target_tag: 'all', target_version: '0.4.0-rc.1' }, ['next']],
  ['dispatch-version+alpha', { target_tag: 'alpha', target_version: '0.4.0-alpha.3' }, ['alpha']],
  ['dispatch-version+next', { target_tag: 'next', target_version: '0.4.0-rc.1' }, ['next']],
];
for (const [label, rawInputs, expected] of cases) {
  const inputs = {
    target_tag: rawInputs.target_tag ?? null,
    target_version: rawInputs.target_version ?? null,
  };
  const actual = evalMatrix(inputs, JSON.parse);
  assert.deepEqual(actual, expected, `${label}: matrix tag must be ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  console.log(`  ok - ${label} → ${JSON.stringify(actual)}`);
}

assert.match(canary, /concurrency:\s*\n\s+group: \$\{\{ github\.workflow \}\}-\$\{\{ matrix\.tag \}\}/, 'concurrency group must be tag-isolated');
assert.match(canary, /TARGET_TAG: \$\{\{ matrix\.tag \}\}/, 'detect must receive matrix.tag');
assert.ok((canary.match(/\$\{\{ matrix\.tag \}\}/g) ?? []).length >= 6, 'sandbox, reports, and groups must be tag-isolated');
assert.match(canary, /^permissions:\n  contents: read\n  issues: write$/m, 'canary workflow needs issues: write for close/create');

/** Extract a named step's `run: |` shell body (indent 10). */
function stepRun(text, name) {
  const lines = text.split('\n');
  const idx = lines.findIndex((l) => l === `      - name: ${name}`);
  assert.ok(idx >= 0, `step "${name}" missing`);
  const runIdx = lines.findIndex((l, i) => i > idx && l === '        run: |' && i - idx < 30);
  assert.ok(runIdx >= 0, `run block for "${name}" missing`);
  const body = [];
  for (let i = runIdx + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (!l.startsWith('          ') && l.trim()) break;
    body.push(l.startsWith('          ') ? l.slice(10) : '');
  }
  assert.ok(body.join('\n').trim(), `empty run block for "${name}"`);
  return body.join('\n') + '\n';
}

console.log('release.yml publish and GitHub Release flags');
const publishSh = stepRun(release, 'Publish to npm (trusted publishing / OIDC; provenance signs the tarball)');
const ghSh = stepRun(release, 'Create GitHub Release with changelog');
const verifySh = stepRun(release, 'Verify release artifacts');

const bin = mkdtempSync(join(tmpdir(), 'dsh-workflow-stub-'));
const callLog = join(bin, 'calls.log');
const nodeBin = join(bin, 'node');
writeFileSync(nodeBin, `#!/bin/sh
if [ "$1" = "-p" ] && [ "$2" = 'require("./package.json").version' ]; then
  printf '%s\\n' "\${FAKE_VERSION#v}"
  exit 0
fi
exec ${JSON.stringify(process.execPath)} "$@"
`);
const stub = (cmd) => {
  const p = join(bin, cmd);
  writeFileSync(p, `#!/bin/sh
printf '%s %s\\n' '${cmd}' "$*" >> '${callLog}'
exit 0
`);
  chmodSync(p, 0o755);
};
chmodSync(nodeBin, 0o755);
stub('npm');
stub('gh');

function simulate(script, { version, ghViewExit = 0, tag = '' }) {
  writeFileSync(callLog, '');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_VERSION: version,
    FAKE_GH_VIEW_EXIT: String(ghViewExit),
    GITHUB_REF_NAME: tag,
  };
  // gh view is stubbed with a controllable exit code for create-vs-edit coverage.
  const ghBin = join(bin, 'gh');
  writeFileSync(ghBin, `#!/bin/sh
if [ "$1" = "release" ] && [ "$2" = "view" ]; then exit "\${FAKE_GH_VIEW_EXIT:-0}"; fi
printf '%s %s\\n' 'gh' "$*" >> '${callLog}'
exit 0
`);
  chmodSync(ghBin, 0o755);
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const out = execFileSync('/bin/sh', ['-c', script], { cwd: repoRoot, env, encoding: 'utf8' });
  return { calls: readFileSync(callLog, 'utf8').trim().split('\n').filter(Boolean), out };
}

for (const ghViewExit of [0, 1]) {
  const mode = ghViewExit === 0 ? 'edit' : 'create';
  for (const version of ['0.4.0-rc.1', '0.4.0-alpha.1', '0.4.0-rc.1+build.5', '0.4.1-alpha.1']) {
    const pub = simulate(publishSh, { version, ghViewExit });
    const npmCall = pub.calls.find((c) => c.startsWith('npm publish'));
    assert.match(npmCall, /--tag next/, `${version}: npm publish must use --tag next`);
    assert.match(npmCall, /--provenance --ignore-scripts/, `${version}: provenance/ignore-scripts preserved`);
    const rel = simulate(ghSh, { version, ghViewExit });
    const ghCall = rel.calls.find((c) => c.includes(`gh release ${mode} `));
    assert.ok(ghCall, `${version}: expected gh release ${mode}`);
    assert.match(ghCall, /--prerelease/, `${version}: gh release ${mode} must pass --prerelease`);
    if (mode === 'create') assert.match(ghCall, /--latest=false/, `${version}: gh release create must pass --latest=false`);
    else assert.ok(!ghCall.includes('--latest=false'), `${version}: gh release edit has no --latest=false`);
    console.log(`  ok - ${version} (${mode}): npm --tag next, gh --prerelease${mode === 'create' ? ' --latest=false' : ''}`);
  }
  for (const version of ['0.4.0', '0.4.0+build.5']) {
    const pub = simulate(publishSh, { version, ghViewExit });
    const npmCall = pub.calls.find((c) => c.startsWith('npm publish'));
    assert.ok(!npmCall.includes('--tag next'), `${version}: stable npm publish must not use --tag next`);
    const rel = simulate(ghSh, { version, ghViewExit });
    const ghCall = rel.calls.find((c) => c.includes(`gh release ${mode} `));
    assert.ok(!ghCall.includes('--prerelease'), `${version}: stable gh release must not pass --prerelease`);
    assert.ok(!ghCall.includes('--latest=false'), `${version}: stable gh release must not pass --latest=false`);
    console.log(`  ok - ${version} (${mode}): default latest flags`);
  }
}

console.log('release.yml tag/version match guard');
{
  const mismatch = (() => {
    try {
      simulate(verifySh, { version: '0.4.0', tag: 'v0.4.0-rc.1' });
      return false;
    } catch { return true; }
  })();
  assert.equal(mismatch, true, 'mismatched v* tag must fail the verify step');
  simulate(verifySh, { version: '0.4.0-rc.1', tag: 'v0.4.0-rc.1' });
  simulate(verifySh, { version: '0.4.0-rc.1', tag: 'main' }); // workflow_dispatch
  console.log('  ok - mismatched tag rejected; matching tag and branch dispatch allowed');
}

console.log('canary tracking issue lifecycle (stub gh, dry-run and live paths)');
{
  const canaryBin = mkdtempSync(join(tmpdir(), 'dsh-canary-gh-'));
  const stateFile = join(canaryBin, 'state.json');
  const callsFile = join(canaryBin, 'calls.log');
  const fixtureDir = join(canaryBin, 'fixtures');
  mkdirSync(fixtureDir, { recursive: true });
  const ghStub = join(canaryBin, 'gh');
  writeFileSync(ghStub, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CANARY_CALLS, args.join(' ') + '\\n');
const db = JSON.parse(fs.readFileSync(process.env.CANARY_STATE, 'utf8'));
const save = () => fs.writeFileSync(process.env.CANARY_STATE, JSON.stringify(db, null, 2));
const bodyOf = (p) => fs.readFileSync(p, 'utf8');
const flag = (name) => args[args.indexOf(name) + 1];
if (args[0] === 'label') process.exit(0);
if (args[0] === 'api') { process.stdout.write(JSON.stringify([db.issues])); process.exit(0); }
if (args[0] === 'issue' && args[1] === 'create') {
  db.issues.push({ number: ++db.next, state: 'open', title: flag('--title'), body: bodyOf(flag('--body-file')), pull_request: false });
  save(); process.exit(0);
}
if (args[0] === 'issue' && args[1] === 'edit') {
  const issue = db.issues.find((i) => String(i.number) === args[2]);
  if (!issue) process.exit(1);
  issue.title = flag('--title'); issue.body = bodyOf(flag('--body-file'));
  save(); process.exit(0);
}
if (args[0] === 'issue' && args[1] === 'comment') {
  db.comments.push({ number: Number(args[2]), body: bodyOf(flag('--body-file')) });
  save(); process.exit(0);
}
if (args[0] === 'issue' && args[1] === 'close') {
  const issue = db.issues.find((i) => String(i.number) === args[2]);
  if (!issue) process.exit(1);
  issue.state = 'closed'; save(); process.exit(0);
}
console.error('unexpected gh call: ' + args.join(' '));
process.exit(1);
`);
  chmodSync(ghStub, 0o755);
  const writeJson = (name, data) => {
    const f = join(fixtureDir, name);
    writeFileSync(f, JSON.stringify(data, null, 2));
    return f;
  };
  const peerOk = writeJson('peer-ok.json', {
    entries: [{ name: '@deepseek-ai/dsh-agent', range: '>=0.4.0-alpha.1 <0.5.0-0', default: true, includePrerelease: true }],
    defaultOk: true, includePrereleaseOk: true, hostDependencyCompat: {},
  });
  const peerBad = writeJson('peer-bad.json', {
    entries: [{ name: '@deepseek-ai/dsh-agent', range: '>=0.4.0-alpha.1 <0.5.0-0', default: false, includePrerelease: true }],
    defaultOk: false, includePrereleaseOk: true, hostDependencyCompat: {},
  });
  const install = writeJson('install.json', {
    normal: { ok: true, exitCode: 0, output: '' }, legacy: null,
    targetOk: true, usedMode: 'normal', installed: {}, peerSatisfaction: {},
  });
  const verify = writeJson('verify.json', {
    steps: ['check:privacy', 'typecheck', 'build', 'test', 'test:flow',
      'test:pathtrust', 'test:defaults', 'release:notes', 'isolated-host-load']
      .map((name) => ({ name, ok: true, exitCode: 0, output: '' })),
  });
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const canaryScript = join(repoRoot, '.github/scripts/dsh-alpha-canary.mjs');
  writeFileSync(stateFile, JSON.stringify({ next: 0, issues: [], comments: [] }));
  const report = ({ tag, version, ok, dryRun = false }) => {
    writeFileSync(callsFile, '');
    const env = {
      ...process.env,
      PATH: `${canaryBin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'log-li/dsh-automode',
      GITHUB_TOKEN: 'stub-token',
      RUNNER_TEMP: canaryBin,
      CANARY_STATE: stateFile,
      CANARY_CALLS: callsFile,
    };
    delete env.GITHUB_STEP_SUMMARY;
    execFileSync(process.execPath, [
      canaryScript, 'report', '--version', version, '--tag', tag,
      '--peer', ok ? peerOk : peerBad, '--install', install, '--verify', verify,
      '--run-url', 'https://github.com/log-li/dsh-automode/actions/runs/1',
      '--dry-run', String(dryRun),
    ], { cwd: repoRoot, env, encoding: 'utf8' });
    return {
      db: JSON.parse(readFileSync(stateFile, 'utf8')),
      calls: readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).filter((c) => c.startsWith('issue ')),
    };
  };

  let r = report({ tag: 'alpha', version: '0.4.0-alpha.1', ok: false });
  assert.equal(r.db.issues.length, 1);
  assert.equal(r.db.issues[0].state, 'open');
  assert.match(r.db.issues[0].title, /alpha 0\.4\.0-alpha\.1 incompatible/);
  assert.match(r.db.issues[0].body, /dsh-canary-state: \{"tag":"alpha","version":"0\.4\.0-alpha\.1","status":"incompatible"\}/);
  assert.ok(r.calls.some((c) => c.startsWith('issue create ')));

  r = report({ tag: 'alpha', version: '0.4.0-alpha.1', ok: true });
  assert.equal(r.db.issues[0].state, 'closed');
  assert.match(r.db.issues[0].body, /"status":"compatible"/);
  assert.match(r.db.issues[0].title, /compatible/);
  assert.deepEqual(r.calls.map((c) => c.split(' ')[1]), ['edit', 'comment', 'close']);
  const recovery = r.db.comments.at(-1);
  assert.equal(recovery.number, 1);
  assert.match(recovery.body, /alpha/);
  assert.match(recovery.body, /0\.4\.0-alpha\.1/);
  assert.ok(!recovery.body.includes('human decision'));
  console.log('  ok - red -> green updates title/body marker, comments version/tag once, and closes');

  r = report({ tag: 'alpha', version: '0.4.0-alpha.1', ok: true });
  assert.deepEqual(r.calls, []);
  assert.equal(r.db.issues.length, 1);
  console.log('  ok - green -> green with no open issue stays silent');

  // Recover from a transient close failure: comment already posted, issue still open.
  r.db.issues.push({
    number: 99, state: 'open', pull_request: false,
    title: 'DSH canary: alpha 0.4.0-alpha.1 compatible (was incompatible)',
    body: '<!-- dsh-canary-state: {"tag":"alpha","version":"0.4.0-alpha.1","status":"compatible"} -->\n',
  });
  r.db.comments.push({ number: 99, body: 'recovery already posted' });
  writeFileSync(stateFile, JSON.stringify(r.db));
  r = report({ tag: 'alpha', version: '0.4.0-alpha.1', ok: true });
  assert.equal(r.db.issues.find((i) => i.number === 99).state, 'closed');
  assert.equal(r.db.comments.length, 2);
  r.db.issues = r.db.issues.filter((i) => i.number !== 99);
  r.db.comments = r.db.comments.filter((c) => c.body !== 'recovery already posted');
  writeFileSync(stateFile, JSON.stringify(r.db));
  console.log('  ok - failed close is retried without a duplicate recovery comment');

  r = report({ tag: 'alpha', version: '0.4.0-alpha.1', ok: false });
  assert.equal(r.db.issues.length, 2);
  assert.equal(r.db.issues[0].state, 'closed');
  assert.equal(r.db.issues[1].state, 'open');
  assert.equal(r.db.comments.length, 1);
  console.log('  ok - same-version regression opens a fresh issue');

  r = report({ tag: 'alpha', version: '0.4.0-alpha.2', ok: false });
  assert.equal(r.db.issues.length, 2);
  assert.match(r.db.issues[1].body, /"version":"0\.4\.0-alpha\.2"/);
  console.log('  ok - new-version regression updates the open alpha issue');

  r = report({ tag: 'next', version: '0.4.0-rc.1', ok: false });
  assert.equal(r.db.issues.length, 3);
  assert.match(r.db.issues[2].title, /next 0\.4\.0-rc\.1 incompatible/);
  assert.equal(r.db.issues[1].state, 'open');
  r = report({ tag: 'next', version: '0.4.0-rc.1', ok: true });
  assert.equal(r.db.issues[2].state, 'closed');
  assert.equal(r.db.issues[1].state, 'open');
  assert.equal(r.db.comments.length, 2);
  r = report({ tag: 'alpha', version: '0.4.0-alpha.2', ok: true });
  assert.equal(r.db.issues[1].state, 'closed');
  assert.equal(r.db.comments.length, 3);
  console.log('  ok - alpha/next isolation: recovery closes only its own tag issue');

  r = report({ tag: 'next', version: '0.4.0-rc.2', ok: false, dryRun: true });
  assert.deepEqual(r.calls, []);
  assert.equal(r.db.issues.length, 3);
  console.log('  ok - dry-run performs no issue writes');
}

console.log('workflow guard passed');
