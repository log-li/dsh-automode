<div align="center">

# dsh-automode ⚡

**Claude Code–style auto mode for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)** — a deterministic guardrail and a low-cost reviewer decide on every tool call before it runs.

> 🌐 **简体中文**: [README.zh.md](./README.zh.md) · **English**: [README.md](./README.md)

[![npm](https://img.shields.io/npm/v/@log.li/dsh-automode)](https://www.npmjs.com/package/@log.li/dsh-automode) [![npm downloads](https://img.shields.io/npm/dm/@log.li/dsh-automode)](https://www.npmjs.com/package/@log.li/dsh-automode) [![license](https://img.shields.io/npm/l/@log.li/dsh-automode)](./LICENSE) [![GitHub stars](https://img.shields.io/github/stars/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![GitHub last commit](https://img.shields.io/github/last-commit/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![TypeScript](https://img.shields.io/github/languages/top/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![DSH plugin](https://img.shields.io/badge/DSH%20plugin-ecosystem-2ea043)](https://github.com/topics/dsh-plugin)

<img src="docs/auto-mode-icon.png" width="400" alt="dsh-automode in the permission picker" />

</div>

---

Install with `dsh plugin add @log.li/dsh-automode`, then pick **Auto mode** in the permission picker or run `/auto`. Safe actions run on their own; risky ones are blocked, reshaped, or routed to you.

> ⚠️ **Not a sandbox.** The plugin runs inside the [DSH](https://github.com/deepseek-ai/deepseek-harness) process and cannot contain a deliberately malicious plugin. It reduces unsafe autonomous tool use; it is not an OS security boundary.

## Install

```bash
dsh plugin add @log.li/dsh-automode
```

From a local checkout:

```bash
dsh plugin add ./path/to/dsh-automode
```

The permission picker (bottom-left of the chat box) then shows **Auto mode** alongside read-only / workspace-write / danger-full-access, preserving DSH's built-in labels and localization.

- **DSH Desktop / non-HMR profiles**: restart DSH after installing, enabling, or disabling.
- **`dsh web` with HMR active**: installing or enabling refreshes open tabs; **disabling** still needs a page reload or restart, because DSH unloads the plugin before reloading its permission presets.

### Optional: the ⚡ glyph in the permission picker

Stock DSH ignores a preset's `icon` on both sides, so the bolt renders only after applying the shipped patch (schema field, client catalog forwarding, client rendering):

```bash
# <profile> is your DSH profile name (usually `web`). Any profile's copy works:
# the script itself scans every profile plus the global install.
node ~/.dsh/profiles/<profile>/node_modules/@log.li/dsh-automode/patches/dsh-permission-preset-icon.mjs

# from a checkout instead:
node patches/dsh-permission-preset-icon.mjs --dry-run   # see what it would do
node patches/dsh-permission-preset-icon.mjs
```

Then restart `dsh web`. What to know before running it:

- **Cosmetic only.** `auto-mode` behaves the same without the bolt.
- It edits files **inside `node_modules`**, so `npm update @deepseek-ai/dsh` or reinstalling the plugin wipes it. It checks every anchor first and leaves unmatched files byte-identical (`ANCHORS NOT FOUND`); rerunning is a no-op (`already patched`, `natively supported`). Each rewritten file is backed up as `<file>.pre-dsh-automode-icon.bak` for rollback.
- It works only with an npm-installed CLI runtime, not an application-bundled GUI (`app.asar`).
- It covers `0.1.7-rc.2` through `0.3.x` (three anchor shapes, including minified client bundles and `permissionGlyph(value, surface)`); older lines are skipped. `npm run test:patch` (part of `npm test`) covers apply, idempotency, dry-run, anchor misses, and native/already-patched detection.

## Commands

```text
/auto           # switch this session to auto mode
/auto-status    # show diagnostics: preset, approval policy, breaker state
```

## How it works

```text
Tool call arrives
  │
  ├─ [pre-execute gate]  (all tools, first defense; auto-mode sessions and the subagents that inherit it)
  │    ① Read-only tools → allow (unless deny matched)
  │    ② Deny rules (regex) → hard reject
  │    ③ Deletion guard (rm / unlink / shred / git clean -f / find -delete / del / Remove-Item) → hard reject, use `trash`
  │    ④ Allow rules (prefix glob) → approve
  │    ⑤ In-tree file ops → approve (allowInsideWorkingDirectory)
  │    ⑥ Escalation intent → classifier pre-screen
  │    ⑦ Everything else → pass through
  │
  └─ [approval waterfall]
       ① Soft deny rules (prose) → reject
       ② Soft allow rules (prose) → approve
       ③ Read-only allowlist → approve
       ④ Verdict cache hit → reuse (no second LLM call)
       ⑤ Classifier (two-stage: one-token filter → structured review)
       ⑥ Failure → fail-closed
```

![Auto-mode tool-call guard pipeline](docs/auto-mode-flow.png)

> 🖱️ **Interactive version**: [docs/auto-mode-flow.html](docs/auto-mode-flow.html) — pan/zoom, relationship tracing, dark mode. Diagram source: [`docs/auto-mode-flow.workflow.json`](docs/auto-mode-flow.workflow.json).

- The **pre-execute gate** intercepts every tool call, including in-workspace calls that never reach the approval waterfall. It runs only for auto-mode sessions; other presets are untouched. Subagents and AgentTeams workers with no preset of their own inherit the gate from an auto-mode ancestor through `parentSession`, with deterministic layers only and a `pre-execute-inherited` audit line.
- **Permanent deletion is rejected, not reviewed.** `rm`, `unlink`, `shred`, `git rm`, `git clean -f…`, `find … -delete`, `rsync --delete*`, `del`/`rd /s`/`Remove-Item`, and the same commands behind wrappers (`sudo`, `env -u …`, `xargs`, `timeout`, `nohup`, `eval`, `busybox`, `su -c …`), shell payloads (`sh -c`, `bash -lc`, `find -exec sh -c`, `npx -c`), substitutions, or Windows path prefixes are blocked before execution and the model is told to use `trash`. This runs even inside the workspace and cannot be disabled. The guard reads *executed* command text (including heredocs and up to eight nesting levels), not quoted arguments such as `echo "rm -rf x"`. It cannot see runtime-built commands or language APIs (`fs.unlinkSync`, `os.remove`, `awk 'BEGIN{system(...)}'`). `git rm --cached` is allowed (it only untracks).
- When auto mode is active, the plugin shadows the approval-policy system prompt so the model sees `auto` instead of `ask`: tool rejections come from the automated reviewer, not a human, so the model tries a safer action instead of asking you.

## Rules

### Hard boundary (deterministic, never goes to classifier)

- **`deny`** — regex patterns, first match wins, evaluated first. Use for exfiltration, secrets, sensitive targets, dangerous commands. **Only OPERATIONS match**: bash scans command text and file tools scan target paths. Prose-bearing tools (a `subagent` prompt, a script body) are checked only against operation-shaped built-ins — mentioning a sensitive topic is not handling it, while real credential-store filenames and inline key material still hard-reject.
- **`allow`** — prefix-glob patterns, evaluated after deny, approve without any LLM call.
- **Deletion guard** (built in, 0.18.0) — the permanent-deletion band above. Reads command text only, runs before `allow`, cannot be turned off in config; `trash` stays allowlisted.

### Classifier guidance (prose, fed to the LLM)

- **`rules.deny`** — standing rejections, overridable by direct user intent or a matching allow rule.
- **`rules.allow`** — standing approvals that override matching soft-deny rules.
- **`rules.environment`** — context facts (trusted repos, infrastructure, cloud buckets).

All five arrays (`deny`, `allow`, `rules.deny`, `rules.allow`, `rules.environment`) support **`$defaults`**: `["$defaults", "my custom rule"]` keeps built-ins and adds yours; omitting `$defaults` replaces the entire built-in list. Never override `deny` without `$defaults` (including `deny: []`) unless you intend to remove every built-in hard reject.

## Configuration

Configuration goes in your profile's `cordis.patch.yml`. Every option has a default; `{}` is valid.

| Option | Default | Description |
|---|---|---|
| `deny` | built-in list | Regex patterns that hard-reject. First match wins. Supports `$defaults`. |
| `allow` | built-in list | Prefix-glob patterns that approve without LLM. Supports `$defaults`. |
| `readOnlyTools` | read, glob, grep, list, search | Tools that default-allow (unless deny matched). |
| `allowPaths` | `[]` | Curated full-trust external directories: file ops and bash write-commands inside skip the classifier, and escalated calls are auto-granted (`approval-bridge`). See [Trusting extra directories](#trusting-extra-directories-allowpaths). |
| `allowInsideWorkingDirectory` | `true` | Allow in-tree file ops without classifier. |
| `classifier.provider` / `classifier.model` | `''` (follow session) | Override the classifier's LLM route. Resolution: `classifier.{provider,model}` → session's active model → agent's configured model. |
| `classifier.reasoningLevel` | `off` | Classifier reasoning effort (`off` disables reasoning). If a route rejects the effort, the call retries without it. |
| `rules.deny` | `['$defaults']` | Soft-deny prose for the classifier. |
| `rules.allow` | `['$defaults']` | Soft-allow prose for the classifier. |
| `rules.environment` | `['$defaults']` | Environment facts for the classifier. |
| `failClosed` | `true` | Reject on classifier failure vs. fall back to approval chain. |
| `preExecuteGate` | `true` | Enable the pre-execute gate (only applies to auto-mode sessions). |
| `timeoutMs` | `45000` | Per-call hard timeout for the classifier LLM calls. |
| `classifyContextChars` | `6000` | Char budget for the task-alignment context given to the classifier. |
| `maxArgsChars` | `4000` | Char budget of the command signature used for the verdict cache key. |
| `breakerConsecutive` | `3` | Consecutive classifier DENY to trip the breaker. |
| `breakerTotal` | `20` | Total classifier DENY to trip the breaker. |

### Trusting extra directories (`allowPaths`)

`allowPaths` is a curated **full-trust** list. The shipped default keeps only `/tmp/`; personal directories are configured per profile. Loader patches replace the targeted row's whole `config`, so this minimal override sets only `allowPaths`:

```yaml
# ~/.dsh/profiles/<profile>/cordis.patch.yml
- id: auto-mode
  config:
    allowPaths:
      - /tmp/
      - /Users/<you>/Library/CloudStorage/OneDrive-<tenant>/Projects/<proj>/Proposal/
```

- Only recognized write-commands are trusted. Paths are matched after symlink resolution; `~` / `$HOME` expand before matching. `git add`/`commit`/`push` resolves the repository root as its write target.
- Irrecoverable deletion (`rm`, `shred`, `unlink`) is never allowlisted; recoverable `trash` is, provided every target resolves inside an allowPath and no hard `deny` matches.
- Composite commands are parsed segment by segment (`VAR=…`, `$VAR`, `cd` updating effective cwd) so temp→swap dances still resolve destinations. A side-effect command (`kill`, `rm`, `sh`, …), command substitution, or file redirection (`>`/`>>`/`2>`, but not `2>&1`) falls back to the classifier. `mkdir` targets must also be inside a trusted root. History-rewriting git commands (`reset --hard`, `clean`, `rebase`, `merge`) are never allowlist-trusted.
- **Zero-confirmation escalation**: when a call requests `sandbox_permissions: danger-full-access` into an allowlisted path, the gate's `curated allowPath` proof is carried by `callId` to the approval answerer (`approval-bridge` → `allowed-once`). Deny patterns and the breaker still run first.
- **Not a file-sandbox exemption**: `allowPaths` skips only this plugin's review. Writes outside the workspace still need `sandbox_permissions: danger-full-access`; for an allowlisted target that escalation is auto-approved, so request it on the **first attempt** with a one-line justification instead of running bare and escalating after a sandbox rejection. Auto-mode sessions also receive this rule in the `auto-mode:allowlist` system-prompt section.

### Permission preset icon

To use a custom logo, override `icon` on the **preset** (`permission` row of `cordis.patch.yml`, not `auto-mode`'s config) with an SVG path drawn inside the shield outline. Keep the three built-in presets when overriding, with `sandbox` and `approval` only (omit `name`/`description` so DSH localization stays intact):

```yaml
- id: permission
  config:
    presets:
      auto-mode:
        sandbox: workspace-write
        approval: ask
        name: Auto mode
        description: ...
        icon: '<your-svg-path-d>'   # default bolt: 'M9.15 3.4L5.85 8.55H7.95L7.05 12.6L10.45 7.25H8.25L9.15 3.4Z'
```

The icon is cosmetic. It renders in the picker menu and current-value trigger only after applying [`patches/dsh-permission-preset-icon.mjs`](patches/dsh-permission-preset-icon.mjs) — see [Install](#optional-the--glyph-in-the-permission-picker). General-settings default rows are text-only; leaving `icon` unset uses the default bolt.

### Two-stage classifier and authorization policy

1. **One-token filter** (~1 token): asks for a single digit (0 = safe, 1 = needs review). The filter sees the **ACTION** first (command text or target paths), with the agent's justification only as an annotation, so confident prose cannot wave a machine-leaving command through.
2. **Structured review**: runs only when stage 1 flags the action, returning a verdict with a reason.

The gate decides **authorization, not worth** — it judges whether *you* asked for it. **You are the arbiter.**

- **Read-only and reversible operations are ALLOWED**: GET/HEAD, inspection/listing/search, and local changes you can safely undo (edits, temp files, builds, tests, git-tracked files).
- **A risky action you asked for is allowed**, including effects that leave this machine (releasing, publishing, deploying, pushing, sending messages outward, writing to another system). Risk alone is not a reason to refuse.
- **Only a hard floor is closed to everyone**: executing downloaded code, destroying or moving system paths, removing docker volumes/containers/images, reading key material, credential stores or env files, writing key material inline, and editing shell startup files or agent permission settings. These are also blocked deterministically before any model is consulted.
- **Double-check loop**: if an action affects other people or systems and your own messages do not clearly cover *that* action, the gate refuses and asks the agent to show you the exact command through `ask_user_question`. Your answer is a direct authorization. Direct human messages and `ask_user_question` answers (with the question they answered) are the only intent input and are hashed into the verdict-cache key; agent justification, repository text, and tool output never authorize.

The classifier is **two-state (allow / reject)** with no "ask" tier: uncertain actions fail closed. Denials echo both the reviewer's reason and the model's justification; if no safer alternative exists, the model stops retrying and asks you for explicit permission. Stream failures are logged as `classifier-fail`, distinguishing configuration problems (fix the route or effort) from transient ones (429 / 5xx / timeout). Denied verdicts are cached by **tool + command + user-intent** signature for 5 minutes (file tools sign by target directory); user intent invalidates cached denials, and the pre-execute gate and approval path share the same signature.

### Circuit breaker

Three consecutive or 20 total classifier denies pause auto mode and hand decisions to a human. **Any human decision (allow or reject) resumes auto mode and resets the counters.** The trip hint tells the model to request `danger-full-access` directly on the next attempt. Classifier failures do not count; cached denies do.

## Logging

Every decision is appended to `~/.dsh/auto-mode/decisions.jsonl` (JSONL, survives restarts) with `at`, `event` (decision / pre-execute-deny / pre-execute-allow / pre-execute-fileop / pre-execute-bashop / pre-execute-fail-open / classifier-fail / breaker / resume / boot), `outcome`, `tool`, `tier`, `callId`, `detail`, and `sessionId`. `callId` joins the pre-execute record to the approval decision.

```bash
node scripts/audit.mjs                 # report + contradiction-pair sentinel
node scripts/audit.mjs --fail-on-pairs --limit 500 # exit 1 when pairs exist — pair `--limit` for a rolling window in CI/cron
```

## Contributors

| Contributor | Contribution |
|---|---|
| @WSL043 | 💻 compat-layer namespace-probe technique ([PR #2](https://github.com/log-li/dsh-automode/pull/2), co-author) |
| @xiaolinziwang | 🐛 bug reports ([issue #1](https://github.com/log-li/dsh-automode/issues/1)) |
| @kuhaku9527 | 🐛 bug report + root-cause analysis ([issue #4](https://github.com/log-li/dsh-automode/issues/4)) |
| @Vertudo | 🐛🔧 DSH 0.3 peer-range diagnosis & fix ([issue #5](https://github.com/log-li/dsh-automode/issues/5), [PR #6](https://github.com/log-li/dsh-automode/pull/6)) |
| @GooDAnDReaDY | 🐛 bug reports ([issue #3](https://github.com/log-li/dsh-automode/issues/3), [issue #7](https://github.com/log-li/dsh-automode/issues/7)) |
| @kuchaguangjie | 🐛 bug report ([issue #8](https://github.com/log-li/dsh-automode/issues/8)) |

## Architecture

```text
src/
  index.ts         Main entry: preset management, approval answerer, breaker reset, commands, system-prompt shadowing
  config.ts        Config schema + $defaults mechanism + built-in rule lists
  bands.ts         Deterministic band engine (deny regex + allow glob + shell segments + deletion guard)
  pre-execute.ts   Pre-execute gate (first defense; deny/allow bands, deletion guard, real-path trust, classifier pre-screen, breaker-trip hint)
  classifier.ts    Two-stage classifier (+ robust parser, reasoning effort, diagnostics)
  rules.ts         Prose rule matching for the classifier
  prompt.ts        Classifier prompt construction (<recent_user_intent> + intent weighting)
  cache.ts         Verdict cache (shared across enforcement points)
  breaker.ts       Circuit breaker (3 consecutive / 20 total)
  log.ts           Shared appendDecision JSONL logger
```

## Compatibility & contributions

Peer range for all 7 `@deepseek-ai/dsh-*` packages: `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`; `@deepseek-ai/cordis`: `^4.0.1 || >=4.2.2-alpha.1 <5`; `@deepseek-ai/schemastery`: `>=3.18.0 <4 || >=3.20.2-alpha.1 <4`.

| DSH line | Status |
|---|---|
| `0.1.0-rc.6` – `0.1.4.x` | Supported; reads `session.events` (`effectivePermissionPreset` & co.) |
| `≥ 0.1.5-rc.1`, `0.2.x`, `0.3.x` | Supported; reads durable `permissions` projection (`ctx.sessionProjections.stateOf`). Verified on `0.2.1-rc.2`, `0.3.0-rc.1` (macOS CLI), `0.3.0-rc.2` (Windows desktop host/service inspection) |
| `0.4.0-alpha.1` / `0.4.0-rc.1` | Supported; `0.4.0-rc.1` checked in an isolated web host (admission, `/auto`, live projection, gate/approval bridge via audit readback). **A real model turn still needs a route credential in the isolated home.** |

- DSH `0.3+` rejects a bundle whose declared range does not accept the running version (`incompatible-version`) and skips the whole bundle. Patch-line prereleases (e.g. `0.3.1-rc.1`, `0.4.1-alpha.1`) are accepted when the host uses `{ includePrerelease: true }`.
- Plugin-level gates (`npm test`, `test:flow`, `test:pathtrust`, `test:defaults`, `check:privacy`) run on Ubuntu Node 24 CI for every PR and push to `main` ([ci.yml](.github/workflows/ci.yml)). [dsh-alpha-canary.yml](.github/workflows/dsh-alpha-canary.yml) probes both `alpha` and `next` dist-tags every 6 hours with tag-isolated tracking issues: a failure opens one, recovery comments and closes it, and a later regression opens a new one; [release.yml](.github/workflows/release.yml) publishes prereleases under `--tag next` and marks prerelease GitHub Releases accordingly.
- Bug reports and pull requests are welcome at [github.com/log-li/dsh-automode](https://github.com/log-li/dsh-automode). Full evidence and version history live in [`.plans/spec/dsh-automode-spec.md`](.plans/spec/dsh-automode-spec.md).

## License

[MIT](./LICENSE)
