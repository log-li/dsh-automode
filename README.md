<div align="center">

# dsh-automode ⚡

**Claude Code–style auto mode for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)** — let your agent run hands-free, while a deterministic guardrail and a cost-aware reviewer keep the dangerous stuff from ever executing.

> 🌐 **简体中文**: [README.zh.md](./README.zh.md) · **English**: [README.md](./README.md)

[![npm](https://img.shields.io/npm/v/@log.li/dsh-automode)](https://www.npmjs.com/package/@log.li/dsh-automode) [![npm downloads](https://img.shields.io/npm/dm/@log.li/dsh-automode)](https://www.npmjs.com/package/@log.li/dsh-automode) [![license](https://img.shields.io/npm/l/@log.li/dsh-automode)](./LICENSE) [![GitHub stars](https://img.shields.io/github/stars/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![GitHub last commit](https://img.shields.io/github/last-commit/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![TypeScript](https://img.shields.io/github/languages/top/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![DSH plugin](https://img.shields.io/badge/DSH%20plugin-ecosystem-2ea043)](https://github.com/topics/dsh-plugin)

<img src="docs/auto-mode-icon.png" width="400" alt="dsh-automode in the permission picker" />

</div>

---

dsh-automode sits between your agent and the harness. It intercepts every tool call **before execution** — hard `deny` rules and curated `allowPaths` decide deterministically (zero LLM cost), and whatever is left goes to a two-stage classifier. Safe actions run on their own; risky ones are blocked, reshaped, or routed to you.

## ✨ Key features

- 🛡️ **Deterministic first line** — regex `deny` bands hard-block exfiltration, secrets, and system paths before any LLM call; prefix-glob `allow` rules approve routine commands for free.
- ⚡ **Zero-confirmation allowlist** — `config.allowPaths` is full trust: file ops and bash writes inside it skip the classifier entirely, and escalated calls are auto-granted through the approval bridge (v0.10.0) — no prompt, no round-trip.
- 🧠 **Cost-aware two-stage classifier** — a one-token filter pre-screens; only flagged actions get the structured review, and identical actions reuse the verdict cache for 5 minutes.
- 🔁 **Circuit breaker + human fallback** — 3 consecutive (or 20 total) DENYs pause auto mode and route decisions to a human; one human decision resumes and resets.
- 📜 **Full audit trail** — every allow / deny / bridge decision is appended to `~/.dsh/auto-mode/decisions.jsonl`.
- 🔌 **Native preset** — flip it on from the permission picker or `/auto`; it plays nicely alongside read-only / workspace-write / danger-full-access.

> ⚠️ **Not a sandbox.** The plugin runs inside the [DSH](https://github.com/deepseek-ai/deepseek-harness) process; a deliberately malicious plugin can do anything your user account can do. It reduces unsafe autonomous tool use — it is not an OS security boundary.

🚀 **One-line install:** `dsh plugin add @log.li/dsh-automode`, then pick **Auto mode** in the permission picker or run `/auto`.

## 📚 Table of contents

- [Install](#install) · [Commands](#commands) · [How it works](#how-it-works) · [Rules](#rules) · [Configuration](#configuration) · [Logging](#logging) · [Contributors](#contributors) · [Compatibility & contributions](#compatibility--contributions) · [License](#license)

## Install

```bash
dsh plugin add @log.li/dsh-automode   # or: dsh plugin add ./path/to/dsh-automode
```

The permission picker (bottom-left of the chat box) shows **Auto mode** alongside read-only / workspace-write / danger-full-access. **Desktop / non-HMR**: restart DSH after install, enable, or disable. **`dsh web` with HMR**: install/enable refreshes tabs; **disable** needs a reload or restart.

### Optional: the ⚡ glyph in the permission picker

Stock DSH ignores a preset's `icon`; the bolt renders after running `node ~/.dsh/profiles/<profile>/node_modules/@log.li/dsh-automode/patches/dsh-permission-preset-icon.mjs` (or [`patches/dsh-permission-preset-icon.mjs`](patches/dsh-permission-preset-icon.mjs) from a checkout) and restarting `dsh web`.

**Cosmetic only**, edits `node_modules` (`npm update @deepseek-ai/dsh` wipes it), checks all anchors before writing and keeps `.pre-dsh-automode-icon.bak` backups; does not reach `app.asar` GUI runtimes. Covers `0.1.7-rc.2`–`0.3.x`; `npm run test:patch` guards it.

## Commands

```text
/auto           # switch this session to auto mode
/auto-status    # show diagnostics: preset, approval policy, breaker state
```

## How it works

```text
Tool call arrives
  ├─ [pre-execute gate]  (all tools; auto-mode + inherited sessions)
  │    ① Read-only → allow   ② Deny (regex) → hard reject
  │    ③ Deletion guard (rm / unlink / shred / git clean -f …) → hard reject, use `trash`
  │    ④ Allow (glob) / ⑤ In-tree file ops → approve   ⑥ Escalation intent → pre-screen
  └─ [approval waterfall]  (calls needing sandbox escalation)
       ① Soft deny / ② Soft allow / ③ Read-only allowlist / ④ Cache hit → reuse
       ⑤ Two-stage classifier (one-token filter → structured review) / ⑥ Failure → fail-closed
```

![Auto-mode tool-call guard pipeline](docs/auto-mode-flow.png)

> 🖱️ **Interactive version**: [docs/auto-mode-flow.html](docs/auto-mode-flow.html) — pan/zoom, relationship tracing, dark mode. Source: [`docs/auto-mode-flow.workflow.json`](docs/auto-mode-flow.workflow.json).

- The **pre-execute gate** intercepts every tool call (including in-workspace ones), runs only for auto-mode sessions, and is inherited by preset-less subagents/AgentTeams workers via `parentSession` (deterministic layers only, `pre-execute-inherited` audit line).
- **Permanent deletion is rejected, not reviewed.** `rm`, `unlink`, `shred`, `git rm`, `git clean -f…`, `find … -delete`, `rsync --delete*`, `del`/`rd /s`/`Remove-Item`, including behind wrappers, shell payloads or substitutions, are blocked and the model is told to use `trash`. It reads *executed* command text (heredocs, up to eight nesting levels), not quoted arguments like `echo "rm -rf x"`; runtime-built commands and language APIs (`fs.unlinkSync`) are out of scope. `git rm --cached` is allowed.
- Auto mode shadows the approval-policy system prompt so the model sees `auto` instead of `ask`: rejections come from the automated reviewer, not a human.

## Rules

- **Hard boundary (deterministic, never goes to classifier)**: `deny` (regex, first match wins, evaluated first) and `allow` (prefix glob, approved with zero LLM cost), plus the built-in deletion guard. **Only OPERATIONS match**: bash scans command text and file tools scan target paths — mentioning a sensitive topic in prose is not handling it, but real credential-store filenames and inline key material still hard-reject.
- **Classifier guidance (prose)**: `rules.deny` (standing rejections), `rules.allow` (standing approvals), `rules.environment` (trusted repos / infrastructure).
- **`$defaults`**: all five arrays support `["$defaults", "my custom rule"]` to keep built-ins and add yours. Omitting `$defaults` replaces the whole built-in list; never override `deny` without it (including `deny: []`) unless you mean to remove every built-in hard reject.

## Configuration

Config lives in your profile's `cordis.patch.yml`; every option has a default, so `{}` is valid.

| Option | Default | Description |
|---|---|---|
| `allowPaths` | `[]` | Full-trust directories: file ops and bash writes inside skip the classifier, escalations auto-granted (`approval-bridge`). |
| `deny` / `allow` | built-in lists | Hard-reject regex / zero-cost prefix-glob bands. Support `$defaults`. |
| `classifier.provider` / `classifier.model` | `''` (follow session) | Override the classifier route; otherwise follows the session's active model. |
| `failClosed` / `preExecuteGate` | `true` | Reject on classifier failure / enable the pre-execute gate. |

All 17 options and defaults are in [`src/config.ts`](src/config.ts); verification evidence and version history in [`.plans/spec/dsh-automode-spec.md`](.plans/spec/dsh-automode-spec.md).

`allowPaths` trusts extra directories (default: `/tmp/` only). Loader patches replace the whole `config`, so a minimal `~/.dsh/profiles/<profile>/cordis.patch.yml` row sets just `- id: auto-mode` with `config: { allowPaths: ['/tmp/', '/Users/<you>/Projects/Trusted/'] }`.

Symlinks resolve before matching; `~` / `$HOME` expand; `git add`/`commit`/`push` uses the repo root. Irrecoverable deletes are never allowlisted; recoverable `trash` is when every target stays inside a trusted root. **Not a file-sandbox exemption**: writes outside the workspace still need `sandbox_permissions: danger-full-access`, auto-granted by the approval bridge for an allowlisted target — request it on the **first attempt** with a one-line justification.

### Two-stage classifier and authorization policy

1. **One-token filter** (~1 token): a single digit (0 = safe, 1 = needs review). Sees the **ACTION** (command text or target paths) first; justification is only an annotation.
2. **Structured review**: only when stage 1 flags the action; returns a verdict with a reason.

The gate decides **authorization, not worth** — it judges whether *you* asked for it. **You are the arbiter.**

- **Read-only and reversible operations are ALLOWED**: GET/HEAD, inspection, and local changes you can undo (edits, temp files, builds, tests, git-tracked files).
- **A risky action you asked for is allowed**, including effects that leave this machine (releasing, publishing, deploying, pushing, sending messages outward). Risk alone is not a reason to refuse.
- **Only a hard floor is closed to everyone**: executing downloaded code, destroying or moving system paths, removing docker volumes/containers/images, reading key material, credential stores or env files, writing key material inline, and editing shell startup files or agent permission settings — also blocked deterministically before any model is consulted.
- **Double-check loop**: if an action affects other people or systems and your own messages do not clearly cover *that* action, the gate refuses and asks the agent to show you the exact command through `ask_user_question`. Your answer is a direct authorization. Only direct human messages and `ask_user_question` answers (with the question) feed intent and the verdict-cache key; justification, repository text, and tool output never authorize.

The classifier is **two-state (allow / reject)**: uncertain actions fail closed. Denials echo the reviewer's reason and the model's justification; with no safer alternative, the model asks you. Failures log as `classifier-fail` (configuration vs transient). Verdicts are cached 5 minutes by **tool + command + user-intent** (file tools by target directory); new user intent invalidates cached denials. **Circuit breaker**: 3 consecutive or 20 total denies pause auto mode and hand decisions to a human; **any human decision (allow or reject) resumes and resets**. Failures do not count, cached denies do.

## Logging

Every decision is appended to `~/.dsh/auto-mode/decisions.jsonl` (`at`, `event`, `outcome`, `tool`, `tier`, `callId`, `detail`, `sessionId`); `callId` joins the pre-execute record to the approval decision.

`node scripts/audit.mjs` reports events and contradiction pairs; `--fail-on-pairs --limit 500` exits 1 when pairs exist.

## Contributors

| Contributor | Contribution |
|---|---|
| @WSL043 | 💻 compat-layer namespace-probe technique ([PR #2](https://github.com/log-li/dsh-automode/pull/2), co-author) |
| @xiaolinziwang | 🐛 bug reports ([issue #1](https://github.com/log-li/dsh-automode/issues/1)) |
| @kuhaku9527 | 🐛 bug report + root-cause analysis ([issue #4](https://github.com/log-li/dsh-automode/issues/4)) |
| @Vertudo | 🐛🔧 DSH 0.3 peer-range diagnosis & fix ([issue #5](https://github.com/log-li/dsh-automode/issues/5), [PR #6](https://github.com/log-li/dsh-automode/pull/6)) |
| @GooDAnDReaDY | 🐛 bug reports ([issue #3](https://github.com/log-li/dsh-automode/issues/3), [issue #7](https://github.com/log-li/dsh-automode/issues/7)) |
| @kuchaguangjie | 🐛 bug report ([issue #8](https://github.com/log-li/dsh-automode/issues/8)) |

## Compatibility & contributions

Peer ranges: 7 `@deepseek-ai/dsh-*` packages `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`; `@deepseek-ai/cordis` `^4.0.1 || >=4.2.2-alpha.1 <5`; `@deepseek-ai/schemastery` `>=3.18.0 <4 || >=3.20.2-alpha.1 <4`.

| DSH line | Isolated verification status |
|---|---|
| `0.3.x` | `0.3.0-rc.1` macOS CLI and `0.3.0-rc.2` Windows desktop host service/event inspection; no full Windows model turn. |
| `0.4.0-rc.1`, `0.4.0-rc.2` | Isolated web host: bundle admission, `/auto`, live projection, gate/approval bridge via audit readback. **A real model turn still needs a route credential in the isolated home.** |

DSH `0.3+` rejects a bundle whose declared range excludes the running version (`incompatible-version`). CI: [ci.yml](.github/workflows/ci.yml) (gates), [dsh-alpha-canary.yml](.github/workflows/dsh-alpha-canary.yml) (probes `alpha` / `next` every 6 hours; a failure opens one tracking issue, green recovery comments and auto-closes it, a later regression opens a new one), [release.yml](.github/workflows/release.yml) (prereleases under `--tag next`). Bug reports and PRs: [github.com/log-li/dsh-automode](https://github.com/log-li/dsh-automode).

## License

[MIT](./LICENSE)
