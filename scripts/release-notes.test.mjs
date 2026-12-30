/**
 * Release notes wording hard gate (red/green).
 *
 * Release notes are user-facing: internal verification / CI / credential /
 * dist-tag process talk stays in the spec or commit. These tests pin:
 *   1. bilingual user-facing entries pass (both halves present, no process words);
 *   2. process wording fails with exit 1 and names the matched rule;
 *   3. release.yml validates notes before publishing / creating a Release.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertReleaseNotesClean,
  extractReleaseNotes,
  findForbiddenReleaseNotes,
} from './release-notes.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'release-notes.mjs');
const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const releaseWorkflow = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
const ciWorkflow = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}

function cleanup(dir) {
  const trash = join(homedir(), 'bin', 'trash');
  if (existsSync(trash)) {
    spawnSync(trash, [dir], { stdio: 'ignore' });
  } else {
    // CI runners have no ~/bin/trash; keep the fallback local to test cleanup.
    rmSync(dir, { recursive: true, force: true });
  }
}

test('current version notes are bilingual and pass the wording gate', () => {
  const notes = extractReleaseNotes(changelog, pkg.version);
  assert.match(notes, /### (Added|Changed|Fixed|Security|Removed|Deprecated)/, 'English half missing');
  assert.match(notes, /### (新增|变更|修复|安全|移除|弃用)/, 'Chinese half missing');
  assert.deepEqual(findForbiddenReleaseNotes(notes), []);
  assert.doesNotThrow(() => assertReleaseNotesClean(notes));
});

test('Unreleased notes pass the wording gate', () => {
  const notes = extractReleaseNotes(changelog, 'Unreleased');
  assert.match(notes, /### Changed/);
  assert.match(notes, /### 变更/);
  assert.deepEqual(findForbiddenReleaseNotes(notes), []);
});

test('red: each internal process phrase fails and names the rule', () => {
  const banned = [
    'Verified with the isolated host.',
    'E2E passed in the sandbox.',
    'All 217 tests passed.',
    'Published to npm latest from the release branch.',
    'The dist-tag moved to next.',
    'A route credential was injected at boot.',
    '凭据不随包附带。',
    '隔离实测全绿。',
    '门禁全绿。',
    'CI 通过。',
    'typecheck and build are green.',
    '### Notes\n\nInternal details.',
    '### 说明\n\n内部细节。',
  ];
  for (const phrase of banned) {
    const fake = `## [9.9.9] — 2099-01-01\n\n${phrase}`;
    const hits = findForbiddenReleaseNotes(fake);
    assert.ok(hits.length > 0, `must flag: ${phrase}`);
    assert.throws(() => assertReleaseNotesClean(fake), /internal process wording/);
  }
});

test('green: user-facing bilingual entries pass (no false positive on version ranges)', () => {
  const good = [
    '## [9.9.9] — 2099-01-01',
    '',
    '### Changed',
    '- Minimum host is now `@deepseek-ai/dsh@0.4.x`; users on 0.3.x should install `@log.li/dsh-automode@0.19.0`.',
    '',
    '---',
    '',
    '## [9.9.9] — 2099-01-01',
    '',
    '### 变更',
    '- 最低宿主版本提升至 `@deepseek-ai/dsh@0.4.x`，仍在使用 0.3.x 的用户请安装 `@log.li/dsh-automode@0.19.0`。',
  ].join('\n');
  assert.deepEqual(findForbiddenReleaseNotes(good), []);
});

test('CLI: red fake CHANGELOG exits 1 and names the hit; real version exits 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-gate-'));
  try {
    const bad = join(dir, 'CHANGELOG.md');
    writeFileSync(
      bad,
      '# Changelog\n\n## [9.9.9] — 2099-01-01\n\n### Changed\n- E2E 隔离实测全绿；tests passed。\n',
    );
    const red = spawnSync(process.execPath, [SCRIPT, '--file', bad, '--check', '9.9.9'], {
      encoding: 'utf8',
    });
    assert.equal(red.status, 1, red.stderr);
    assert.match(red.stderr, /Release notes contain internal process wording/);
    assert.match(red.stderr, /E2E/);
    assert.match(red.stderr, /凭据|隔离实测|全绿/);

    const greenCheck = spawnSync(process.execPath, [SCRIPT, '--check', pkg.version], {
      encoding: 'utf8',
    });
    assert.equal(greenCheck.status, 0, greenCheck.stderr);
    assert.match(greenCheck.stdout, /release notes ok/);

    const greenExtract = spawnSync(process.execPath, [SCRIPT, pkg.version], { encoding: 'utf8' });
    assert.equal(greenExtract.status, 0, greenExtract.stderr);
    assert.match(greenExtract.stdout, /### Changed/);
    assert.match(greenExtract.stdout, /### 变更/);
  } finally {
    cleanup(dir);
  }
});

test('CLI: --check on a version absent from CHANGELOG exits 1 instead of accepting the fallback pointer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-missing-'));
  try {
    const clean = join(dir, 'CHANGELOG.md');
    writeFileSync(
      clean,
      '# Changelog\n\n## [9.9.9] — 2099-01-01\n\n### Changed\n- A real user-facing note.\n',
    );
    const green = spawnSync(process.execPath, [SCRIPT, '--file', clean, '--check', '9.9.9'], {
      encoding: 'utf8',
    });
    assert.equal(green.status, 0, green.stderr);
    assert.match(green.stdout, /release notes ok: 9\.9\.9/);

    const missing = spawnSync(process.execPath, [SCRIPT, '--file', clean, '--check', '9.9.8'], {
      encoding: 'utf8',
    });
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /no release notes section for 9\.9\.8/);
    assert.doesNotMatch(missing.stdout, /release notes ok/);
  } finally {
    cleanup(dir);
  }
});

test('release.yml validates release notes before publish; CI and release run privacy + history checkout', () => {
  assert.match(releaseWorkflow, /node scripts\/release-notes\.mjs --check/);
  assert.ok(
    releaseWorkflow.indexOf('--check') < releaseWorkflow.indexOf('Publish to npm'),
    'release notes validation must run before publish',
  );
  assert.match(releaseWorkflow, /npm run check:privacy/);
  assert.ok(releaseWorkflow.indexOf('check:privacy') < releaseWorkflow.indexOf('Publish to npm'));
  assert.match(releaseWorkflow, /fetch-depth:\s*0/);
  assert.match(ciWorkflow, /npm run check:privacy/);
  assert.match(ciWorkflow, /fetch-depth:\s*0/);
});

console.log(`release-notes gate passed (${passed} tests)`);
