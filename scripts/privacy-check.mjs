/**
 * Privacy gate — run BEFORE a commit exists, not after.
 *
 * Why pre-commit: git history is append-only. A string that reaches a commit
 * stays visible in that commit forever; a later "sanitize" commit only adds a
 * new tree — it cannot remove what the old commits already publish (2026-09-16,
 * dsh-automode: `/Users/<user>/…` sat in 8 commits of a public repo, and the
 * sanitizing commit `a75a7f3` did not undo any of them).
 *
 * The gate covers:
 *   1. every working-tree file (tracked + not-ignored new files);
 *   2. every unpushed commit in `origin/main..HEAD` (or `main..HEAD` if there
 *      is no remote-tracking ref): commit messages AND added `+` diff lines.
 *
 * It blocks real local paths (`/Users/<name>`, `/home/<name>`, `C:\Users\…`),
 * the local username/hostname, secret tokens, and internal gateway/route/tool/
 * model names. Documented placeholders (`/Users/<user>`, `/Users/x`,
 * `/Users/you`, `/Users/example`, `/home/x`, …) are allowed.
 *
 * Usage:
 *   node scripts/privacy-check.mjs            # working tree + origin/main..HEAD
 *   node scripts/privacy-check.mjs --staged   # only what is staged (pre-commit hook)
 *   node scripts/privacy-check.mjs --base <ref> --root <dir>
 *
 * The script itself contains the detection patterns, so it is excluded from
 * both the working-tree and diff scans by relative path.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';

const SELF_REL = 'scripts/privacy-check.mjs';
const GENERIC_CI_USERS = new Set([
  'runner',
  'root',
  'user',
  'ubuntu',
  'node',
  'ci',
  'github',
  'actions',
  'administrator',
  'vagrant',
  'ec2-user',
  'codespace',
  'vscode',
]);

export const PLACEHOLDER_SEGMENTS = new Set([
  '<user>',
  '<username>',
  '<name>',
  '<profile>',
  '<you>',
  '<你>',
  '<home>',
  'x',
  'you',
  'user',
  'username',
  'example',
]);

function isPlaceholderSegment(seg) {
  const cleaned = seg.replace(/[.,;:)]+$/, '');
  if (PLACEHOLDER_SEGMENTS.has(cleaned.toLowerCase())) return true;
  if (/^<[^>]+>$/.test(cleaned)) return true;
  if (/^\$\{[^}]+\}$/.test(cleaned)) return true;
  return false;
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value === '') throw new Error(`${name} requires a value`);
  return value;
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Literal strings that must not appear in repo text. */
export function needles({ home = homedir(), user = userInfo().username, host = hostname() } = {}) {
  const out = new Set();
  if (home) {
    out.add(home);
    out.add(home.replace(/\/+$/, ''));
  }
  if (user && user.length > 2) {
    out.add(`/Users/${user}`);
    out.add(`/home/${user}`);
    out.add(`C:\\Users\\${user}`);
  }
  if (host && host.length > 3) out.add(host);
  return [...out].filter((n) => n.length > 3);
}

function localUsernames({ user } = {}) {
  const names = new Set();
  const info = user ?? (() => {
    try {
      return userInfo().username;
    } catch {
      return undefined;
    }
  })();
  if (info) names.add(info);
  for (const value of [process.env.USER, process.env.USERNAME]) {
    if (value) names.add(value);
  }
  return [...names].filter(
    (name) => name.length >= 3 && !GENERIC_CI_USERS.has(name.toLowerCase()),
  );
}

function unsafePathLabel(line) {
  const checks = [
    { label: 'local path (/Users/)', re: /\/Users\/([^/\s"'`)]+)/g },
    { label: 'local path (/home/)', re: /\/home\/([^/\s"'`)]+)/g },
    { label: 'local path (C:\\Users\\)', re: /[A-Za-z]:[\\/]Users[\\/]([^\\/\s"'`)]+)/g },
  ];
  for (const { label, re } of checks) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (!isPlaceholderSegment(m[1])) return label;
    }
  }
  return null;
}

function buildRules(opts = {}) {
  const rules = [];
  for (const literal of needles(opts)) {
    rules.push({ label: 'local identity', literal, re: null });
  }
  rules.push({ label: 'local path', re: /$^/, custom: unsafePathLabel });
  for (const name of localUsernames(opts)) {
    rules.push({
      label: 'local username',
      re: new RegExp(`(?:^|[^A-Za-z0-9_])${escapeRe(name)}(?![A-Za-z0-9_])`),
    });
  }
  rules.push(
    { label: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
    { label: 'API key token', re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/ },
    { label: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
    { label: 'npm token', re: /\bnpm_[A-Za-z0-9]{20,}\b/ },
    { label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
    { label: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    { label: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}/ },
    { label: 'internal route', re: /opencode-go\/(?:deepseek|glm|hy4|claude|gemini)/i },
    {
      label: 'internal model',
      re: /\b(?:deepseek-v4\.1-flash(?:-sg)?|hy4-flash|gemini-helium|gemini-4-neon|gemini-4-carbon|claude-sonnet-5-5|claude-opus-5-5)\b/i,
    },
    {
      label: 'internal tool name',
      re: /\b(?:orca|codebuddy|openclaw|antigravity|gemini-cli|claude-code|codex-cli)\b/i,
    },
    { label: 'internal agent path', re: /(?:^|[\s"'`(])\.pi\/agent(?:\/|\b)/ },
  );
  return rules;
}

function isSkippedPath(normalized) {
  return normalized === SELF_REL || normalized.endsWith(`/${SELF_REL}`);
}

function matchRules(line, rules) {
  const matched = [];
  for (const rule of rules) {
    if (rule.literal !== undefined) {
      if (line.includes(rule.literal)) matched.push({ label: rule.label, needle: rule.literal });
    } else if (rule.custom) {
      const label = rule.custom(line);
      if (label) matched.push({ label, needle: label });
    } else if (rule.re.test(line)) {
      matched.push({ label: rule.label, needle: rule.label });
    }
  }
  return matched;
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitOk(root, args) {
  try {
    git(root, args);
    return true;
  } catch {
    return false;
  }
}

/** Recursive fallback file list for a directory that is not a git work tree. */
function walkFiles(root, relDir = '') {
  const out = [];
  const entries = readdirSync(join(root, relDir), { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walkFiles(root, rel));
    else out.push(rel);
  }
  return out.sort();
}

/** File list for the mode: staged only, or every tracked / non-ignored file. */
export function targetFiles(stagedOnly, root = process.cwd()) {
  if (stagedOnly) {
    return git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
      .split('\n').map((s) => s.trim()).filter(Boolean);
  }
  try {
    return git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
      .replace(/\0/g, '\n')
      .split('\n').map((s) => s.trim()).filter(Boolean);
  } catch {
    // Tarball / exported trees have no .git: scan the working tree instead of failing.
    return walkFiles(root);
  }
}

/**
 * Scan explicit files for local identity, path, credential and internal-name
 * leaks. Kept as a pure helper for the smoke test.
 * @returns {Array<{file: string, line: number, needle: string, rule: string, text: string}>}
 */
export function scan(files, opts = {}) {
  const rules = buildRules(opts);
  const hits = [];
  for (const file of files) {
    const normalized = String(file).split('\\').join('/');
    if (isSkippedPath(normalized)) continue;
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue; // unreadable / binary / deleted
    }
    if (text.includes('\u0000')) continue; // binary
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      for (const hit of matchRules(line, rules)) {
        hits.push({
          file,
          line: i + 1,
          needle: hit.needle,
          rule: hit.label,
          text: line.trim().slice(0, 160),
        });
      }
    });
  }
  return hits;
}

function scanWorkingTree(root, rules, findings, stagedOnly = false) {
  const files = targetFiles(stagedOnly, root);
  let scanned = 0;
  for (const rel of files) {
    const normalized = rel.split('\\').join('/');
    if (isSkippedPath(normalized)) continue;
    const full = join(root, rel);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const buffer = readFileSync(full);
    if (buffer.subarray(0, 8192).includes(0)) continue;
    scanned += 1;
    const lines = buffer.toString('utf8').split('\n');
    lines.forEach((line, i) => {
      for (const hit of matchRules(line, rules)) {
        findings.push({
          where: `${normalized}:${i + 1}`,
          rule: hit.rule ?? hit.label,
        });
      }
    });
  }
  return scanned;
}

function scanDiff(sha, diff, rules, findings) {
  const short = sha.slice(0, 12);
  let file = null;
  let newLine = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = null;
      continue;
    }
    if (line.startsWith('+++ b/')) {
      file = line.slice(6);
      continue;
    }
    if (line.startsWith('+++ ')) {
      file = null;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (file === null) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      const added = line.slice(1);
      if (!isSkippedPath(file)) {
        for (const hit of matchRules(added, rules)) {
          findings.push({
            where: `commit ${short} ${file}:${newLine}`,
            rule: hit.rule ?? hit.label,
          });
        }
      }
      newLine += 1;
    } else if (line.startsWith(' ')) {
      newLine += 1;
    }
  }
}

function resolveBase(root, base) {
  if (gitOk(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])) return base;
  if (base === 'origin/main' && gitOk(root, ['rev-parse', '--verify', '--quiet', 'main^{commit}'])) {
    return 'main';
  }
  return null;
}

function scanHistory(root, base, rules, findings) {
  const resolved = resolveBase(root, base);
  if (!resolved) return { commits: 0, skipped: true };
  const commits = git(root, ['rev-list', '--reverse', `${resolved}..HEAD`])
    .split('\n')
    .filter(Boolean);
  for (const sha of commits) {
    const message = git(root, ['show', '-s', '--format=%B', sha]);
    const msgLines = message.split('\n');
    msgLines.forEach((line, i) => {
      for (const hit of matchRules(line, rules)) {
        findings.push({
          where: `commit ${sha.slice(0, 12)} message:${i + 1}`,
          rule: hit.rule ?? hit.label,
        });
      }
    });
    const parents = git(root, ['rev-list', '--parents', '-n', '1', sha]).trim().split(' ').slice(1);
    const diff = parents.length === 0
      ? git(root, ['show', '--format=', '--no-color', '--no-ext-diff', '--unified=0', '--patch', sha])
      : git(root, ['diff', '--no-color', '--no-ext-diff', '--unified=0', parents[0], sha]);
    scanDiff(sha, diff, rules, findings);
  }
  return { commits: commits.length, base: resolved, skipped: false };
}

function main() {
  const argv = process.argv.slice(2);
  const root = argValue(argv, '--root') ?? process.cwd();
  const base = argValue(argv, '--base') ?? 'origin/main';
  const stagedOnly = argv.includes('--staged');
  const rules = buildRules();
  const findings = [];

  let filesScanned = 0;
  let history = { commits: 0, skipped: false };
  if (stagedOnly) {
    filesScanned = scanWorkingTree(root, rules, findings, true);
  } else {
    filesScanned = scanWorkingTree(root, rules, findings);
    history = scanHistory(root, base, rules, findings);
  }

  if (findings.length > 0) {
    console.error(
      `privacy check failed: ${findings.length} finding(s)` +
        (stagedOnly ? ' (staged files)' : ` (working tree + ${history.skipped ? 'history skipped' : `${history.base}..HEAD`})`),
    );
    const seen = new Set();
    for (const finding of findings) {
      const key = `${finding.where}|${finding.rule}`;
      if (seen.has(key)) continue;
      seen.add(key);
      console.error(`  - ${finding.where}: ${finding.rule}`);
      if (seen.size >= 80) {
        console.error('  ... (more findings omitted)');
        break;
      }
    }
    process.exit(1);
  }
  if (stagedOnly) {
    console.log(`privacy check passed (${filesScanned} staged file(s))`);
  } else if (history.skipped) {
    console.log(`privacy check passed (${filesScanned} working-tree file(s), history scan skipped: no origin/main or main ref)`);
  } else {
    console.log(`privacy check passed (${filesScanned} working-tree file(s), ${history.commits} unpushed commit(s))`);
  }
}

try {
  main();
} catch (error) {
  console.error(`privacy check error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
