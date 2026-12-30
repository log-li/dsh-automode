/**
 * Privacy gate (working tree + origin/main..HEAD history) red/green tests.
 *
 * Uses isolated temp git repos. Secret-ish strings are assembled from fragments
 * so this test file itself stays clean under the working-tree scan.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'privacy-check.mjs');
const SECRET_PATH = ['/Us', 'ers/alice/private.txt'].join('');
const SECRET_TOKEN = ['sk-', 'abcdefghijklmnop1234'].join('');
const INTERNAL_TOOL = ['open', 'claw'].join('');
const INTERNAL_MODEL = ['deepseek-v4.1', '-flash'].join('');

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
    // CI runners have no ~/bin/trash; keep the fallback local to temp cleanup.
    rmSync(dir, { recursive: true, force: true });
  }
}

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function initRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'automode-privacy-gate-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.invalid']);
  git(dir, ['config', 'user.name', 'Test']);
  writeFileSync(join(dir, 'README.md'), 'clean\n');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'chore: init']);
  git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  return dir;
}

function runCheck(cwd) {
  return spawnSync(process.execPath, [SCRIPT], { cwd, encoding: 'utf8' });
}

test('red: ancestor commit leaks a local path; neutralizing it later still fails history scan', () => {
  const dir = initRepo();
  try {
    writeFileSync(join(dir, 'README.md'), `contact ${SECRET_PATH}\n`);
    git(dir, ['add', 'README.md']);
    git(dir, ['commit', '-q', '-m', 'docs: add contact note']);
    const ancestor = git(dir, ['rev-parse', 'HEAD']);
    writeFileSync(join(dir, 'README.md'), 'clean again\n');
    git(dir, ['add', 'README.md']);
    git(dir, ['commit', '-q', '-m', 'docs: remove contact note']);
    const latest = git(dir, ['rev-parse', 'HEAD']);
    assert.ok(!readFileSync(join(dir, 'README.md'), 'utf8').includes(SECRET_PATH));

    const result = runCheck(dir);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /privacy check failed/);
    assert.ok(result.stderr.includes(ancestor.slice(0, 12)), result.stderr);
    assert.ok(!result.stderr.includes(latest.slice(0, 12)), result.stderr);
    assert.match(result.stderr, /local path/);
  } finally {
    cleanup(dir);
  }
});

test('red: commit message with an API token fails history scan', () => {
  const dir = initRepo();
  try {
    writeFileSync(join(dir, 'README.md'), 'clean change\n');
    git(dir, ['add', 'README.md']);
    git(dir, ['commit', '-q', '-m', `chore: test ${SECRET_TOKEN}`]);
    const result = runCheck(dir);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /API key token/);
    assert.match(result.stderr, /message/);
  } finally {
    cleanup(dir);
  }
});

test('red: working tree with sensitive token / internal tool / internal model fails', () => {
  const dir = initRepo();
  try {
    writeFileSync(
      join(dir, 'notes.txt'),
      `key=${SECRET_TOKEN}\ntool=${INTERNAL_TOOL}\nmodel=${INTERNAL_MODEL}\n`,
    );
    git(dir, ['add', 'notes.txt']);
    const result = runCheck(dir);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /API key token/);
    assert.match(result.stderr, /internal tool name/);
    assert.match(result.stderr, /internal model/);
    assert.ok(result.stderr.includes('notes.txt'), result.stderr);
  } finally {
    cleanup(dir);
  }
});

test('green: documented placeholders (/Users/<user>, /Users/x, /Users/you, /home/x) pass', () => {
  const dir = initRepo();
  try {
    const placeholders = [
      '/Users/<user>/Project',
      '/Users/x/OneDrive',
      '/Users/you/Projects',
      '/Users/example/Documents',
      '/home/x',
      'C:\\Users\\<user>\\file',
    ].join('\n');
    writeFileSync(join(dir, 'README.md'), `${placeholders}\n`);
    git(dir, ['add', 'README.md']);
    git(dir, ['commit', '-q', '-m', 'docs: placeholder paths']);
    const result = runCheck(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /privacy check passed/);
  } finally {
    cleanup(dir);
  }
});

test('green: clean history passes', () => {
  const dir = initRepo();
  try {
    writeFileSync(join(dir, 'README.md'), 'clean change\n');
    git(dir, ['add', 'README.md']);
    git(dir, ['commit', '-q', '-m', 'docs: clean update']);
    const result = runCheck(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /privacy check passed/);
  } finally {
    cleanup(dir);
  }
});

test('non-git directory (tarball) scans the working tree instead of crashing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'automode-privacy-tarball-'));
  try {
    writeFileSync(join(dir, 'README.md'), 'clean export\n');
    const clean = runCheck(dir);
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /privacy check passed/);
    assert.match(clean.stdout, /history scan skipped/);

    writeFileSync(join(dir, 'notes.txt'), `key=${SECRET_TOKEN}\n`);
    const dirty = runCheck(dir);
    assert.equal(dirty.status, 1, dirty.stderr);
    assert.match(dirty.stderr, /privacy check failed/);
    assert.match(dirty.stderr, /API key token/);
    assert.ok(dirty.stderr.includes('notes.txt'), dirty.stderr);
  } finally {
    cleanup(dir);
  }
});

test('current repository passes (working tree + origin/main..HEAD)', () => {
  const result = runCheck(ROOT);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /privacy check passed/);
});

console.log(`privacy gate tests passed (${passed} tests)`);
