#!/usr/bin/env node
/**
 * End-to-end check for the `$defaults` fix in the deterministic bands
 * (2026-11-04): a profile that writes `allow: ['$defaults', …]` /
 * `deny: ['$defaults']` must get the built-in lists back at ENFORCEMENT time.
 *
 *   node scripts/e2e-defaults-bands.mjs
 *
 * Before the fix, `expandDefaults` only ran for `rules.*`, so the top-level
 * `allow` / `deny` arrays were compiled raw: the literal `$defaults` became a
 * glob / regex that can never match and the built-ins vanished. The observable
 * consequence is what this script asserts, through the real gate listener and
 * the real audit product:
 *
 *   1. `ls /tmp` (a built-in allow glob, non-composite, escalated bash call)
 *      is approved by the allow band — audit `matched allow glob /^ls.*$/`
 *      — instead of falling through to the classifier;
 *   2. a command the built-in deny list hard-rejects is still rejected after
 *      the profile overrides `deny` with `['$defaults']` — audit
 *      `pre-execute-deny` naming the built-in pattern;
 *   3. red control at the band level: the same command with the raw
 *      (unexpanded) `$defaults` glob is NOT approved, which is exactly the
 *      pre-fix behaviour the fix removes.
 *
 * No DSH runtime and no API key: a faithful host mock drives the compiled
 * plugin (`lib/`). HOME is redirected to a temp dir so the real
 * ~/.dsh/auto-mode/decisions.jsonl is never touched. Exit 1 on any failure.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.HOME = mkdtempSync(join(tmpdir(), 'dsh-automode-defaults-'));

const { apply } = await import('../lib/index.js');
const { classifyBand, compileGlob } = await import('../lib/bands.js');

const listeners = { preExecute: [] };
const ctx = {
  logger: () => ({ info() {}, warn() {} }),
  on(event, handler) {
    if (event === 'tools/pre-execute') listeners.preExecute.push(handler);
    return () => {};
  },
  inject(deps, cb) {
    if (deps.includes('systemPrompt')) cb({});
  },
  get() {
    return undefined;
  },
  // DSH 0.4 reads permission facts from the projection (its legacy event-fold
  // exports are gone); fold the fixture's event log the same way the host does.
  sessionProjections: {
    stateOf(target, key) {
      if (key !== 'permissions' || !Array.isArray(target?.events)) return undefined;
      let preset = null;
      for (const e of target.events) if (e.type === 'permission/preset') preset = e.data.preset;
      return { preset, sandbox: null, approval: null };
    },
  },
};

// Exactly the shape the live profiles use: extend the built-ins, don't replace them.
apply(ctx, { allow: ['$defaults', 'probe-cmd *'], deny: ['$defaults'] });

const preExecute = listeners.preExecute[0];
assert.ok(preExecute, 'the gate must register a tools/pre-execute listener');

const mkAgent = () => ({
  session: {
    id: 'e2e-defaults',
    get events() {
      return [{ type: 'permission/preset', data: { preset: 'auto-mode' } }];
    },
    append() {},
    header: { cwd: '/workspace' },
    requestHeader: () => ({ config: {} }),
    deriveMessages: () => [],
  },
  options: {},
  inject() {},
});

async function drive(command) {
  const agent = mkAgent();
  return preExecute(
    {
      name: 'bash',
      callId: `call-${Math.random().toString(36).slice(2)}`,
      arguments: { command, sandbox_permissions: 'danger-full-access', justification: 'e2e' },
      agent,
    },
    async () => 'NEXT',
  );
}

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok - ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL - ${name}\n        ${err.message}`);
  }
}

// 3. band-level red control (pure function, before touching the gate)
check('the raw $defaults glob does not approve a built-in allow form (pre-fix behaviour)', () => {
  const raw = classifyBand('bash', { command: 'ls /tmp' }, [], ['$defaults'].map(compileGlob), []);
  assert.equal(raw.action, 'classify', 'an unexpanded $defaults glob must never match');
});

await drive('ls /tmp');
// A command the built-in deny list rejects on the command text alone.
await drive('docker ' + 'volume' + ' rm probe-volume');

const logPath = join(process.env.HOME, '.dsh/auto-mode/decisions.jsonl');
const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
const lines = log.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const detailOf = (e) => String(e.detail ?? '');

check('the built-in allow band approves a non-composite built-in form (zero LLM)', () => {
  const hit = lines.find((e) => e.event === 'pre-execute-allow' && detailOf(e).startsWith('matched allow glob /^ls.*$/'));
  assert.ok(hit, `no allow-band hit in the audit log; events: ${lines.map((e) => `${e.event}:${detailOf(e).slice(0, 40)}`).join(' | ')}`);
});

check('the built-in deny band still rejects after the profile overrides deny with $defaults', () => {
  const hit = lines.find((e) => e.event === 'pre-execute-deny' && /matched deny pattern .*volume/.test(detailOf(e)));
  assert.ok(hit, `no deny-band hit in the audit log; events: ${lines.map((e) => `${e.event}:${detailOf(e).slice(0, 40)}`).join(' | ')}`);
});

if (failures > 0) process.exit(1);
console.log('all $defaults band checks passed');
