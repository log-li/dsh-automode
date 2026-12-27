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
import { mkdtempSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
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
  for (const version of ['0.4.0-rc.1', '0.4.0-alpha.1', '0.4.0-rc.1+build.5', '0.3.0-rc.5']) {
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

console.log('workflow guard passed');
