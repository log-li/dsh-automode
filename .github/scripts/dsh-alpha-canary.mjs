/**
 * dsh-alpha-canary helper — version detection, dual-mode peer check,
 * isolated install/verify, sanitized report, and tag-isolated tracking issue sync.
 * An incompatible run opens an issue; recovery comments and closes it, so a
 * later regression opens a fresh issue instead of reusing a closed one.
 *
 * All external strings (npm version, logs, release notes, gh JSON) travel via
 * argv/env/files and child_process array args — never concatenated into a shell.
 *
 * IMPORTANT: authentication uses the default GITHUB_TOKEN (github-actions[bot]).
 * Do NOT use a personal access token for this workflow: external bot
 * automations do not wake on issues/comments created by the repository
 * owner's own account.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TAG_RE = /^(alpha|next)$/;
const LABEL = 'dsh-canary';
const REQUIRED_VERIFY_STEPS = [
  'check:privacy', 'typecheck', 'build', 'test', 'test:flow',
  'test:pathtrust', 'test:defaults', 'release:notes', 'isolated-host-load',
];
const MAX_LOG = 3500;
const MAX_BODY = 55000;

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || !process.argv[i + 1]) return '';
  return process.argv[i + 1];
}
function boolArg(name) {
  return arg(name) === 'true';
}
function requireVersion(v) {
  if (typeof v !== 'string' || v !== v.trim() || !VERSION_RE.test(v)) {
    throw new Error(`invalid npm version: ${JSON.stringify(v)}`);
  }
  return v;
}
function jsonOut(file, data) {
  if (file) {
    mkdirSync(dirname(resolve(file)), { recursive: true });
    writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  }
}
function run(cmd, args, opts = {}) {
  // Never pass GitHub credentials to npm or diagnostic commands — only gh uses them.
  const env = { ...process.env };
  if (cmd !== 'gh') {
    for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) {
      delete env[key];
    }
  }
  Object.assign(env, opts.env || {});
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd || REPO,
    env,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: opts.timeout || 8 * 60 * 1000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    command: [cmd, ...args].join(' '),
    exitCode: r.status === null ? -1 : r.status,
    ok: r.status === 0,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    error: r.error ? String(r.error.message) : undefined,
  };
}
function gh(args, opts = {}) {
  const r = run('gh', args, {
    env: { GH_TOKEN: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '' },
    ...opts,
  });
  if (!r.ok && !opts.allowFail) {
    throw new Error(`gh ${args[0]} failed (${r.exitCode}): ${sanitize(r.stderr || r.stdout).slice(0, 500)}`);
  }
  return r;
}
/** Strip local identity, runner paths, and credentials before text enters an issue. */
function sanitize(text) {
  let s = String(text ?? '');
  const paths = [homedir(), process.env.RUNNER_TEMP, process.env.GITHUB_WORKSPACE, tmpdir()]
    .filter((p) => p && p.length > 3);
  for (const p of paths) s = s.split(p).join('<home>');
  const user = userInfo().username;
  if (user && user.length > 2) s = s.replaceAll(`/Users/${user}`, '<home>').replaceAll(`/home/${user}`, '<home>');
  const host = hostname();
  if (host && host.length > 3) s = s.replaceAll(host, '<host>');
  s = s.replace(/gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|npm_[A-Za-z0-9_]{16,}/g, '<redacted>');
  return s;
}
function clip(text, max = MAX_LOG) {
  const s = sanitize(text).trim();
  return s.length > max ? s.slice(0, max) + '\n…(truncated)' : s;
}
function npmViewJson(pkg, field) {
  const r = run('npm', ['view', pkg, field, '--json'], { timeout: 90 * 1000 });
  if (!r.ok) throw new Error(`npm view ${pkg} ${field} failed: ${clip(r.stderr)}`);
  return JSON.parse(r.stdout);
}
function loadSemver() {
  const req = createRequire(pathToFileURL(join(REPO, 'package.json')));
  return req('semver');
}

// ---- detect -----------------------------------------------------------------
function cmdDetect() {
  const tag = arg('tag') || 'alpha';
  if (!TAG_RE.test(tag)) throw new Error(`invalid target_tag: ${tag}`);
  const provided = (arg('version-input') || '').trim();
  let version;
  let source;
  if (provided) {
    version = requireVersion(provided);
    source = 'workflow_dispatch input';
  } else {
    const tags = npmViewJson('@deepseek-ai/dsh', 'dist-tags');
    version = requireVersion(tags[tag]);
    source = `dist-tags.${tag}`;
  }
  process.stdout.write(`version=${version}\ntag=${tag}\nsource=${source}\n`);
}

// ---- peer -------------------------------------------------------------------
function cmdPeer() {
  const version = requireVersion(arg('version'));
  const semver = loadSemver();
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  const peers = Object.entries(pkg.peerDependencies || {}).filter(([n]) => n.startsWith('@deepseek-ai/dsh-'));
  const hostDeps = npmViewJson(`@deepseek-ai/dsh@${version}`, 'dependencies') || {};
  const entries = peers.map(([name, range]) => ({
    name,
    range,
    default: semver.satisfies(version, range),
    includePrerelease: semver.satisfies(version, range, { includePrerelease: true }),
  }));
  const extras = Object.fromEntries(['@deepseek-ai/cordis', '@deepseek-ai/schemastery'].map((name) => {
    const range = pkg.peerDependencies[name];
    const wanted = hostDeps[name];
    let actual = wanted;
    if (wanted) {
      try {
        const matches = npmViewJson(`${name}@${wanted}`, 'version');
        actual = Array.isArray(matches) ? matches[matches.length - 1] : matches;
      } catch { /* keep the declared range */ }
    }
    return [name, {
      range,
      hostRange: wanted,
      actual,
      default: actual && VERSION_RE.test(actual) ? semver.satisfies(actual, range) : null,
      includePrerelease: actual && VERSION_RE.test(actual) ? semver.satisfies(actual, range, { includePrerelease: true }) : null,
    }];
  }));
  const result = {
    version,
    defaultOk: entries.every((e) => e.default),
    includePrereleaseOk: entries.every((e) => e.includePrerelease),
    entries,
    hostDependencyCompat: extras,
  };
  jsonOut(arg('out'), result);
  // Default semver is the compatibility gate; includePrerelease is diagnostic.
  process.exitCode = result.defaultOk ? 0 : 1;
  console.log(`peerDependencies check for @deepseek-ai/dsh-* @ ${version}`);
  console.log('| package | range | default satisfies | includePrerelease |');
  console.log('| --- | --- | --- | --- |');
  for (const e of entries) console.log(`| ${e.name} | ${e.range} | ${e.default} | ${e.includePrerelease} |`);
  console.log(`default mode (gate): ${result.defaultOk ? 'PASS' : 'FAIL'} · includePrerelease mode (diagnostic): ${result.includePrereleaseOk ? 'PASS' : 'FAIL'}`);
  console.log('Host core dependency ranges vs this repo peer ranges:');
  for (const [name, x] of Object.entries(extras)) {
    console.log(`  ${name}: host=${x.actual} range=${x.range} default=${x.default} includePrerelease=${x.includePrerelease}`);
  }
}

// ---- install ----------------------------------------------------------------
function copySandbox(dir) {
  mkdirSync(dir, { recursive: true });
  // Keep .git (scripts/privacy-check.mjs uses git ls-files) and all docs
  // (smoke tests read README/CHANGELOG). Omit node_modules and the baseline
  // lockfile so the pinned canary versions are not held back by old locks.
  cpSync(REPO, dir, {
    recursive: true,
    filter: (src) => !['node_modules', 'package-lock.json'].includes(basename(src)),
  });
}
function targetDevDeps(version) {
  const deps = npmViewJson(`@deepseek-ai/dsh@${version}`, 'dependencies') || {};
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  const dev = { ...(pkg.devDependencies || {}) };
  for (const name of Object.keys(pkg.peerDependencies || {})) {
    if (name.startsWith('@deepseek-ai/dsh-')) dev[name] = version;
  }
  dev['@deepseek-ai/dsh'] = version;
  for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/schemastery']) {
    if (deps[name]) dev[name] = deps[name];
  }
  // Derive cosmokit from the hosted cordis version rather than guessing by tag.
  if (dev['@deepseek-ai/cordis']) {
    try {
      const cordisDeps = npmViewJson(`@deepseek-ai/cordis@${dev['@deepseek-ai/cordis']}`, 'dependencies') || {};
      if (cordisDeps['@deepseek-ai/cosmokit']) dev['@deepseek-ai/cosmokit'] = cordisDeps['@deepseek-ai/cosmokit'];
    } catch { /* fall back to the baseline devDependency */ }
  }
  return dev;
}
function cmdInstall() {
  const version = requireVersion(arg('version'));
  const dir = resolve(arg('dir') || join(process.env.RUNNER_TEMP || tmpdir(), 'dsh-canary-sandbox'));
  copySandbox(dir);
  // Rewrite devDependencies in the SANDBOX copy only; root peerDependencies
  // stay untouched so a normal install still exposes the real peer conflict.
  const manifestPath = join(dir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.devDependencies = targetDevDeps(version);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const base = ['install', '--ignore-scripts', '--no-audit', '--no-fund'];
  const normal = run('npm', base, { cwd: dir, timeout: 10 * 60 * 1000 });
  let legacy = null;
  let usedMode = normal.ok ? 'normal' : '';
  if (!normal.ok) {
    legacy = run('npm', ['--legacy-peer-deps', ...base], { cwd: dir, timeout: 10 * 60 * 1000 });
    usedMode = legacy.ok ? 'legacy-peer-deps' : 'failed';
  }
  const semver = loadSemver();
  const baselinePkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  const checkNames = [...new Set([
    '@deepseek-ai/dsh',
    '@deepseek-ai/cosmokit',
    ...Object.keys(baselinePkg.peerDependencies || {}).filter((n) => n.startsWith('@deepseek-ai/')),
  ])];
  const installed = {};
  const peerSatisfaction = {};
  for (const name of checkNames) {
    const p = join(dir, 'node_modules', name, 'package.json');
    const actual = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')).version : null;
    installed[name] = actual;
    const repoRange = baselinePkg.peerDependencies?.[name];
    peerSatisfaction[name] = repoRange ? {
      range: repoRange,
      default: actual ? semver.satisfies(actual, repoRange) : false,
      includePrerelease: actual ? semver.satisfies(actual, repoRange, { includePrerelease: true }) : false,
    } : null;
  }
  const dshPeers = Object.keys(baselinePkg.peerDependencies || {}).filter((n) => n.startsWith('@deepseek-ai/dsh-'));
  const targetOk = installed['@deepseek-ai/dsh'] === version
    && dshPeers.every((n) => installed[n] === version)
    && ['@deepseek-ai/cordis', '@deepseek-ai/schemastery'].every((n) => {
      const expected = manifest.devDependencies[n];
      return expected && installed[n] && semver.satisfies(installed[n], expected, { includePrerelease: true });
    });
  const result = {
    version,
    dir: '<sandbox>',
    pinnedDevDependencies: manifest.devDependencies,
    installed,
    peerSatisfaction,
    targetOk,
    normal: { ok: normal.ok, exitCode: normal.exitCode, output: clip(normal.stderr || normal.stdout) },
    legacy: legacy ? { ok: legacy.ok, exitCode: legacy.exitCode, output: clip(legacy.stderr || legacy.stdout) } : null,
    usedMode: targetOk ? usedMode : 'failed',
  };
  jsonOut(arg('out'), result);
  process.exitCode = normal.ok && targetOk ? 0 : 1;
  console.log(`install ${version}: normal=${result.normal.ok} legacy=${legacy ? legacy.ok : 'n/a'} used=${result.usedMode} targetOk=${targetOk}`);
  console.log(`resolved core peers: cordis=${installed['@deepseek-ai/cordis']} schemastery=${installed['@deepseek-ai/schemastery']} cosmokit=${installed['@deepseek-ai/cosmokit']}`);
  if (!normal.ok) console.log(`normal install diagnostic:\n${result.normal.output}`);
  if (legacy && !legacy.ok) console.log(`legacy install diagnostic:\n${result.legacy.output}`);
}

// ---- verify -----------------------------------------------------------------
function isolatedHostProbe(dir) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-canary-home-'));
  const cordis = join(dir, 'node_modules/@deepseek-ai/cordis/lib/index.js');
  const plugin = join(dir, 'lib/index.js');
  if (!existsSync(cordis) || !existsSync(plugin)) return { ok: false, output: 'host/plugin entry missing' };
  const code = `
    const { pathToFileURL } = require('node:url');
    const { join } = require('node:path');
    (async () => {
      const { Context } = await import(pathToFileURL(process.argv[1]).href);
      const plugin = await import(pathToFileURL(process.argv[2]).href);
      const ctx = new Context();
      ctx.provide('sessionProjections', { stateOf() {} });
      ctx.provide('approval', { config: { policy: 'ask' } });
      ctx.provide('llm', {});
      ctx.provide('logger', () => ({ info() {}, warn() {}, error() {} }));
      const inst = await ctx.plugin(plugin, {
        deny: ['exfiltrat'], allow: ['git status'], readOnlyTools: ['read'],
        allowPaths: ['/tmp/'], allowInsideWorkingDirectory: true, failClosed: true,
        preExecuteGate: true, timeoutMs: 45000, classifyContextChars: 6000,
        maxArgsChars: 4000, breakerConsecutive: 3, breakerTotal: 20,
        classifier: { provider: '', model: '', maxTranscriptMessages: 40, maxTokens: 2048, temperature: 0, reasoningLevel: 'off' },
        rules: { deny: ['$defaults'], allow: ['$defaults'], environment: ['$defaults'] },
      });
      const hooks = Object.keys(ctx.events?._hooks ?? {});
      console.log('registered hooks: ' + hooks.join(', '));
      await inst?.dispose?.();
    })().catch((e) => { console.error(e); process.exit(1); });
  `;
  const r = run(process.execPath, ['-e', code, cordis, plugin], {
    cwd: dir,
    env: { HOME: home, USERPROFILE: home },
    timeout: 60 * 1000,
  });
  return {
    ok: r.ok,
    exitCode: r.exitCode,
    output: clip((r.stdout || '') + (r.stderr || '')),
  };
}
function cmdVerify() {
  const dir = resolve(arg('dir'));
  const commands = [
    ['check:privacy', 'npm', ['run', 'check:privacy']],
    ['typecheck', 'npm', ['run', 'typecheck']],
    ['build', 'npm', ['run', 'build']],
    ['test', 'npm', ['run', 'test']],
    ['test:flow', 'npm', ['run', 'test:flow']],
    ['test:pathtrust', 'npm', ['run', 'test:pathtrust']],
    ['test:defaults', 'npm', ['run', 'test:defaults']],
    ['release:notes', 'npm', ['run', 'release:notes']],
  ];
  const steps = commands.map(([name, cmd, args]) => {
    const r = run(cmd, args, { cwd: dir, timeout: 5 * 60 * 1000 });
    return {
      name,
      command: [cmd, ...args].join(' '),
      ok: r.ok,
      exitCode: r.exitCode,
      output: clip((r.stdout || '') + (r.stderr || '')),
    };
  });
  const host = isolatedHostProbe(dir);
  steps.push({ name: 'isolated-host-load', command: 'cordis minimal host probe', ...host });
  const result = { steps, allOk: steps.every((s) => s.ok) };
  jsonOut(arg('out'), result);
  for (const s of steps) console.log(`${s.ok ? 'PASS' : 'FAIL'} ${s.name} (exit ${s.exitCode})`);
  process.exitCode = result.allOk ? 0 : 1;
}

// ---- report / issue sync ----------------------------------------------------
const MARKER_RE = /<!-- dsh-canary-state: (\{[^}]*\}) -->/;
function marker(status, tag, version) {
  return `<!-- dsh-canary-state: ${JSON.stringify({ tag, version, status })} -->`;
}
function buildMarkdown({ version, tag, peer, install, verify, runUrl, status, diagnosticsError }) {
  const lines = [
    marker(status, tag, version),
    `# DSH canary: ${tag} ${version} — ${status === 'compatible' ? 'compatible' : 'incompatible'}`,
    '',
    `- Target: \`@deepseek-ai/dsh@${version}\` (dist-tag \`${tag}\`)`,
    `- Release: https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${version}`,
    `- Actions run: ${sanitize(runUrl)}`,
    `- Status: **${status}**`,
    ...(diagnosticsError ? ['', `> Diagnostics incomplete (fail-closed): ${diagnosticsError}`] : []),
    '',
    '## Dual-mode peerDependencies check',
    '',
    'Compatibility gate: default `semver.satisfies(ver, range)` (no `includePrerelease`). `includePrerelease: true` is reported for comparison only:',
    '',
    '| package | range | default | includePrerelease |',
    '| --- | --- | --- | --- |',
  ];
  for (const e of peer.entries) {
    lines.push(`| ${e.name} | \`${e.range}\` | ${e.default} | ${e.includePrerelease} |`);
  }
  lines.push('', `Default: **${peer.defaultOk ? 'PASS' : 'FAIL'}** · includePrerelease: **${peer.includePrereleaseOk ? 'PASS' : 'FAIL'}**`, '');
  for (const [name, x] of Object.entries(peer.hostDependencyCompat || {})) {
    lines.push(`- Host \`${name}@${x.actual}\` vs repo peer \`${x.range}\`: default=${x.default}, includePrerelease=${x.includePrerelease}`);
  }
  lines.push('', '## Isolated install', '',
    `- normal: ${install.normal.ok ? 'PASS' : 'FAIL'} (exit ${install.normal.exitCode})`,
    `- legacy-peer-deps: ${install.legacy ? (install.legacy.ok ? 'PASS' : 'FAIL') : 'not needed'}`,
    `- used mode: \`${install.usedMode}\` · target versions installed: ${install.targetOk}`, '');
  const ps = install.peerSatisfaction || {};
  for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/schemastery']) {
    if (!ps[name]) continue;
    lines.push(`- Resolved \`${name}@${install.installed?.[name] ?? 'missing'}\` vs repo peer \`${ps[name].range}\`: default=${ps[name].default}, includePrerelease=${ps[name].includePrerelease}`);
  }
  if (!install.normal.ok) lines.push('```text', install.normal.output, '```', '');
  lines.push('', '## Verification steps', '', '| step | result | exit |', '| --- | --- | --- |');
  for (const s of verify.steps) lines.push(`| ${s.name} | ${s.ok ? 'PASS' : 'FAIL'} | ${s.exitCode} |`);
  lines.push('');
  for (const s of verify.steps.filter((x) => !x.ok)) {
    lines.push(`<details><summary>${s.name} output</summary>`, '', '```text', s.output || '(no output)', '```', '', '</details>', '');
  }
  let body = lines.join('\n');
  if (body.length > MAX_BODY) body = body.slice(0, MAX_BODY - 40) + '\n…(truncated)\n';
  return body;
}
function parseMarker(body) {
  const m = String(body || '').match(MARKER_RE);
  if (!m) return null;
  try {
    const x = JSON.parse(m[1]);
    return typeof x.version === 'string' && typeof x.tag === 'string' && typeof x.status === 'string' ? x : null;
  } catch {
    return null;
  }
}
function repoSlug() {
  const slug = process.env.GITHUB_REPOSITORY || '';
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) return slug;
  const r = gh(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { allowFail: true });
  const fromGh = r.ok ? r.stdout.trim() : '';
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fromGh)) return fromGh;
  throw new Error('cannot determine repository slug for tracking issue lookup');
}
/** `gh label create --force` is idempotent; `gh label` has no `view` command. */
function ensureLabel() {
  const r = gh(['label', 'create', LABEL, '--color', 'd93f0b',
    '--description', 'DSH alpha/next canary compatibility tracking', '--force'], { allowFail: true });
  if (!r.ok) console.warn(`label ${LABEL} setup failed: ${clip(r.stderr || r.stdout)}`);
}
/** `gh api --paginate --slurp` returns an array of pages; pull requests are not issues here. */
function listTrackingIssues() {
  const endpoint = `repos/${repoSlug()}/issues?state=all&labels=${encodeURIComponent(LABEL)}&per_page=100`;
  const r = gh(['api', '--paginate', '--slurp', endpoint], { allowFail: true });
  if (!r.ok) throw new Error(`tracking issue lookup failed: ${clip(r.stderr || r.stdout)}`);
  let pages;
  try {
    pages = JSON.parse(r.stdout || '[]');
  } catch {
    throw new Error('tracking issue lookup returned invalid JSON');
  }
  const flat = Array.isArray(pages) ? (Array.isArray(pages[0]) ? pages.flat() : pages) : [];
  return flat.filter((i) => i && typeof i.number === 'number' && !i.pull_request);
}
function isOpen(i) {
  return String(i?.state || '').toLowerCase() === 'open';
}
function syncIssue(body, status, tag, version, dryRun) {
  if (dryRun) {
    console.log('dry_run=true — skipping label/issue writes');
    return { action: 'dry-run' };
  }
  ensureLabel();
  const all = listTrackingIssues();
  const sameTag = all.filter((i) => parseMarker(i.body)?.tag === tag);
  // Only an OPEN tracking issue may be edited/commented. Recovered issues are
  // closed and never reused: a later regression (same or new version) opens a
  // fresh issue instead.
  const existing = sameTag
    .filter(isOpen)
    .sort((a, b) => b.number - a.number)[0];
  if (!existing) {
    if (status !== 'incompatible') return { action: 'none', reason: 'compatible and no open tracking issue' };
    const file = writeTempBody(body);
    gh(['issue', 'create', '--title', `DSH canary: ${tag} ${version} incompatible`, '--label', LABEL, '--body-file', file]);
    return { action: 'created' };
  }
  const prev = parseMarker(existing.body);
  // A compatible OPEN issue means a previous close failed after the recovery
  // comment: retry closing without posting the comment a second time.
  if (prev && prev.version === version && prev.status === status && status === 'incompatible') {
    return { action: 'skip', reason: 'already reported for this version and status' };
  }
  const file = writeTempBody(body);
  const title = status === 'incompatible'
    ? `DSH canary: ${tag} ${version} incompatible`
    : `DSH canary: ${tag} ${version} compatible (was incompatible)`;
  gh(['issue', 'edit', String(existing.number), '--title', title, '--body-file', file]);
  if (status === 'compatible') {
    if (prev?.status !== 'compatible') {
      const commentFile = writeTempBody(
        `Canary recovered and is compatible for \`${tag} ${version}\`. Closing this tracking issue; a future regression will open a new one.`,
      );
      gh(['issue', 'comment', String(existing.number), '--body-file', commentFile]);
    }
    gh(['issue', 'close', String(existing.number)]);
    return { action: 'closed', number: existing.number };
  }
  return { action: 'updated', number: existing.number };
}
function writeTempBody(text) {
  const file = join(process.env.RUNNER_TEMP || tmpdir(), `dsh-canary-body-${process.pid}.md`);
  writeFileSync(file, text);
  return file;
}
function readJsonSafe(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
function cmdReport() {
  const version = requireVersion(arg('version'));
  const tag = arg('tag') || 'alpha';
  if (!TAG_RE.test(tag)) throw new Error(`invalid target_tag: ${tag}`);
  const peerRaw = readJsonSafe(arg('peer'));
  const installRaw = readJsonSafe(arg('install'));
  const peer = peerRaw || { entries: [], defaultOk: false, includePrereleaseOk: false, hostDependencyCompat: {} };
  const install = installRaw || {
    normal: { ok: false, exitCode: -1, output: 'install step did not produce a report' },
    legacy: null, targetOk: false, usedMode: 'unknown',
  };
  const verifyRaw = readJsonSafe(arg('verify'));
  const stepNames = verifyRaw && Array.isArray(verifyRaw.steps) ? verifyRaw.steps.map((s) => s?.name) : [];
  const missingSteps = REQUIRED_VERIFY_STEPS.filter((name) => !stepNames.includes(name));
  const verifyOk = Boolean(verifyRaw && Array.isArray(verifyRaw.steps) && missingSteps.length === 0);
  const verify = verifyOk ? verifyRaw : { steps: verifyRaw?.steps || [] };
  const diagnosticsError = [
    !peerRaw || !peer.entries.length ? 'peerDependencies report missing or empty' : '',
    !installRaw ? 'install report missing' : '',
    !verifyOk ? `verify report missing or incomplete (fail-closed; missing: ${missingSteps.join(', ') || 'none'})` : '',
  ].filter(Boolean).join('; ') || undefined;
  const coreSteps = verify.steps.filter((s) => !['check:privacy', 'release:notes'].includes(s.name));
  const hostStep = verify.steps.find((s) => s.name === 'isolated-host-load');
  const status = (peer.defaultOk
    && install.normal.ok
    && install.targetOk
    && verifyOk
    && Boolean(hostStep?.ok)
    && coreSteps.every((s) => s.ok))
    ? 'compatible' : 'incompatible';
  const body = buildMarkdown({
    version, tag, peer, install, verify,
    runUrl: arg('run-url') || '(not available)',
    status,
    diagnosticsError,
  });
  const out = arg('out');
  if (out) writeFileSync(out, body);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, body + '\n');
  const dryRun = boolArg('dry-run');
  let sync;
  try {
    sync = syncIssue(body, status, tag, version, dryRun);
  } catch (e) {
    sync = { action: 'error', message: sanitize(String(e.message || e)).slice(0, 300) };
    if (!dryRun) process.exitCode = 1;
  }
  console.log(`status=${status} issue=${JSON.stringify(sync)}`);
}

const cmd = process.argv[2];
const commands = {
  detect: cmdDetect,
  peer: cmdPeer,
  install: cmdInstall,
  verify: cmdVerify,
  report: cmdReport,
};
if (!commands[cmd]) throw new Error(`unknown command: ${cmd}`);
commands[cmd]();
