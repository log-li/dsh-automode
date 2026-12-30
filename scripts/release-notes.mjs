/**
 * Extract one version's release notes from the bilingual CHANGELOG and gate
 * them against internal process wording.
 *
 * The CHANGELOG is a single file with an English half on top and a Chinese half
 * below (`---` separator). Release notes must carry BOTH halves — a hand-rolled
 * "slice from this version to the next" extraction silently picks up only the
 * English one, which is exactly how the v0.15.3 release page ended up EN-only
 * (2026-09-16). This module is the single implementation: the release workflow
 * calls it, and so should any manual refresh.
 *
 * Notes are user-facing: E2E / test counts / CI / credentials / dist-tag
 * process talk belongs in the spec or commit, never in a GitHub Release. If
 * extraction sees such wording it exits non-zero and names the matched rules.
 *
 *   node scripts/release-notes.mjs                 # version from package.json
 *   node scripts/release-notes.mjs v0.19.0         # explicit
 *   node scripts/release-notes.mjs --check v0.19.0 # validate only
 *   node scripts/release-notes.mjs --file <path> [--check] [version]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ZH_MARKER = '\n# 更新日志';

/**
 * Internal process wording that must never reach user-facing release notes
 * (case-insensitive where noted). Labels are printed instead of the matched
 * text so logs stay clean.
 */
const FORBIDDEN_NOTES_PATTERNS = [
  { label: 'E2E', re: /\bE2E\b/i },
  { label: 'verified with', re: /verified\s+with/i },
  { label: 'tests passed', re: /tests?\s+passed/i },
  { label: 'all N tests', re: /all\s+\d+\s+(?:unit\s+)?tests/i },
  { label: 'typecheck', re: /typecheck/i },
  { label: 'npm latest', re: /npm\s+latest/i },
  { label: 'dist-tag', re: /dist-tag/i },
  { label: 'published to npm', re: /published\s+to\s+npm/i },
  { label: '以 latest 标签发布', re: /以\s*`?latest`?\s*标签发布/i },
  { label: 'credential', re: /credential/i },
  { label: '凭据', re: /凭据/ },
  { label: '隔离实测', re: /隔离\s*实测/ },
  { label: '全绿', re: /全绿/ },
  { label: 'CI 通过', re: /CI\s*(?:通过|passed|green)/i },
  { label: 'isolated home', re: /isolated\s+home/i },
  { label: '隔离 home', re: /隔离\s*home/i },
  { label: 'no credential is bundled', re: /no\s+credential\s+is\s+bundled/i },
  { label: '不随包附带', re: /不随包附带/ },
  { label: '### Notes', re: /^###\s+Notes\b/im },
  { label: '### 说明', re: /^###\s*说明/m },
];

/**
 * Return the labels of internal process-wording rules hit by `notes`.
 * Empty array means the notes are clean.
 * @param {string} notes
 * @returns {string[]}
 */
export function findForbiddenReleaseNotes(notes) {
  const text = String(notes ?? '');
  return [...new Set(
    FORBIDDEN_NOTES_PATTERNS.filter((rule) => rule.re.test(text)).map((rule) => rule.label),
  )];
}

/**
 * Throw when release notes contain internal process wording.
 * @param {string} notes
 */
export function assertReleaseNotesClean(notes) {
  const hits = findForbiddenReleaseNotes(notes);
  if (hits.length > 0) {
    throw new Error(`Release notes contain internal process wording: ${hits.join(', ')}`);
  }
}

/** Extract both language halves of `version`'s CHANGELOG section (empty when absent). */
function releaseNotesParts(changelog, version) {
  const ver = String(version).replace(/^v/, '');
  const idx = changelog.indexOf(ZH_MARKER);
  const en = idx === -1 ? changelog : changelog.slice(0, idx);
  const zh = idx === -1 ? '' : changelog.slice(idx);
  const escaped = ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`## \\[${escaped}\\][^\\n]*\\n[\\s\\S]*?(?=\\n## \\[|$)`);
  const grab = (block) => {
    const m = block.match(re);
    return m ? m[0].trim() : '';
  };
  return { en: grab(en), zh: grab(zh) };
}

/** Whether `changelog` actually contains a section for `version` (not the fallback pointer). */
export function hasReleaseNotes(changelog, version) {
  const { en, zh } = releaseNotesParts(changelog, version);
  return Boolean(en || zh);
}

/** @returns {string} notes for `version` (both halves), or a pointer if absent. */
export function extractReleaseNotes(changelog, version) {
  const ver = String(version).replace(/^v/, '');
  const { en, zh } = releaseNotesParts(changelog, version);
  const parts = [en, zh].filter(Boolean);
  return parts.length > 0 ? parts.join('\n\n---\n\n') : `Release v${ver} (see CHANGELOG.md)`;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  let version;
  let file = fileURLToPath(new URL('../CHANGELOG.md', import.meta.url));
  let checkOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      checkOnly = true;
    } else if (arg === '--file') {
      const next = argv[i + 1];
      if (next === undefined || next === '') {
        console.error('--file requires a path');
        process.exit(2);
      }
      file = next;
      i += 1;
    } else if (arg.startsWith('--')) {
      console.error(`unknown option: ${arg}`);
      process.exit(2);
    } else if (version === undefined) {
      version = arg;
    } else {
      console.error(`unexpected argument: ${arg}`);
      process.exit(2);
    }
  }
  if (version === undefined || version === '') {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    version = pkg.version;
  }
  const changelog = readFileSync(file, 'utf8');
  if (checkOnly && !hasReleaseNotes(changelog, version)) {
    console.error(`CHANGELOG.md has no release notes section for ${version}`);
    process.exit(1);
  }
  const notes = extractReleaseNotes(changelog, version);
  try {
    assertReleaseNotesClean(notes);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (checkOnly) {
    console.log(`release notes ok: ${version}`);
  } else {
    process.stdout.write(`${notes}\n`);
  }
}
