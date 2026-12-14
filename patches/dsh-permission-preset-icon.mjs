#!/usr/bin/env node
/**
 * Optional DSH patch — let the permission picker read a preset's `icon`.
 *
 * ## Why this is needed
 *
 * Stock DSH hardcodes the permission-picker glyphs in the client bundle, so a
 * host-configured preset like `auto-mode` renders the generic shield (or no
 * glyph at all) and its `icon` field is silently ignored. This patch makes
 * `icon` a real field on both halves of the permission-preset packages:
 *
 *   - Host (`dsh-permission-presets`): the preset config schema accepts an
 *     `icon` string, and `optionOf()` passes it through to the catalog.
 *   - Client (`dsh-client-ui-permission-presets`): an option that declares an
 *     `icon` renders that SVG path inside the design set's shield outline; the
 *     built-in trio keep their hardcoded glyph map as the fallback.
 *
 * Both halves still need this patch on the `0.3.x` line as of `0.3.0-rc.1` (the
 * release this script was last verified against): that release ships the host
 * schema without `icon`, `optionOf()` without the passthrough, and a client
 * bundle with the hardcoded `permissionGlyphs` map (now keyed by surface:
 * `menu` and `trigger`). A future DSH that ships the host side itself is
 * detected and reported as `natively supported` (see below) instead of being
 * silently credited to this script.
 *
 * No wire change is needed: `permissionPresets.catalog` crosses the typert
 * boundary with a result codec that declares neither `encode` nor `decode`, so
 * the extra field rides through untouched on both sides.
 *
 * ## Read this before running it
 *
 * - **It edits files inside `node_modules`.** That is invasive by nature, and it
 *   is why this script is shipped separately instead of running on install.
 * - **Every `npm update @deepseek-ai/dsh` / plugin reinstall wipes it.** Re-run
 *   this script afterwards. A mismatch is reported loudly rather than skipped
 *   silently.
 * - **It is cosmetic.** `auto-mode` behaves identically whether the bolt
 *   renders. If you do not care about the glyph, do not run this at all.
 * - **A host file that already looks patched is not necessarily ours.** The
 *   host edit's output text (`...spec.icon !== void 0 ? { icon: spec.icon } : {}`)
 *   is ordinary DSH code, so a DSH release that grows native support produces
 *   exactly the bytes this script writes. Credit is therefore settled by the
 *   backup sidecar this script writes *before* it edits a file (compared as
 *   UTF-8 text — every artifact here is UTF-8, so this is byte equality in
 *   practice): a host file that
 *   carries the passthrough **and** has a `.pre-dsh-automode-icon.bak` whose text
 *   this script's edits turn back into the current bytes was patched here
 *   (`already patched`); one that carries the passthrough **without** such proof
 *   is stock DSH (`natively supported`, nothing written, file byte-identical).
 *   Both are exit 0. The client half has no such ambiguity — its marker is this
 *   script's own text — so it is only ever `patched` / `already patched`.
 * - **Delete this script once both halves are native.** The host half is the half
 *   that can become native first; the client half is the remaining reason to keep
 *   running this. A file that matches neither the native shape nor the anchors is
 *   left byte-identical and reported with the anchor that missed — that is the
 *   moment to check whether DSH grew client-side `icon` support, and to delete
 *   this script if it did.
 * - **Anchors are matched against the 0.1.7-rc.2 line and later, across three
 *   bundle shapes.** Through `0.2.1-rc.2` the client bundle is readable source;
 *   from `0.2.2-rc.5` it is minified; from `0.3.0-rc.1` `permissionGlyph` takes
 *   a second `surface` argument (`menu` / `trigger`). All shapes are declared as
 *   edit sets and the first one whose anchors all match wins (the report names
 *   the shape used). Earlier 0.1.x lines are skipped with a note (their picker
 *   lives in a different package, so the anchors can never match) and exit 0. A
 *   shape not declared here is still reported, never guessed.
 *
 * ## Usage
 *
 *   node patches/dsh-permission-preset-icon.mjs                  # patch what it finds
 *   node patches/dsh-permission-preset-icon.mjs --dry-run        # report only
 *   node patches/dsh-permission-preset-icon.mjs --profile web    # one profile only
 *
 * Exit status: `0` = nothing went wrong (patched, would patch, already patched,
 * natively supported, or nothing of this generation installed), `1` = something
 * needs a human (at least one anchor missed — that file was left untouched — or
 * no target file was found at all, e.g. a `--profile` name that does not exist),
 * `2` = bad usage. Each rewritten file keeps a pristine copy at
 * `<file>.pre-dsh-automode-icon.bak` — which is also the evidence that separates
 * `already patched` from `natively supported`.
 *
 * Then restart `dsh web` (the host half is read at boot; the client half is
 * re-read on a page reload).
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

const HOME = homedir()
const argv = process.argv.slice(2)
const DRY = argv.includes('--dry-run')

const usageError = (message) => {
  console.error(`dsh-permission-preset-icon: ${message}`)
  console.error('usage: dsh-permission-preset-icon.mjs [--dry-run] [--profile <name>]')
  process.exit(2)
}

const profileFlag = argv.find((arg) => arg === '--profile' || arg.startsWith('--profile='))
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--dry-run') continue
  if (arg === '--profile') {
    i++ // its value is consumed here; validate it below
    continue
  }
  if (arg.startsWith('--profile=')) continue
  usageError(`unknown argument ${JSON.stringify(arg)}`)
}
if (profileFlag !== undefined && profileFlag.startsWith('--profile=') && profileFlag.length === '--profile='.length) {
  usageError('--profile needs a profile name')
}
const only =
  profileFlag === undefined
    ? undefined
    : profileFlag === '--profile'
      ? argv[argv.indexOf(profileFlag) + 1]
      : profileFlag.slice('--profile='.length)
if (profileFlag !== undefined && (only === undefined || only === '' || only.startsWith('--'))) {
  usageError('--profile needs a profile name (e.g. --profile web)')
}

const HOST_PKG = 'dsh-permission-presets'
const CLIENT_PKG = 'dsh-client-ui-permission-presets'
const BACKUP_SUFFIX = '.pre-dsh-automode-icon.bak'

/**
 * Every `node_modules` directory that could hold the two `@deepseek-ai` packages.
 *
 * Deliberately **discovered, not hardcoded**: profiles have user-chosen names
 * (`web`, `tui`, …) and the global install root varies by package manager, so a
 * fixed path would only ever work on the author's machine.
 */
function nodeModulesRoots() {
  const roots = new Set()

  // 1) Every DSH profile.
  const profilesDir = join(HOME, '.dsh', 'profiles')
  if (existsSync(profilesDir)) {
    for (const name of readdirSync(profilesDir)) {
      if (only !== undefined && name !== only) continue
      const nm = join(profilesDir, name, 'node_modules')
      if (existsSync(join(nm, '@deepseek-ai'))) roots.add(nm)
    }
  }

  // 2) The global install: `npm root -g`, plus the nested tree a globally
  //    installed `@deepseek-ai/dsh` keeps for its own dependencies.
  const globalRoots = []
  try {
    globalRoots.push(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim())
  } catch {
    /* npm not on PATH — fall through to the conventional locations below */
  }
  globalRoots.push(join(HOME, '.npm-global', 'lib', 'node_modules'))
  globalRoots.push('/usr/local/lib/node_modules')
  globalRoots.push('/usr/lib/node_modules')

  for (const g of globalRoots) {
    if (g === '' || !existsSync(join(g, '@deepseek-ai'))) continue
    roots.add(g)
    const nested = join(g, '@deepseek-ai', 'dsh', 'node_modules')
    if (existsSync(join(nested, '@deepseek-ai'))) roots.add(nested)
  }

  return [...roots]
}

/**
 * Every existing copy of `<pkg>/<rel>` across all discovered roots, as
 * `{ file, via }`.
 *
 * Deduplicated **by realpath, and the realpath is what gets patched**: a profile
 * may reach the artifact through a symlinked entry (this machine does:
 * `profiles/peakrate-test/node_modules/@deepseek-ai → profiles/web/node_modules/@deepseek-ai`),
 * and patching — or backing up — one file twice would be wrong. `via` records the
 * discovered path when it resolves somewhere else, so the report says *which*
 * profile the file belongs to instead of implying a profile that does not own it.
 */
function findTargets(pkg, rel) {
  const out = new Map()
  for (const root of nodeModulesRoots()) {
    const file = join(root, '@deepseek-ai', pkg, rel)
    if (!existsSync(file)) continue
    // Resolve the ROOT first: that absorbs platform aliases (`/tmp` →
    // `/private/tmp`) without inventing a symlink note, and still exposes a
    // profile whose tree is genuinely reached through a link.
    const resolved = (() => {
      try {
        return join(realpathSync(root), '@deepseek-ai', pkg, rel)
      } catch {
        return file
      }
    })()
    let real = file
    try {
      real = realpathSync(file)
    } catch {
      /* keep the literal path when the realpath cannot be resolved */
    }
    const seen = out.get(real)
    if (seen === undefined) out.set(real, { file: real, via: resolved === real ? undefined : resolved })
    else if (seen.via === undefined && resolved !== real) seen.via = resolved
  }
  return [...out.values()]
}

/** `~`-shorten a path that may be reached through `/tmp → /private/tmp`. */
function pretty(file) {
  const home = (() => {
    try {
      return realpathSync(HOME)
    } catch {
      return HOME
    }
  })()
  const short = (base) => (file === base ? '~' : file.startsWith(`${base}/`) ? `~${file.slice(base.length)}` : undefined)
  return short(home) ?? short(HOME) ?? file
}

/** Read the installed package version of a `lib/<file>` target. */
function versionOf(file) {
  try {
    const manifest = join(dirname(dirname(file)), 'package.json')
    return JSON.parse(readFileSync(manifest, 'utf8')).version
  } catch {
    return '?'
  }
}

/**
 * Compare an installed version with the 0.1.7 line these anchors were written
 * against.
 *
 * `-1` = an older generation (its picker lives in a different package and its
 * schema has different indentation, so the anchors can never match — skipping it
 * quietly keeps `apply-dsh-patches.sh` output honest); `0` or `1` = the targeted
 * line or anything newer (0.2.x included), where the anchors, the `native`
 * detection or a loud miss decide what happens.
 */
function lineOf(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (m === null) return 1
  const asNumber = (major, minor, patch) => Number(major) * 1e6 + Number(minor) * 1e3 + Number(patch)
  return Math.sign(asNumber(m[1], m[2], m[3]) - asNumber(0, 1, 7))
}

/** Count non-overlapping occurrences of `needle`. */
function countOf(haystack, needle) {
  let n = 0
  let i = haystack.indexOf(needle)
  while (i !== -1) {
    n++
    i = haystack.indexOf(needle, i + needle.length)
  }
  return n
}

/**
 * Re-apply `edits` to `source` and say whether that reproduces `target` exactly.
 *
 * Used only to attribute an existing marker: the `.bak` sidecar holds this
 * script's pre-image, so `applyEdits(backup) === file` proves this script wrote
 * the current bytes. A leftover sidecar from some older patched generation
 * cannot reproduce the file, and is therefore not accepted as proof.
 */
function applyEdits(source, edits) {
  let out = source
  for (const edit of edits) {
    if (countOf(out, edit.find) !== edit.expect) return undefined
    out = out.split(edit.find).join(edit.replace)
  }
  return out
}

/** Every anchor of one edit set that does not match `source`, as report lines. */
function missingAnchors(source, edits) {
  const missing = []
  for (const edit of edits) {
    const seen = countOf(source, edit.find)
    if (seen !== edit.expect) missing.push(`${edit.name} — anchor ×${seen}, expected ×${edit.expect}`)
  }
  return missing
}

/**
 * Apply one file's edits, all or nothing.
 *
 * Every anchor is checked against the *current* text first; a single miss means
 * the file is reported and left byte-identical, so a partially patched bundle
 * can never be left behind.
 *
 * A file may ship **more than one anchor shape** across DSH lines (the client
 * bundle was readable source through `0.2.1-rc.2` and minified from
 * `0.2.2-rc.5`). Each edit set is tried in order and the first one whose anchors
 * all match wins, so one script keeps covering both lines instead of guessing a
 * new shape it has not seen.
 *
 * A marker already present is attributed with `backupProvesIt`, not assumed: see
 * the "host file that already looks patched" note in the header.
 *
 * @param file - absolute path to the built artifact.
 * @param editSets - ordered `{ label, edits }` shapes to try.
 * @param marker - text that identifies this patch's output.
 * @param legacy - text that identifies an older/foreign injection to refuse.
 * @param backupProvesIt - `true` when the marker text could also be stock DSH's
 *   own code (the host half); the `.bak` sidecar is then the only acceptable
 *   proof that this script wrote the file.
 * @returns `{ outcome, detail }` with outcome one of `patched` / `would-patch` /
 * `already` / `native` / `anchor-missing` / `legacy`.
 */
function patchFile(file, editSets, marker, legacy, backupProvesIt) {
  let source = readFileSync(file, 'utf8')

  if (source.includes(marker)) {
    if (backupProvesIt !== true) return { outcome: 'already' }
    const backup = `${file}${BACKUP_SUFFIX}`
    if (!existsSync(backup)) return { outcome: 'native' }
    let previous
    try {
      previous = readFileSync(backup, 'utf8')
    } catch {
      return { outcome: 'native' }
    }
    // Any declared shape may be the one this file was patched with, so the
    // "did we write this?" replay tries them all: hardcoding the first shape
    // would report our own patch as `natively supported` the moment the host
    // half grows a second shape.
    return editSets.some((set) => applyEdits(previous, set.edits) === source)
      ? { outcome: 'already' }
      : { outcome: 'native' }
  }
  if (legacy !== undefined) {
    const hit = legacy.patterns.find((pattern) => source.includes(pattern))
    if (hit !== undefined) return { outcome: 'legacy', detail: legacy.detail }
  }

  const attempts = editSets.map((set) => ({ set, missing: missingAnchors(source, set.edits) }))
  // Report the shape that came closest: on a bundle none of the shapes knows,
  // its misses are the ones worth reading. Ties keep declaration order.
  const closest = attempts.reduce((best, attempt) =>
    attempt.missing.length < best.missing.length ? attempt : best,
  )
  const matched = closest.missing.length === 0 ? closest.set : undefined
  const patched = matched === undefined ? undefined : applyEdits(source, matched.edits)
  if (patched === undefined) {
    const detail = matched === undefined
      ? [...closest.missing, `no anchor shape matched (tried: ${editSets.map((set) => set.label).join(', ')})`]
      : ['the anchors each matched, but applying them in order did not reproduce a result — one edit is affecting another']
    return { outcome: 'anchor-missing', detail }
  }

  if (!DRY) {
    writeFileSync(`${file}${BACKUP_SUFFIX}`, readFileSync(file))
    writeFileSync(file, patched)
  }
  return {
    outcome: DRY ? 'would-patch' : 'patched',
    detail: editSets.length > 1 ? [`anchor shape: ${matched.label}`] : undefined,
  }
}

// ---------------------------------------------------------------------------
// Host half — the preset schema accepts `icon`, `optionOf()` forwards it.
// ---------------------------------------------------------------------------

// NOTE: this marker is ordinary DSH code, so a host release that supports
// preset `icon` itself carries the very same text. That is why a host file is
// only called `already patched` when the `.bak` sidecar reproduces it — see
// `patchFile`'s `backupProvesIt`.
const HOST_MARKER = '...spec.icon !== void 0 ? { icon: spec.icon } : {}'
const HOST_EDITS = [
  {
    name: 'preset config schema (icon: z.string())',
    // NOTE: the config schema is schemastery, whose `Schema` has NO
    // `.optional()` (only `.required()`/`.default()`); `z.object` fields are
    // optional by default — so `icon: z.string()` is the correct spelling and
    // `.optional()` would throw at module load.
    find: 'approval: z.union(APPROVAL_POLICIES).required(),\n\t\t\t\tname: z.string(),\n\t\t\t\tdescription: z.string()',
    replace:
      'approval: z.union(APPROVAL_POLICIES).required(),\n\t\t\t\tname: z.string(),\n\t\t\t\tdescription: z.string(),\n\t\t\t\ticon: z.string()',
    expect: 1,
  },
  {
    name: 'optionOf() icon passthrough',
    find: '...spec.description !== void 0 ? { description: spec.description } : {}',
    replace:
      '...spec.description !== void 0 ? { description: spec.description } : {},\n\t\t\t...spec.icon !== void 0 ? { icon: spec.icon } : {}',
    expect: 1,
  },
]

// ---------------------------------------------------------------------------
// Client half — render a declared `icon` path inside the shield outline.
// ---------------------------------------------------------------------------

/**
 * The design set's shield outline, copied as a literal from the read-only /
 * full-access permission icons of `@deepseek-ai/dsh-client-ui-primitives`
 * (16×16 viewBox, `stroke: currentColor`, `stroke-linejoin: round`, 1-unit
 * stroke — exactly what the built-in glyphs draw). A literal keeps this patch
 * independent of private symbols: the previous generation referenced
 * `shieldOutline`, which the current primitives no longer export.
 */
const SHIELD_OUTLINE =
  'M6.59624 2.14853C7.50155 1.80917 8.49914 1.80919 9.40444 2.14859L13.9245 3.84317V7.11961C13.9245 11.6089 10.5565 13.5975 8.00035 14.5779C5.44423 13.5975 2.07544 11.6089 2.07544 7.11961V3.84317L6.59624 2.14853Z'

const CLIENT_MARKER = 'dsh-automode: icon patch'

/**
 * The helper for `0.3.0-rc.1+`, where `permissionGlyph(value, surface)` takes a
 * surface (`menu` or `trigger`). A host-declared `icon` renders the same
 * shield+path SVG for either surface; built-in presets delegate `(value, surface)`
 * so their menu and trigger sizes keep matching stock DSH.
 */
const OPTION_GLYPH_COMPACT_SURFACE =
  `/* ${CLIENT_MARKER} — a host-declared \`icon\` (an SVG path \`d\`) drawn inside the shield outline. */` +
  'function optionGlyph(option,surface){' +
  'const icon=option!=null?option.icon:void 0;' +
  'if(typeof icon==="string"&&icon!==""){' +
  'return(0,react_jsx_runtime.jsxs)("svg",{width:"16",height:"16",viewBox:"0 0 16 16",fill:"none",strokeWidth:"1","aria-hidden":true,children:[' +
  `(0,react_jsx_runtime.jsx)("path",{d:"${SHIELD_OUTLINE}",stroke:"currentColor",strokeLinejoin:"round"}),` +
  '(0,react_jsx_runtime.jsx)("path",{d:icon,fill:"currentColor",stroke:"none"})' +
  ']})}' +
  'return permissionGlyph(option!=null?option.value:"",surface)}'

/**
 * The helper as a single compact statement — the shape the minified `0.2.2-rc.5`
 * client bundle is written in. Same behaviour, same public names; only the
 * layout follows the file it lands in.
 */
const OPTION_GLYPH_COMPACT =
  `/* ${CLIENT_MARKER} — a host-declared \`icon\` (an SVG path \`d\`) drawn inside the shield outline. */` +
  'function optionGlyph(option){' +
  'const icon=option!=null?option.icon:void 0;' +
  'if(typeof icon==="string"&&icon!==""){' +
  'return(0,react_jsx_runtime.jsxs)("svg",{width:"16",height:"16",viewBox:"0 0 16 16",fill:"none",strokeWidth:"1","aria-hidden":true,children:[' +
  `(0,react_jsx_runtime.jsx)("path",{d:"${SHIELD_OUTLINE}",stroke:"currentColor",strokeLinejoin:"round"}),` +
  '(0,react_jsx_runtime.jsx)("path",{d:icon,fill:"currentColor",stroke:"none"})' +
  ']})}' +
  'return permissionGlyph(option!=null?option.value:"")}'

const OPTION_GLYPH = [
  '',
  `\t\t/* ${CLIENT_MARKER} — a host-declared \`icon\` (an SVG path \`d\`) drawn inside the shield outline. */`,
  '\t\tfunction optionGlyph(option) {',
  '\t\t\tconst icon = option != null ? option.icon : void 0;',
  '\t\t\tif (typeof icon === "string" && icon !== "") {',
  '\t\t\t\treturn (0, react_jsx_runtime.jsxs)("svg", {',
  '\t\t\t\t\twidth: "16",',
  '\t\t\t\t\theight: "16",',
  '\t\t\t\t\tviewBox: "0 0 16 16",',
  '\t\t\t\t\tfill: "none",',
  '\t\t\t\t\tstrokeWidth: "1",',
  '\t\t\t\t\t"aria-hidden": true,',
  '\t\t\t\t\tchildren: [',
  `\t\t\t\t\t\t(0, react_jsx_runtime.jsx)("path", { d: "${SHIELD_OUTLINE}", stroke: "currentColor", strokeLinejoin: "round" }),`,
  '\t\t\t\t\t\t(0, react_jsx_runtime.jsx)("path", { d: icon, fill: "currentColor", stroke: "none" })',
  '\t\t\t\t\t]',
  '\t\t\t\t});',
  '\t\t\t}',
  '\t\t\treturn permissionGlyph(option != null ? option.value : "");',
  '\t\t}',
].join('\n')

/**
 * Anchor shapes for the client bundle, most recently observed first.
 *
 * - `0.3.0-rc.1` keeps the minified layout and adds a `surface` parameter
 *   (`menu` / `trigger`) to `permissionGlyph(value, surface)`.
 * - `0.2.2-rc.5` minifies `lib/client.js` (no spaces, no newlines inside the
 *   picker functions), so the readable-source anchors from `0.1.7-rc.2` through
 *   `0.2.1-rc.2` stopped matching. All shapes are kept so one script still
 *   covers every line it claims to support; the shape that matches is reported
 *   so a log shows which one a machine is on.
 * - Only shapes verified against real bytes on disk belong here. A miss must
 *   stay a miss (file left byte-identical) rather than a guess.
 */
const CLIENT_EDIT_SETS = [
  {
    label: 'minified bundle (0.3.0-rc.1+)',
    edits: [
      {
        name: 'optionGlyph() helper',
        find: 'function permissionGlyph(value,surface){return permissionGlyphs.get(value)?.[surface]}',
        replace:
          'function permissionGlyph(value,surface){return permissionGlyphs.get(value)?.[surface]}\n' +
          OPTION_GLYPH_COMPACT_SURFACE,
        expect: 1,
      },
      {
        name: 'dropdown item glyph',
        find: 'const icon=permissionGlyph(option.value,`menu`)',
        replace: 'const icon=optionGlyph(option,`menu`)',
        expect: 1,
      },
      {
        name: 'current-value trigger glyph',
        find: 'permissionGlyph(currentValue,`trigger`)',
        replace: 'optionGlyph(current,`trigger`)',
        expect: 2,
      },
    ],
  },
  {
    label: 'minified bundle (0.2.2-rc.5+)',
    edits: [
      {
        name: 'optionGlyph() helper',
        find: 'function permissionGlyph(value){return permissionGlyphs.get(value)}',
        replace: 'function permissionGlyph(value){return permissionGlyphs.get(value)}\n' + OPTION_GLYPH_COMPACT,
        expect: 1,
      },
      {
        name: 'dropdown item glyph',
        find: 'const icon=permissionGlyph(option.value)',
        replace: 'const icon=optionGlyph(option)',
        expect: 1,
      },
      {
        name: 'current-value trigger glyph',
        find: 'permissionGlyph(currentValue)',
        replace: 'optionGlyph(current)',
        expect: 2,
      },
    ],
  },
  {
    label: 'source-shaped bundle (0.1.7-rc.2 – 0.2.1)',
    edits: [
      {
        name: 'optionGlyph() helper',
        find: '\t\tfunction permissionGlyph(value) {\n\t\t\treturn permissionGlyphs.get(value);\n\t\t}\n',
        replace: '\t\tfunction permissionGlyph(value) {\n\t\t\treturn permissionGlyphs.get(value);\n\t\t}\n' + OPTION_GLYPH + '\n',
        expect: 1,
      },
      {
        name: 'dropdown item glyph',
        find: 'const icon = permissionGlyph(option.value);',
        replace: 'const icon = optionGlyph(option);',
        expect: 1,
      },
      {
        name: 'current-value trigger glyph',
        find: 'permissionGlyph(currentValue)',
        replace: 'optionGlyph(current)',
        expect: 2,
      },
    ],
  },
]

/** The host artifact is one shape on every supported line. */
const HOST_EDIT_SETS = [{ label: 'host artifact (0.1.7-rc.2+)', edits: HOST_EDITS }]

const CLIENT_LEGACY = {
  patterns: ['shieldOutline', 'function optionGlyph('],
  detail:
    'another injection is already present (a `shieldOutline` reference, which the current primitives no longer export, ' +
    'or an unrecognized `optionGlyph`); reinstall the package (npm install) so the file is pristine, then re-run',
}

const LABEL = {
  patched: 'patched',
  'would-patch': 'would patch',
  native: 'natively supported',
  already: 'already patched',
  'anchor-missing': 'ANCHORS NOT FOUND (left untouched)',
  legacy: 'REFUSED (left untouched)',
  older: 'skipped (older DSH line)',
}

/** Run the whole patch and return the process exit code. */
function main() {
  console.log('dsh-permission-preset-icon' + (DRY ? ' (dry run)' : ''))
  let touched = 0
  let missing = 0
  let found = 0
  let older = 0
  let nativeHost = 0
  const clientOutcomes = []

  for (const [pkg, rel, editSets, marker, legacy, backupProvesIt] of [
    [HOST_PKG, join('lib', 'index.js'), HOST_EDIT_SETS, HOST_MARKER, undefined, true],
    [CLIENT_PKG, join('lib', 'client.js'), CLIENT_EDIT_SETS, CLIENT_MARKER, CLIENT_LEGACY, false],
  ]) {
    const targets = findTargets(pkg, rel)
    if (targets.length === 0) {
      console.log(`  ${pkg}: not found in any node_modules — skipped`)
      continue
    }
    for (const { file, via } of targets) {
      const version = versionOf(file)
      const where = `  ${pretty(file)}  (@deepseek-ai/${pkg} ${version})`
      const through = via === undefined ? '' : `\n      - reached through ${pretty(via)} (symlinked entry)`
      if (lineOf(version) < 0) {
        older++
        console.log(`${LABEL.older}${where}`)
        continue
      }
      found++
      const { outcome, detail } = patchFile(file, editSets, marker, legacy, backupProvesIt)
      if (outcome === 'patched' || outcome === 'would-patch') touched++
      if (outcome === 'anchor-missing' || outcome === 'legacy') missing++
      if (outcome === 'native') nativeHost++
      if (pkg === CLIENT_PKG) clientOutcomes.push(outcome)
      console.log(`${LABEL[outcome]}${where}${through}`)
      if (outcome === 'legacy') console.log(`      - ${detail}`)
      else for (const line of detail ?? []) console.log(`      - ${line}`)
    }
  }

  if (missing > 0) {
    console.log(
      `\n${missing} file(s) did not match any anchor shape this patch knows — either DSH reshaped the bundle\n` +
        'again (the shapes it tried are named in each report line above) or the file was already modified by\n' +
        'something else. Nothing was corrupted: those files were left byte-identical. Check whether the\n' +
        'permission picker reads preset `icon`s natively now; if it does on both halves, delete this script.',
    )
  }
  if (found === 0) {
    if (older > 0) {
      console.log('\nNothing to do — only older DSH lines are installed (these anchors target 0.1.7-rc.2 and later).')
      return 0
    }
    console.log('\nNothing to patch: neither @deepseek-ai package was installed for any profile.')
    return 1
  }

  if (nativeHost > 0) {
    console.log(
      '\nHost half: natively supported by this DSH line — the passthrough found there is DSH\'s own code, not\n' +
        "this patch's output (no backup sidecar reproduces this file), so there is nothing to patch and nothing was written.",
    )
    const clientNeedsWork = clientOutcomes.some((outcome) => outcome === 'patched' || outcome === 'would-patch')
    const clientBroken = clientOutcomes.some((outcome) => outcome === 'anchor-missing' || outcome === 'legacy')
    // The client half is judged by this script's own marker, so it can only be
    // `already` here — `native` is a host-half outcome (backupProvesIt === false).
    const clientSettled = clientOutcomes.some((outcome) => outcome === 'already')
    if (clientBroken) {
      console.log('Client half: left untouched — the anchor problem above has to be settled before it can be patched.')
    } else if (clientNeedsWork) {
      console.log(
        `Client half: still needs this patch on this line — ${
          DRY ? 'it would be patched; re-run without --dry-run to apply it.' : 'patched above.'
        }`,
      )
    } else if (clientSettled) {
      console.log('Client half: already patched by this script, nothing rewritten.')
    }
  }

  console.log(
    touched === 0 && missing === 0
      ? nativeHost > 0
        ? '\nNothing to do — no file needed a change.'
        : '\nNothing to do — already applied.'
      : `\nDone${DRY ? ' (dry run, nothing written)' : ''}. Restart \`dsh web\` so the host half is reloaded; reload the page for the client half.`,
  )
  return missing > 0 ? 1 : 0
}

// `exitCode` (not `process.exit`) so a piped stdout still flushes completely.
process.exitCode = main()
