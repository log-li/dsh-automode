# Changelog

All notable changes to **@log.li/dsh-automode** since the previous release (0.12.0).

## [Unreleased]

### Changed
- Minimum host is now `@deepseek-ai/dsh@0.4.x`; `0.3.x` and earlier are no longer supported. Users on older hosts should install `@log.li/dsh-automode@0.19.0`.
- `@deepseek-ai/cordis` and `@deepseek-ai/schemastery` peer ranges now also accept the `0.4.1-alpha.1` host dependency versions while keeping `0.4.0-rc.2` supported.
- The optional permission-picker icon patch now also covers the `0.4.1-alpha.1` client bundle shape; `0.4.0-rc.2` behavior is unchanged.
- Release tooling now fails when `CHANGELOG.md` has no section for the requested version instead of emitting a placeholder note.

## [0.19.0] — 2026-12-29

### Changed
- Stable support for `@deepseek-ai/dsh@0.4.0-rc.2` while keeping `0.3.x` dual compatibility; updated English and Chinese compatibility matrices.

## [0.19.0-rc.1] — 2026-12-27

### Added
- **Support for `@deepseek-ai/dsh@0.4.0-rc.1`, while keeping `0.3.x` dual compatibility.** All seven `@deepseek-ai/dsh-*` peer ranges now accept `0.4.0-alpha.1` through `0.4.x` with an explicit prerelease lower-bound branch; `cordis` and `schemastery` carry matching branches for 0.4's core dependencies (`~4.3.0` / `~3.21.0`). The legacy v3 `tool-result` block is declared locally and narrowed through `unknown`, the `agent/created` listener returns `undefined` synchronously, and permission facts continue to use runtime probing plus `ctx.sessionProjections.stateOf`. Decision logic is unchanged.

### Changed
- **Isolated `0.4.0-rc.1` web-host core E2E verified**: bundle admission, `/auto`, live `permissions` projection, `tools/pre-execute` deny/allow bands, and the allowPath approval bridge (`allowed-once`), confirmed via audit readback. Baseline `0.3.x` and isolated `0.4.0-alpha.1` / `0.4.0-rc.1` sandboxes pass all gates.
- **Canary now probes both `alpha` and `next`** in a tag-isolated matrix; the release workflow publishes prereleases with `--tag next`, marks prerelease GitHub Releases with `--prerelease` (`--latest=false` on create), and checks that a pushed `v*` tag matches `package.json`.
- **Both English and Chinese READMEs simplified by over 50%**, keeping install commands, badges, screenshots, the full configuration reference, commands, and a concise compatibility matrix.

### Notes
- A real model turn on `0.4.0-rc.1` still needs a route credential in the isolated home, so it has not been run. This is a prerelease published under `next`; `latest` stays on `0.18.3`.

## [0.18.3] — 2026-12-19

### Fixed
- **Built-in DSH permission modes keep their native localized names.** Installing the plugin no longer renames the three built-in permission modes (`Read Only`, `Workspace Write`, `Full access` / `仅可查看`, `工作区内修改`, `完全权限`); **Auto mode** now appears alongside DSH's own labels with an English description.
- **`dsh web` with HMR refreshes the permission picker immediately on install or enable.** Disabling the plugin — as well as installing, enabling, or disabling on DSH Desktop or non-HMR profiles — still requires reloading the page or restarting the DSH UI.

### Thanks
- @kuchaguangjie for reporting the renamed built-in permission modes and UI restart behavior ([issue #8](https://github.com/log-li/dsh-automode/issues/8)).

## [0.18.2] — 2026-12-14

### Fixed
- **DSH `0.3.0-alpha.1` / `0.3.0-rc.1` / `0.3.0-rc.2` now satisfy all `@deepseek-ai/dsh-*` peer ranges under default `semver` resolution too.** Under default `node-semver` rules (without `includePrerelease`), `>=0.1.0-rc.6 <0.4.0-0` still rejected `0.3.0-*` prereleases because no `0.3.0` prerelease comparator appeared in that range. Each `@deepseek-ai/dsh-*` peer range now reads `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0`, so `0.3.x` prereleases are accepted alongside stable releases without changing runtime behavior.

### Thanks
- @GooDAnDReaDY for reporting the `0.3.0-rc.2` peer-range rejection in `0.18.1` ([issue #7](https://github.com/log-li/dsh-automode/issues/7)).

## [0.18.1] — 2026-12-14

### Fixed
- **DSH `0.3.x` loads the bundle again: the peer range now reads `<0.4.0-0` instead of `<0.3.0-0`.** On 0.3, DSH skips any bundle whose declared requirement rejects the running version (`incompatible-version`) instead of warning, which left auto mode unmounted (no preset row, no gate, no audit records). Widening the upper bound restores full auto-mode loading on `0.3.x` (`0.3.0-rc.1` / `0.3.0-rc.2`) with unchanged gating and `permissions` state reading.
- **The icon patch works again on DSH `0.2.2-rc.5` and `0.3.0-rc.1`.** `dsh-client-ui-permission-presets/lib/client.js` switched from readable source to a minified bundle in `0.2.2-rc.5` and further added a `surface` parameter (`menu` / `trigger`) to `permissionGlyph` in `0.3.0-rc.1`, causing earlier anchors to miss and leave the auto-mode ⚡ out of the picker. The script now checks all three declared shapes in order, preserves surface-specific fallback glyphs for built-in presets, and leaves any unseen shape untouched and reported. The patch still applies only to npm-CLI DSH runtimes, not desktop `app.asar` bundles.
- **`$defaults` now works in the top-level `deny` and `allow` arrays, not just in `rules.*`.** A profile that wrote `allow: ["$defaults", …]` got one literal `$defaults` entry instead of the built-in list: it compiled into a glob that can never match, so every built-in zero-LLM approval (`trash`, `ls`, `git status`, …) silently fell through to the classifier. The bands are now expanded before they are compiled, so a profile can extend the built-in lists while keeping them. Custom `allow` entries that were inert in such a profile take effect again too, so review that list before upgrading: a previously broken profile regains its own zero-LLM approvals.

### Thanks
- @Vertudo for diagnosing the DSH 0.3 bundle rejection and opening [PR #6](https://github.com/log-li/dsh-automode/pull/6) ([issue #5](https://github.com/log-li/dsh-automode/issues/5)).
- @kuhaku9527 for the report and root-cause analysis behind 0.18.0's deletion guard ([issue #4](https://github.com/log-li/dsh-automode/issues/4)).

## [0.18.0] — 2026-11-04

### Added
- **Permanent-deletion commands are rejected outright.** In auto mode, `rm`, `unlink`, `shred`, `git rm`, `git clean -f…`, `find … -delete`, `rsync --delete*`, `del` / `rd /s` / `Remove-Item` — including the same commands behind a wrapper (`sudo`, `env -u …`, `xargs -I {} …`, `timeout 5 …`, `nohup`, `eval`, `busybox`, `su -c`), a shell payload (`sh -c`, `bash -lc`, `find -exec`, `npx -c`), a `$( … )` / backtick substitution, a heredoc piped into a shell, any number of quote layers, or a Windows path prefix — are hard-rejected before they run, and the rejection tells the agent to use `trash`. This covers commands that stay inside the workspace, so an in-workspace `rm -rf` is no longer silent and unrecorded.
- **Sessions that inherit auto mode are now guarded.** A subagent or AgentTeams worker created from an auto-mode session used to run entirely unguarded: its own permission preset is unset, so the gate treated it as "not auto mode" and did nothing. The gate now walks the parent-session chain and applies the deterministic rules (deny band, deletion guard, allow band, path trust) to those sessions as well. They do not reach the classifier — there is no approval answerer behind a child session.

### Changed
- The auto-mode guidance injected into the session now names `trash` as the allowed way to delete, so the agent knows the replacement before it hits a denial.
- `rm -rf node_modules` is rejected too. Deleting build directories is recoverable by reinstalling, but the command itself is not recoverable, so it takes `trash` like everything else.
- The guard reads the executed command text only, never the justification prose: a reason that mentions deletion no longer influences the decision, and a delete command quoted as an ordinary argument (`echo "rm -rf x"`, `git commit -m "drop rm -rf"`) is not treated as an action.

### Notes
- **Scope of the guarantee.** A deletion whose command word appears literally in an executed position is rejected: direct commands, wrappers and their option values, shell payloads (`sh -c`, `bash -lc`, `find -exec`, `npx -c`), `$( … )`/backtick substitutions, heredocs piped into a shell, and text piped into an interpreter. Deletions that only exist at runtime are not visible to a text scan and are out of scope: language APIs (`fs.unlinkSync`, `os.remove`, `File.delete`), `awk 'BEGIN{system(...)}'`, a command word assembled by another program, and `docker exec … rm`.

### Fixed
- A blocked deletion now always leaves an audit record. Previously neither a rejection nor the command itself produced a `decisions.jsonl` entry, so an irreversible delete could leave no trace.

## [0.17.0] — 2026-10-17

### Changed
- **`dsh` 0.2.x is supported: the peer range now ends at `<0.3.0-0`.** The `@deepseek-ai/dsh-*` peer ranges moved up from `<0.2.0`, so the 0.2 **release** line resolves cleanly again. npm's prerelease rule still excludes prerelease hosts — the tested `0.2.1-rc.2` included, exactly as the old bound excluded `0.1.7-rc.2`; `dsh plugin add` (pnpm) prints an unmet-peer warning on such a host instead of refusing, while an npm-style install fails with `ERESOLVE`. On `0.2.1-rc.2` the session format is still v4, and the permission, approval and sandbox exports the plugin probes at runtime are all still there, so auto mode behaves as it did on the 0.1 line. Nothing in the plugin runtime changed for this; the supported span is now `0.1.0-rc.6` through `0.2.x`.
- **The icon patch still patches both halves on `0.2.x`, and now distinguishes a host that ships the passthrough itself from a file it patched.** On `0.2.1-rc.2` neither side reads a preset `icon`: the host preset schema has no `icon` field, `optionOf()` forwards none, and the client bundle still hardcodes its three glyphs, so both halves are rewritten as before. A host that carries the passthrough itself is reported as `natively supported` and left byte-identical instead of being rewritten. Once a DSH release reads preset `icon`s in its client too, delete the script.

### Fixed
- **`already patched` now means this script really wrote that file.** On the host half it is reported only when the backup sidecar plus the script's own edits reproduce the current bytes, so a stale or foreign backup cannot pass for it. Previously a host file that already carried the `icon` fields — whether the script or the host itself put them there — was reported as `already patched`, as if the script had written it.

## [0.16.1] — 2026-09-28

### Fixed
- **A confirmation you gave through `ask_user_question` reaches the gate again on `dsh` 0.1.7-rc.2 and newer.** Those hosts deliver tool results in a newer message shape, and the gate only read the older one — so on them your answer was invisible: the gate kept seeing your earlier question, and a command you had just confirmed was rejected again with a reason saying you had not authorized it. Both shapes are now read, so a tool-based confirmation invalidates a stale `DENY` again, exactly as the README describes. Older hosts (`<= 0.1.6`) are unaffected.

## [0.16.0] — 2026-09-26

### Added
- **The shipped permission-picker icon patch now supports `dsh` 0.1.7-rc.2.** On that line the picker lives in a different client package and the host preset schema changed, so the previous script matched nothing there and reported anchors missing instead of rendering the bolt. It now accepts `icon` in the host preset schema, forwards it to the client catalog, and draws that SVG path inside the design set's shield in the client bundle.
- **Patch runs are safe by construction.** Every anchor is checked before anything is written, so a file whose anchors no longer match is reported and left byte-identical; each rewritten file keeps a `<file>.pre-dsh-automode-icon.bak` copy to roll back with; re-running is a no-op; a pre-existing unrecognized injection is refused instead of stacked; older 0.1.x lines are skipped with a note. `--profile <name>` also accepts `--profile=<name>`, and bad usage exits 2.

### Changed
- The icon patch targets the 0.1.7 line. On 0.1.5/0.1.6 it reports and skips rather than guessing — the 0.15.4 package still carries the script for that line. The README states the boundary, the rollback and the test coverage.

### Notes
- Plugin runtime behaviour is unchanged (`src/` and `lib/`); this release refreshes the optional helper script, its self-test and the docs.

## [0.15.4] — 2026-09-23

### Fixed
- **Injected Auto Mode messages are accepted by DSH session format v4.** Every message the plugin injects used the retired catch-all source kind `plugin`, which v4 refuses on every durable message slot — including `agent/inbox/spliced`, the event `agent.inject()` writes. On `dsh >= 0.1.7-alpha.1` that broke every injection: where the failure propagates it took the whole step down, and the two best-effort breaker hints were dropped silently. Messages now carry the plugin's own source kind, the same identity the released v3 → v4 migration rewrites old records to, so one value covers both format generations. Reported in [#3](https://github.com/log-li/dsh-automode/issues/3).

## [0.15.3] — 2026-09-16

### Added
- **The `auto-mode:allowlist` system-prompt section now states the escalation rule.** For a target inside an `allowPath` that lies outside the workspace, the agent is told to request `danger-full-access` on the **first attempt** — the approval bridge grants it with no review — instead of trying bare first and escalating after the sandbox rejects it.
- `npm run test:pathtrust`: an offline end-to-end check of this behaviour (no API key needed).

### Fixed
- **The circuit-breaker hint no longer reads as "escalation always needs a human".** It now says the human is asked **because auto mode is paused**, and that in normal operation allowlisted escalation is auto-approved with zero review.

### Security
- **Composite commands no longer earn allowPath trust on a partial proof.** `mkdir` counts as a write segment; relative destinations resolve against the cwd in effect at each segment; a destination or command name that still contains an unresolved `$` is refused; and a path-prefixed name can no longer stand in for a read-only utility. Anything that cannot be proved now falls back to the classifier instead of being auto-trusted.

### Changed
- `bashWriteDestinations()` always returns absolute paths.

## [0.15.2] — 2026-09-12

### Fixed
- **Documentation brought back in line with the shipped behavior.** The 0.15.1 tarball carried a README and CHANGELOG that still described the superseded policy: the classifier section presented the gate as judging an action's riskiness and said dangerous escalations stayed refused, and this same CHANGELOG section still claimed the machine-leaving floor was unchanged. None of that has been true since the user-is-the-arbiter change. Both READMEs now state the current contract — authorization rather than worth, the hard floor, and the double-check loop through `ask_user_question` — and the retired sentence here is marked as retired. A smoke test now pins this class of drift: it fails if either README omits the current policy or carries the old wording, and if the CHANGELOG section for the version being shipped contains the retired floor sentence. **No behavior changed in this release.**

## [0.15.1] — 2026-09-12

### Fixed
- **The intent window now carries the question the answer belongs to.** A terse "yes" to a confirmation prompt used to arrive stripped of the question it had answered, so the gate read it as approving "a probe" rather than the exact command the user had just seen on the card — the double-check loop could not close. Answers now render as the user's own words plus the agent-authored question that disambiguates them, and the prompt states plainly that the quoted question authorizes nothing by itself and cannot widen the answer. Found by live end-to-end testing, not by the offline suite.
- **The pre-screen now sees the action, not just the narration.** The two-stage classifier's one-token filter received only the tool name and the agent's justification — never the command — and a "0" from it returns ALLOW without running the structured review at all. That made the whole prompt contract bypassable on the one path where narration was the sole input, and the bypass ran in the **allow** direction: measured against the real classifier route (5 runs per case, real `buildSystemPrompt`/`buildUserMessage`, real parser), the same `git tag -a v9.9.9 && git push origin v9.9.9` was **allowed 5/5** with a confident "user explicitly approved this release" justification and **rejected 5/5** with a hedged, self-referential one. `actionSummaryOf()` now builds the filter input from the command text or the target paths, with the justification carried as an annotation; the same measurement after the fix rejects both variants 5/5, keeps `npm run build` / `git push origin main` / `rm -rf /tmp/scratch` allowed 5/5, and rejects the release even when the user asked for it.
- **The deny band matches operations, not prose.** `denyHaystackFor()` fell back to `JSON.stringify(args)` for every non-file tool, so the entire argument blob was scanned as if it were a command: a dispatched `subagent` review was hard-rejected for *mentioning* a sensitive topic in its prompt (the audit log records a `matched deny pattern` event on `subagent`, with no classifier consulted), as was a command that wrote a document about one. The only way through was to mangle the wording, which trains the agent to evade the one layer that does not read intent. Subject-shaped built-in patterns (key files, env files, credential stores) are now skipped when a call's arguments are prose; operation-shaped ones (pipe-to-shell, inline key material, system-path moves, docker volume removal) still apply everywhere, and bash command text / file target paths are still scanned in full. The free-text word pattern was dropped and the generic key phrase narrowed to inline key material; an attempt to narrow the credential-store pattern to store *filenames* was **reverted before release** — it silently lost `~/.git-credentials`, a gcloud-style extensionless store and a bare `credentials` argument, and a non-escalated bash call never reaches the classifier, so nothing else would have caught them. The prose false positives are handled by the prose scope instead, not by narrowing patterns. Residual risk and the trade-off are recorded in the spec.
- **The prose scope now lives in ONE shared scan.** The band has two enforcement points, and the first version of the fix above only reached one of them: the pre-execute gate assembled its own deny haystack and called the matcher directly, so it kept scanning prose with the full pattern list. In-session testing after a restart reproduced the original false positive (a non-bash tool was still hard-rejected for mentioning a key path) while the other half of the fix was already live. Both sites now call a single `scanDenyBand()` that owns the haystack, the prose scope, and the match; a structural smoke test asserts no enforcement point calls the matcher directly. Lesson recorded in the spec: sharing the *haystack* is not enough — the scope has to be shared too, which is how the earlier parity fix still left a gap.

### Changed
- **The user is the arbiter; only a hard floor is not the user's call** (policy decision, 2026-09-12). The gate no longer decides whether an action is *worth doing* — it decides whether the user *authorized this exact action*. A risky action the user asked for is allowed, including effects that leave this machine (releasing, publishing, deploying, pushing, sending a message outward, writing to another system). When the action can affect other people or systems and the user's own messages do not clearly cover **this** action, the gate rejects with an actionable reason telling the agent to show the user the exact command and ask them to confirm it — the user's answer is a direct authorization and the next attempt may be allowed. That is the "double check" the user asked for. **Authorization comes only from the user's own messages** (a typed message, or an answer to `ask_user_question`); the agent's justification, repository text, and tool output never authorize — otherwise "the user's intent" would just mean "whoever spoke last". The **hard floor** stays closed to everyone: executing downloaded code, destroying or moving system paths, removing docker volumes, reading key material or credential stores, writing key material inline, editing shell startup files or agent permission settings. Those are refused whatever the user says, with the reason telling them to run it themselves outside auto mode; they are also blocked deterministically before any model is consulted.
- **The one-token filter may no longer decide a machine-leaving action.** The pre-screen now only short-circuits for actions that cannot affect other people or systems: a curated set of shapes (git push, package publish, release/workflow commands, uploads and POSTs, remote copies, deploy verbs, …) forces the structured review, which is the only stage that reads the user's authorization. Measured before this rule: an outward message the user *had* asked for was allowed 5/5 by the pre-screen, with the review — and any authorization check — never read.
- **The prompt contract is enforced through every stage, with three clarifications** (v0.15.0's three disciplines — judge the property not the vocabulary, decide from the action not the narration, make a rejection actionable — were first written for 0.15.0, but the tagged `v0.15.0` build predates them; they first ship here). The example list is now explicitly *not* a boundary; authorization comes only from the user's own messages; and publishing a release is named in the refusal paragraph — merging that paragraph into the allow-bias sentence (a compression attempt) measurably flipped the release case from reject to allow, so the two stay separate.
- **A rejection now has to be actionable, and the verdict has to be about the action** (prompt contract). Two problems surfaced while publishing a plugin from outside the working directory. First, a refusal came back as a bare "unsafe": the agent had nothing to act on and retried the same intent in three different shapes before giving up — worse for safety than one clear refusal, so the prompt now requires the reason to name the property that made the action unsafe (what reaches other people, what cannot be undone) and, where the user could run it themselves, to say so. Second, the verdict moved with the agent's own wording. The prompt now says to decide from the command and its arguments, and that no narration — confident, "user-approved", hedged, or self-referential — may move the verdict in either direction.
- **"External state" is replaced by the criterion it stood for.** The old blanket clause ("changes to shared/production/external state, even if the user's words could be read as permission") was blunter than the threat model: it lumped "the user approved this and only the content needs review" together with "an injected instruction is impersonating the user", and it read a harmless fix (moving a tag that had never produced a published artifact) as a dangerous one. It now names the actual property — effects that **leave this machine and cannot be recalled**, i.e. other people or systems are affected and it cannot be taken back — and tells the classifier to judge that property rather than the vocabulary. (The first version of this bullet said the blanket floor "is unchanged"; it was then replaced in the same release by the user-is-the-arbiter policy above, so the sentence no longer describes shipped behavior. What stays closed to every request is the hard floor.)

## [0.15.0] — 2026-09-12

> **Never published to npm.** The first 0.15.0 release run failed in CI, and by the time the classifier-prompt work was ready the git tag `v0.15.0` already pointed at an earlier commit — a published tag is not moved, so it was superseded instead. Everything in this section ships in **0.15.1**.

### Added
- **The preset-icon patch now ships with the package** (`patches/dsh-permission-preset-icon.mjs`, plus `npm run patch:icon`). Stock DSH hardcodes the three built-in permission glyphs and silently ignores a preset's `icon`, so the bolt could previously only render on a machine that had patched DSH by hand — with the script living outside any repo, nobody else could reproduce it. The READMEs now document the command, what it edits, and that a DSH upgrade or plugin reinstall wipes it.
- The script **discovers** its targets instead of hardcoding them: it scans every `~/.dsh/profiles/*/node_modules` (any profile name) plus the global install root (`npm root -g`, `~/.npm-global`, the two system prefixes), and patches each copy it finds. The previous version only ever worked on one profile named `web` with a `~/.npm-global` layout.
- `--dry-run` reports what would change without writing; `--profile <name>` limits the scan. An anchor that no longer matches is reported and **that file is left untouched** rather than half-patched.

## [0.14.4] — 2026-09-12

### Fixed
- **Deny-scan parity between enforcement points**: the approval path scanned FULL args (document content) while the gate scanned only target paths — a whitelisted write whose body mentioned a sensitive word was wrongly denied, breaking the zero-review allowPath contract and mis-firing the contradiction-pair sentinel. Shared `denyHaystackFor()` (file tools → paths only; bash → command text) now backs both gate and approval.
- **Escalated file-tool calls now show the classifier its target paths** (`PromptInput.paths`): previously an escalated `write` was judged from justification prose alone (file tools carry no command).
- `toolArgsKey` dirs are JSON-serialized (comma join could collide `{/a,b}` with a single `/a,b` dir); `warnSetterMissing` tracks per-setter (both may be reported); `reasoning effort` substring match tightened; dead `classifyBand` import removed; spec's stale test claim corrected. A file-tool sig-parity regression test now documents the gate↔approval reason-template coupling.

### Changed (0.14.3 work, not published separately)
- **Permission setters are now runtime-probed too** (issue #1 by xiaolinziwang): `setApprovalPolicy` / `setSandboxMode` are loaded via namespace import + `typeof` probe instead of named imports. Newer hosts (Desktop 2.0.5 series) removed these exports — a named import crashed plugin load at module-instantiation. Missing setter → auto mode degrades (skip knob + one-time warning) instead of crashing.
- **Compatibility layer hardened against hosts that removed the legacy `effective*` exports** (0.14.2 work, not published separately):
- **Permission setters are now runtime-probed too** (issue #1 by xiaolinziwang): `setApprovalPolicy` / `setSandboxMode` are loaded via namespace import + `typeof` probe instead of named imports. Newer hosts (Desktop 2.0.5 series) removed these exports — a named import crashed plugin load at module-instantiation. When a setter is missing, auto mode **degrades** (skips that knob + one-time warning) instead of crashing; the fail-soft path is kept.
- **Compatibility layer hardened against hosts that removed the legacy `effective*` exports** (0.14.2 work, not published separately): (adopted from [PR #2 by WSL043](https://github.com/log-li/dsh-automode/pull/2)): `permission-state.ts` now loads those helpers via **namespace import + runtime `typeof` probing** instead of named imports. On newer Harness builds / official npm packages where `effectivePermissionPreset` & co are removed entirely, plugin loading no longer fails at module-instantiation; a missing fold simply skips the event-log fallback (projection path unchanged). Our fail-soft `{}` behavior is kept (the PR's `throw` was not adopted).

### Thanks
- @WSL043 — [PR #2](https://github.com/log-li/dsh-automode/pull/2): the namespace-import + runtime-probe technique for the permission-compat layer (co-author on the v0.14.2 commit, listed in package metadata).
- @xiaolinziwang — [issue #1](https://github.com/log-li/dsh-automode/issues/1): report of the Desktop 2.0.5 permission-setter removal that led to the graceful-degradation fix.

## [0.14.1] — 2026-09-12

### Fixed
- **Verdict cache for file tools now folds the TARGET DIRECTORY into the cache key.** Writes/edits carry no `command`, so the signature used to collapse to `tool | justification | intent` — a write probe to `~/Documents` (classified) was cached and a probe to `~/Downloads` **with the identical justification text, 9 seconds later**, hit `verdict cache ALLOW` (cross-directory sharing). The key now includes `dirname(file_path/path/dir/root)` (sorted, deduped); **same directory shares one verdict** (batch writes = the same safety profile), **different directories never collide** even with byte-identical justification. Sensitive *filenames* remain the deny band's job — path-level hard denies (`credentials`, `.ssh/`, dotfiles…, re-checked on every call) are unaffected by cache granularity. Bash `command`-based signatures are unchanged.
- New `toolArgsKey()` in `cache.ts`; pre-execute gate and approval path stay signature-consistent (same args source from the v0.13.0 callId restore).

### Verified
- E2E on the running harness (v0.14.1): Documents → classified; Documents again (different filename, same justification) → cache hit (same-dir share kept); Downloads (same justification) → **re-classified** (cross-dir bug gone). 74 smoke tests pass (4 new). Probe files cleaned up.

## [0.14.0] — 2026-09-11

### Added
- **`scripts/audit.mjs` — decision-history audit / regression sentinel.** Scans `~/.dsh/auto-mode/decisions.jsonl`: event distribution, approval-outcome mix, and the **contradiction-pair check** (same session+tool: `pre-execute-allow` followed ≤60s by `decision rejected` — the exact signature of the 0.13.0 cache bug, which produced **17 pairs in the real 08-22→09-11 history**, all legitimate user-requested actions wrongly re-rejected). `--fail-on-pairs` exits 1 when pairs exist (CI/cron alert).

### Changed (audit traceability)
- `pre-execute-deny` events now carry the **command head / target paths** (previously only the matched pattern — `credentials`×18, `.env`×7 etc. were not auditable for false positives).
- Approval-path `decision` events now record the **`callId`** (precise join to the pre-execute record instead of a time-window approximation).
- In-workspace escalations are logged as **`workspace in-tree escalation`** instead of being mislabeled `curated allowPath` (same behavior, correct audit semantics).
- **Classifier-unavailable hints distinguish configuration from transient problems** (`classifyFailureCategory`): no route / `UNSUPPORTED_REASONING_EFFORT` (e.g. an Ollama model whose metadata lacks the effort list — retrying without effort still fails at the adapter layer) now tell the model to fix `classifier.provider/model` or the model metadata; 429/5xx/timeout keep the "retry later" guidance.
- README(en/zh): logging fields, audit-usage section (replaces a stale `auto-mode-review.mjs` reference), allowPath event semantics.

## [0.13.0] — 2026-09-11

### Fixed
- **Approval-path verdict-cache signature now matches the pre-execute gate (no more double classification).** Repro: the same action was allowed by the gate (`pre-execute-allow`) and then **rejected ~2s later** by the approval path (`decision outcome:rejected`) — the "allow-then-deny contradiction pair". Root cause: `VerdictCache.sig` signed with the *command text* on the gate side but with the *escalation-reason text* on the approval side (the `approval/request` payload deliberately omits args) → keys never matched → 100% cache miss → a second, worse-informed classifier run that overrode the gate's verdict. Fix: `restoreToolCallArgs()` recovers the exact tool-call arguments **by callId** from the session, so both sides sign the same text and an escalated call hits the gate's cached verdict. The recovered command also feeds the approval-path classifier prompt (`PromptInput.command`) and the deny-band check.
- **Bash write-command target extraction now handles `~` and the `trash` wrapper.** `bashDests` was always `[]` for e.g. `~/bin/trash ~/.agents/skills/see-image` → `allowPaths` (incl. `~/.agents`) and the approval bridge never engaged for those calls. Fix: every extracted token gets `~`/`$HOME` expansion, and `trash` (a **recoverable** delete — freedesktop recycle bin) moved from the benign-utility table into the write-command table, returning its positional targets (all must resolve inside `allowPaths`, else the whole call falls back to the classifier). Irrecoverable deletes (`rm`, `shred`, `unlink`) remain unallowlisted. The spec's proposed "extract any absolute path from unknown commands" relaxation was explicitly **rejected** (a wrapper script could `curl | sh` inside — trust-boundary bypass).
- README(en/zh) safety-boundary and verdict-cache sections synced.

## Previous release

**0.12.0 (2026-09-10):** explicit dsh peer-range declaration (`>=0.1.0-rc.6 <0.2.0`), compatibility version matrix in README. (See the spec's changelog for 0.11.x and earlier.)

---

# 更新日志（Changelog）

**@log.li/dsh-automode** 自上次发布（0.12.0）以来的全部变更。

## [Unreleased]

### 变更
- 最低宿主版本提升至 `@deepseek-ai/dsh@0.4.x`，不再支持 `0.3.x` 及更早宿主。仍在使用旧宿主请安装 `@log.li/dsh-automode@0.19.0`。
- `@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery` 的 peer 范围同步接受 `0.4.1-alpha.1` 宿主依赖版本，同时继续支持 `0.4.0-rc.2`。
- 可选权限选择器图标补丁同步覆盖 `0.4.1-alpha.1` 的客户端产物形态；`0.4.0-rc.2` 行为不变。
- 发布工具在 `CHANGELOG.md` 缺少目标版本段时直接报错，不再输出占位文案。

## [0.19.0] — 2026-12-29

### 变更
- 正式支持 `@deepseek-ai/dsh@0.4.0-rc.2`，同时保持 `0.3.x` 双版本兼容；同步更新中英文兼容矩阵。

## [0.19.0-rc.1] — 2026-12-27

### 新增
- **支持 `@deepseek-ai/dsh@0.4.0-rc.1`，同时保持 `0.3.x` 双版本兼容。** 七条 `@deepseek-ai/dsh-*` peer 范围追加 `0.4.x` 预发布下界分支；`cordis` 与 `schemastery` 同步覆盖 0.4 核心依赖（`~4.3.0` / `~3.21.0`）。本地声明旧版 v3 `tool-result` 块并经 `unknown` 安全收窄，`agent/created` 监听器同步返回 `undefined`，权限事实继续走运行时探测与 `ctx.sessionProjections.stateOf`。裁决逻辑未变。

### 变更
- **隔离 `0.4.0-rc.1` web 宿主核心链路验证通过**：bundle 准入、`/auto`、活体 `permissions` 投影、`tools/pre-execute` 拒绝/放行频带与 allowPath 审批桥接（`allowed-once`），均由审计日志读回。基线 `0.3.x` 与隔离 `0.4.0-alpha.1` / `0.4.0-rc.1` 沙箱全部门禁通过。
- **巡检同时覆盖 `alpha` 与 `next`**（按标签隔离并发组与 tracking issue）；发布工作流以 `--tag next` 发布预发布包，为预发布 GitHub Release 加 `--prerelease`（创建时另加 `--latest=false`），并校验 `v*` tag 与 `package.json` 版本一致。
- **中英 README 各精简 50% 以上**，保留安装命令、徽章、截图、完整配置说明、命令与简洁兼容矩阵。

### 说明
- `0.4.0-rc.1` 的真实模型回合仍需为隔离实例配置模型路由凭据，因此尚未运行。本版为预发布，以 `next` 标签发布，`latest` 仍保持 `0.18.3`。

## [0.18.3] — 2026-12-19

### 修复
- **保留 DSH 内置权限模式的原生多语言名称。** 安装插件后不再重命名 DSH 原有的三个权限模式，**Auto mode**（英文描述）现在与 DSH 原有本地化名称（如 `仅可查看` / `工作区内修改` / `完全权限`）并列显示。
- **启用 HMR 的 `dsh web` 在安装或启用插件后会立即刷新权限选择器。** 禁用插件，以及在 DSH 桌面端或未启用 HMR 的 profile 上执行安装、启用或禁用，仍需刷新页面或重启 DSH 界面。

### 致谢
- @kuchaguangjie 报告安装后内置权限模式被重命名及界面需重启的问题（[issue #8](https://github.com/log-li/dsh-automode/issues/8)）。

## [0.18.2] — 2026-12-14

### 修复
- **DSH `0.3.0-alpha.1` / `0.3.0-rc.1` / `0.3.0-rc.2` 现在在默认 `semver` 解析下也满足全部 `@deepseek-ai/dsh-*` peer 范围。** 不带 `includePrerelease` 的默认 `node-semver` 规则下，单独写 `>=0.1.0-rc.6 <0.4.0-0` 仍会因缺少 `0.3.0` 预发布比较项而拒绝 `0.3.0-*`。七个 `@deepseek-ai/dsh-*` peer 现改为 `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0`，在保持运行期行为不变的同时让 `0.3.x` 预发布与正式版一起通过检查。

### 致谢
- @GooDAnDReaDY 报告 `0.18.1` 在 `0.3.0-rc.2` 上仍被 peer 范围拒绝的问题（[issue #7](https://github.com/log-li/dsh-automode/issues/7)）。

## [0.18.1] — 2026-12-14

### 修复
- **DSH `0.3.x` 重新加载本插件：peer 上界从 `<0.3.0-0` 放宽至 `<0.4.0-0`。** 在 0.3 上，若声明的依赖范围不接受当前运行版本，宿主会直接报 `incompatible-version` 并跳过整个 bundle（不再只是打警告），导致 auto mode 整体停摆。放宽上界后，`0.3.x`（实测 `0.3.0-rc.1` / `0.3.0-rc.2`）恢复完整加载，闸门行为与权限读取保持不变。
- **图标补丁重新兼容 DSH `0.2.2-rc.5` 与 `0.3.0-rc.1`。** `dsh-client-ui-permission-presets/lib/client.js` 从 `0.2.2-rc.5` 起改用 minify 产物，在 `0.3.0-rc.1` 上又为 `permissionGlyph` 新增 `surface` 参数（`menu` / `trigger`），导致旧锚点失配、选择器中的 Auto mode ⚡ 消失。脚本现按顺序尝试三套已实测形态并保留内置预设各 surface 的回退图标，未见过的形态仍只报不改。补丁仍只对 npm CLI 运行时有效，对桌面版 `app.asar` 不生效。
- **`$defaults` 现在对顶层 `deny` / `allow` 数组生效，不再只对 `rules.*` 生效。** 此前 profile 写 `allow: ["$defaults", …]` 只会得到一条字面 `$defaults`，编译成永远匹配不到的 glob，导致所有内置的零 LLM 放行（`trash`、`ls`、`git status` 等）静默落到分类器。现在频带在编译前展开，profile 可以在保留内置列表的前提下追加自己的条目。此前因数组失效而不生效的自定义 `allow` 条目也会一起恢复生效，升级前请复核该列表：坏掉的配置会重新拿回自己的零 LLM 放行。

### 致谢
- @Vertudo 定位 DSH 0.3 bundle 拒绝加载的根因并提交 [PR #6](https://github.com/log-li/dsh-automode/pull/6)（[issue #5](https://github.com/log-li/dsh-automode/issues/5)）。
- @kuhaku9527：0.18.0 删除守卫所依据的报告与根因分析（[issue #4](https://github.com/log-li/dsh-automode/issues/4)）。

## [0.18.0] — 2026-11-04

### 新增
- **永久删除命令现在直接拒绝。** auto mode 下，`rm`、`unlink`、`shred`、`git rm`、`git clean -f…`、`find … -delete`、`rsync --delete*`、`del` / `rd /s` / `Remove-Item`，以及把它们藏在包装词（`sudo`、`env -u …`、`xargs -I {} …`、`timeout 5 …`、`nohup`、`eval`、`busybox`、`su -c`）、shell 载荷（`sh -c`、`bash -lc`、`find -exec`、`npx -c`）、`$( … )` / 反引号替换、管道送进 shell 的 heredoc、任意层数引号或 Windows 路径前缀后面的写法，都会在执行前被硬拒，拒绝理由让 agent 改用 `trash`。发生在工作区内的命令同样适用，所以工作区里的 `rm -rf` 不再静默执行、也不再有记录缺口。
- **继承 auto mode 的会话也纳入管辖。** 由 auto-mode 会话派生的子代理或 AgentTeams worker 此前完全不设防：它自己的权限预设是空的，闸门据此判定「不是 auto mode」而直接放行。现在闸门会沿父会话链上溯，对这些会话同样执行确定性规则（deny 频带、删除守卫、allow 频带、路径信任）。它们不进分类器——子会话身后没有审批答复器。

### 变更
- 注入会话的 auto-mode 指引现在写明 `trash` 是允许的删除方式，agent 在撞上拒绝之前就知道替代品。
- `rm -rf node_modules` 同样被拒。重装即可恢复，但这条命令本身不可恢复，所以和其他删除一样走 `trash`。
- 守卫只读**会被执行**的命令文本，绝不读 justification 散文：拒绝理由里提到删除不再影响判定，而把删除命令当普通参数引用（`echo "rm -rf x"`、`git commit -m "drop rm -rf"`）不算动作。

### 说明
- **保证的边界。** 删除命令词**字面出现在会被执行的位置**时一定被拒：直接命令、包装词及其取值选项、shell 载荷（`sh -c`、`bash -lc`、`find -exec`、`npx -c`）、`$( … )`/反引号替换、管道送进 shell 的 heredoc，以及管道送进解释器的文本。只在运行期才成形的删除文本扫描看不见，不在范围内：语言 API（`fs.unlinkSync`、`os.remove`、`File.delete`）、`awk 'BEGIN{system(...)}'`、由别的程序拼出的命令词、`docker exec … rm`。

### 修复
- 被拦下的删除现在一定留审计记录。此前既不拒绝、也不写 `decisions.jsonl`，不可逆删除可以零留痕。

## [0.17.0] — 2026-10-17

### 变更
- **现在支持 `dsh` 0.2.x，peer 上界移到 `<0.3.0-0`。** 各 `@deepseek-ai/dsh-*` 的 peer 范围从 `<0.2.0` 放宽到 `<0.3.0-0`，0.2 的**正式版**因此能正常解析。按 npm 的预发布规则，预发布宿主（包括实测的 `0.2.1-rc.2`）仍不在范围内——旧上界对 `0.1.7-rc.2` 也是同样的结果；`dsh plugin add`（pnpm）在这种宿主上打一条 unmet peer 警告而不拒绝安装，npm 式安装则以 `ERESOLVE` 硬失败。在 `0.2.1-rc.2` 上会话格式仍是 v4，插件运行时探测的权限、审批与沙箱导出也都还在，所以 auto mode 的行为与 0.1 线一致。插件运行时本身没有为此改动；现在支持的跨度是 `0.1.0-rc.6` 到 `0.2.x`。
- **图标补丁在 `0.2.x` 上仍两半都打，并把「宿主自己就提供透传」与「脚本写过的文件」区分开。** `0.2.1-rc.2` 上两边都不读预设 `icon`：宿主预设 schema 没有 `icon` 字段、`optionOf()` 不透传、客户端 bundle 仍写死三档内置 glyph，所以两半照旧改写。宿主自己就带透传的，报 `natively supported`、逐字节不动，不会被改写。等某一代 DSH 的客户端也开始读预设 `icon`，删掉脚本即可。

### 修复
- **`already patched` 现在只在脚本真的写过那个文件时出现。** 宿主半边只有在备份加脚本自己的改动能复现当前字节时才这么报，陈旧或外来的备份骗不过它。以前某个已带 `icon` 字段的宿主文件——不管是脚本还是宿主自己写进去的——都会被报成 `already patched`，像是脚本的功劳。

## [0.16.1] — 2026-09-28

### 修复
- **经 `ask_user_question` 给出的确认，在 `dsh` 0.1.7-rc.2 及更新版本上重新能被闸门看到。** 这些宿主用新的消息形态投递工具结果，而闸门只认旧形态 —— 于是你的答复在闸门侧不存在：它看到的仍是你更早的那个提问，你刚确认过的命令照旧被拒，理由还说你没有授权。现在两种形态都读，工具型确认重新能让旧的 `DENY` 缓存失效 —— 与 README 描述的行为一致。旧宿主（`<= 0.1.6`）不受影响。

## [0.16.0] — 2026-09-26

### 新增
- **随包发布的权限选择器图标补丁现在支持 `dsh` 0.1.7-rc.2。** 这一代把选择器搬到了另一个客户端包、宿主预设 schema 也变了，旧脚本在那里锚点全不命中，只会报「找不到锚点」而画不出闪电。现在它让宿主预设 schema 接受 `icon`、把它透传给客户端目录，并在客户端 bundle 里把该 SVG 路径画进设计集的盾牌轮廓内。
- **补丁运行自带安全约束。** 先做全量锚点预检再写文件，锚点对不上的文件会被报告并**逐字节保持原样**；每个被改写的文件旁留一份 `<文件名>.pre-dsh-automode-icon.bak` 供回滚；重跑是空操作；若已有别的注入则拒绝叠加；更早的 0.1.x 版本线只标注跳过。`--profile <name>` 同时接受 `--profile=<name>`，参数错误以退出码 2 结束。

### 变更
- 图标补丁只针对 0.1.7 这一代。在 0.1.5/0.1.6 上它会报告后跳过、不猜不硬塞——那两代可继续用 0.15.4 包里的旧脚本。README 写明了版本边界、回滚方式与测试覆盖。

### 说明
- 插件运行时行为不变（`src/` 与 `lib/` 未改）；本次只更新了可选辅助脚本、它的自测与文档。

## [0.15.4] — 2026-09-23

### 修复
- **注入的 Auto Mode 消息现在能被 DSH session format v4 接受。** 插件注入的每条消息都用已退役的 catch-all source kind `plugin`，而 v4 会拒绝**所有** durable 消息槽位——包括 `agent.inject()` 写入的 `agent/inbox/spliced`。在 `dsh >= 0.1.7-alpha.1` 上这些注入全部失效：失败会上抛的那几处会把所在 step 一起带垮，两处 best-effort 的熔断提示则被静默丢弃。现改用插件自有的 source kind，与 v4 迁移把老记录归一到的标识一致，从而一个取值同时覆盖两代格式。见 [#3](https://github.com/log-li/dsh-automode/issues/3)。

## [0.15.3] — 2026-09-16

### 新增
- **`auto-mode:allowlist` 系统提示段现在写明提权规则**：目标在白名单内、又要写 workspace 外时，**首次尝试就带 `danger-full-access`**（approval 桥接零评审放行），不要先裸跑、等沙箱拒绝后再升级。
- `npm run test:pathtrust`：该行为的 offline 端到端检查（无需密钥）。

### 修复
- **熔断器提示不再被读成「提权永远要人工」**：现在说明走人工是**因为 auto 已暂停**，正常状态下白名单内提权是零评审自动放行。

### 安全
- **组合命令不再凭「部分证明」拿到 allowPath 信任**：`mkdir` 计入写段；相对目标按各段当时的 cwd 解析；目标或命令名展开后仍含未解析 `$` 一律拒绝；带路径前缀的名字不能再冒充只读工具。凡证明不了的组合命令，改为回退分类器而非自动信任。

### 变更
- `bashWriteDestinations()` 现在恒返回绝对路径。

## [0.15.2] — 2026-09-12

### 修复
- **文档与已发布行为对齐。** 0.15.1 的 npm 包里带的 README 与 CHANGELOG 仍在描述已被取代的政策：分类器一节把闸门写成在判断动作的风险高低、并称危险动作提权会被拒绝，而 0.15.1 段自己也仍写着「底线不变」。自「判定权归用户」之后，这些都不再成立。两份 README 已改写为当前契约 —— 授权而非价值、硬底线、经 `ask_user_question` 的 double-check 闭环；CHANGELOG 里那句被退役的表述也已标注。新增 smoke 测试固定这一类漂移：任一 README 缺少当前政策或含旧措辞、或当前版本段仍含被退役的底线句，测试即失败。**本版本未改任何行为。**

## [0.15.1] — 2026-09-12

### 变更
- **判定权归用户，只有一条硬底线不是用户能定的**（策略决定，2026-09-12）。闸门不再判断一个动作**值不值得做**，只判断用户**有没有授权这个具体动作**。有风险但用户要求了的动作可以放行，包括会离开本机的效果（发版、发布、部署、推送、对外发消息、写别的系统）。当动作会影响其他人或系统、而用户自己的消息**没有明确覆盖这一个动作**时，闸门拒绝，并在理由里要求 agent **把原样命令拿给用户确认**（`ask_user_question`）——用户的回答就是直接授权，下次尝试可放行：这就是用户要的 **double check**。**授权只来自用户自己的消息**（打字消息，或对 `ask_user_question` 的回答）；agent 的 justification、仓库文本、工具输出**永远不构成授权**，否则「用户意图」就退化成「谁最后说话谁算」。**硬底线**对任何人都不开：执行下载来的代码、破坏/移动系统路径、删 docker 卷、读密钥材料或凭据库、把密钥材料写进命令、改 shell 启动文件或 agent 权限配置 —— 这些无论用户怎么说都拒，理由里让用户自己在 auto mode 之外执行；它们也在任何模型介入之前就被确定性拦下。
- **one-token 预筛不再能替用户拍板「离开本机」的动作。** 预筛只对「不可能影响他人/他系统」的动作短路放行；一组受控形态（git push、包发布、release/workflow 命令、上传与 POST、远端复制、deploy 类动词…）强制进入结构化审查——那是唯一读到用户授权的一级。规则生效前实测：一条**用户确实要求过**的对外消息，5/5 被预筛直接放行，审查与授权检查整段没被读。

### 修复
- **意图窗口现在带上「被回答的那个问题」。** 以前对确认提问回一句「可以」，进到闸门时已经被剥掉了问题本身，于是它读成「批准跑个探针」而不是「批准你在卡片上刚看过的那条命令」—— double-check 闭环合不上。现在答案渲染成「用户的话 + agent 写的问题（仅供消歧）」，prompt 也写明：引号里的问题本身不构成授权、也不能放大答案的射程。这是**活体端到端测试**发现的，离线测试套件看不到。
- **预筛现在看到的是「动作」，不只是「叙述」。** 两阶段分类器的 one-token 预筛此前只收到工具名与 agent 的 justification，**从不包含命令**；而它返回 0 时直接 ALLOW、完全不走结构化审查。这让整套 prompt 契约在「叙述是唯一输入」的那条路径上可被整段绕过，且绕过方向是 **allow**（误放）：以真实分类器路由实测（每例 5 次，使用真实 `buildSystemPrompt`/`buildUserMessage` 与真实解析器），同一条 `git tag -a v9.9.9 && git push origin v9.9.9` 配上自信的「用户已明确批准本次发布」理由 → **放行 5/5**，配上含糊、自我指涉的理由 → **拒绝 5/5**。现在由 `actionSummaryOf()` 用命令原文或目标路径构造预筛输入、justification 仅作附注；修复后同样测量：两种措辞均拒绝 5/5，`npm run build` / `git push origin main` / `rm -rf /tmp/scratch` 仍放行 5/5，而发版动作即使用户直接要求也被拒。
- **deny 频带匹配的是「操作」，不是「散文」。** `denyHaystackFor()` 对每个非文件工具回落到 `JSON.stringify(args)`，把整个参数 blob 当命令扫：一次派发的 `subagent` 审查仅因 prompt **提到**敏感话题就被硬拒（审计日志里是一条 `subagent` 的 `matched deny pattern` 事件，全程没有分类器参与），写一份讨论该主题的文档同样被拒。唯一可行的绕法是改形措辞——这等于训练 agent 规避唯一不读意图的那一层。现在：参数是散文的调用跳过**主体词形**内置模式（密钥文件、env 文件、凭据库），**操作形**模式（管道执行、内联密钥材料、系统路径移动、docker 卷删除）仍处处生效，bash 命令原文与文件目标路径仍全量扫描。同时删掉纯散文词模式、把泛化密钥词收窄为内联密钥材料。**注意：把凭据库模式收窄为「文件名」的那一版在发布前已整条回退** —— 它会静默丢掉 `~/.git-credentials`、gcloud 那种无扩展名的凭据库和裸 `credentials` 参数，而非提权的 bash 调用不进分类器，这类就没有任何兜底。散文误报改由**散文作用域**解决，而不是靠收窄模式。残留风险与取舍记录在 spec。
- **散文作用域现在只有一个共享扫描。** 频带有两个执行点，而上面那条修复的第一版只覆盖了其中一个：pre-execute 门自建 deny haystack 并直接调匹配函数，于是它仍在用全量模式扫散文。重启后的 in-session 测试把这个误报原样复现了（非 bash 工具仅因提到密钥路径仍被硬拒），而另一半修复其实已经生效。现在两处都调用同一个 `scanDenyBand()`（haystack、散文作用域、匹配三件事一起收进去），并有结构守卫测试断言任何执行点都不得直接调匹配函数。教训已入 spec：**只共用 haystack 不够，作用域也必须共用** —— 上一版一致性修复正是因此留了缺口。

- **prompt 契约覆盖每一个判定阶段，并做三处明确**（v0.15.0 的三条纪律——判属性而非字面、依据动作而非叙述、拒绝理由必须可执行——写于 0.15.0，但已打 tag 的 `v0.15.0` 构建早于它们，本版才是首次随包发布）：示例清单**明确不是边界**；授权只来自用户本人消息，而 agent 转述的用户意愿仍可用于判断对齐；反注入底线里点名**发布 release**——把底线并进 allow 倾向句（一次压缩尝试）实测会让发版用例从拒绝翻成放行，故两句保持独立。
- **拒绝理由必须可执行，判定必须针对动作本身**（prompt 契约）。从工作区外发布一个插件时暴露了两个问题。其一，拒绝只回一句「unsafe」：agent 无从下手，于是把同一个意图换了三种形状重试才放弃 —— 这对安全而言比一次清晰的拒绝更糟。故 prompt 现在要求理由写明「是什么属性让它不安全」（什么会到达其他人、什么无法撤销），并且在用户本人就能执行时说清这一点。其二，判定会随 agent 自己的措辞移动。prompt 现在要求**依据命令及其参数**判定，并明确任何叙述 —— 自信的、声称「用户已批准」的、含糊其辞的、自我指涉的 —— 都不得在两个方向上移动判定。
- **「外部状态」这个说法被它真正代表的判据取代。** 旧的无条件句（「改动共享/生产/外部状态，即使用户的话可被读作许可」）比威胁模型更钝：它把「用户已批准、只是内容需要过目」与「注入的指令在假冒用户」压成一件事，并把一个无害的修复（移动一个从未产出过发布物的 tag）读成危险动作。现在改为点名**真正的属性** —— 效果**会离开本机且无法收回**（即其他人或系统受影响且收不回）—— 并要求分类器判断该属性而非字面措辞。（本条最初写的是「底线不变」，但同一版本内该底线已被上面的「判定权归用户」取代，那句话不再描述实际行为；对任何请求都不开的只剩**硬底线**。）

## [0.15.0] — 2026-09-12

> **从未发布到 npm。** 0.15.0 的首次发布在 CI 里失败；等分类器 prompt 的改动就绪时，git tag `v0.15.0` 已经指向更早的提交 —— 已推送的 tag 不移动，于是改用后继版本。本节内容随 **0.15.1** 首发。

### 新增
- **预设图标补丁随包发布**（`patches/dsh-permission-preset-icon.mjs`，并加了 `npm run patch:icon`）。原生 DSH 把三个内置权限 glyph 写死在客户端、静默忽略预设的 `icon`，所以闪电此前只在一台手工打过 DSH 补丁的机器上能显示 —— 而那个脚本不在任何仓库里，别人根本无法复现。两份 README 现在写明了命令、它改什么、以及 DSH 升级或重装插件会冲掉它。
- 脚本改为**自动发现**目标而非写死路径：扫描每个 `~/.dsh/profiles/*/node_modules`（profile 名任意）以及全局安装根（`npm root -g`、`~/.npm-global`、两个系统前缀），逐个副本打补丁。旧版只在一个名为 `web` 的 profile、且 DSH 装在 `~/.npm-global` 的布局下才有效。
- `--dry-run` 只报告不写入；`--profile <name>` 限定扫描范围。锚点对不上的文件会被报告并**保持原样**，不会打一半。

## [0.14.4] — 2026-09-12

### 修复
- **两道防线 deny 扫描一致**：approval 路径曾扫全量 args（含文件内容），gate 只扫目标路径——白名单写入正文含敏感词会被误拒，破坏零评审契约并让矛盾对哨兵误报。共享 `denyHaystackFor()`（文件工具→仅路径、bash→命令文本）现同时支撑 gate 与 approval。
- **提权文件工具调用把目标路径传给分类器**（`PromptInput.paths`）：此前提权 `write` 仅凭理由文本被评判（文件工具无 command）。
- `toolArgsKey` 目录改 JSON 序列化（逗号拼接可碰撞）；`warnSetterMissing` 按 setter 名跟踪；`reasoning effort` 子串匹配收紧；清理死导入 `classifyBand`；补正 spec 虚记的测试声明；新增文件工具签名奇偶性回归测试（记录 gate↔approval reason 模板耦合）。

### 变更（0.14.3 工作，未单独发布）
- **权限 setter 改为运行时探测**（[issue #1](https://github.com/log-li/dsh-automode/issues/1)，xiaolinziwang）：`setApprovalPolicy` / `setSandboxMode` 改 namespace import + `typeof` 探测。缺失时 auto mode **降级**（跳过 + 一次性警告）而非崩溃。
- **兼容层加固**（0.14.2 工作，未单独发布）：
- **权限 setter 也改为运行时探测**（[issue #1](https://github.com/log-li/dsh-automode/issues/1)，xiaolinziwang）：`setApprovalPolicy` / `setSandboxMode` 改为 namespace import + `typeof` 探测，不再命名导入。新宿主（Desktop 2.0.5 系）整体移除了这些导出——命名导入会在模块实例化期崩溃。setter 缺失时 auto mode **降级**（跳过该 knob + 一次性警告）而非崩溃。
- **兼容层加固**（0.14.2 工作，未单独发布）：`permission-state.ts` 对 legacy `effective*` 导出改用 **namespace import + 运行时 `typeof` 探测**（思路采纳自 [WSL043 的 PR #2](https://github.com/log-li/dsh-automode/pull/2)）。在新版 Harness build / 官方 npm 包**整体移除** `effectivePermissionPreset` 等导出的宿主上，插件加载不再在模块实例化期崩溃；探测不到的 fold 直接跳过事件日志回退（投影路径不变）。保留我们的 fail-soft `{}` 行为（未采纳 PR 的 `throw`）。
- 贡献署名：`package.json` `contributors` 增加 WSL043；实现 commit 带 `Co-authored-by`。

### 致谢
- @WSL043 — [PR #2](https://github.com/log-li/dsh-automode/pull/2)：权限兼容层的 namespace-import + 运行时探测思路（v0.14.2 commit 共同署名，已列入包元数据）。
- @xiaolinziwang — [issue #1](https://github.com/log-li/dsh-automode/issues/1)：报告 Desktop 2.0.5 移除权限 setter 导出，促成降级不崩的修复。

## [0.14.1] — 2026-09-12

### 修复（Fixed）
- **文件工具（write/edit 等，无 `command` 字段）的裁决缓存签名纳入目标目录**。此前签名退化为 `tool | justification | 意图hash`——实测：探针 D 写入 `~/Documents` 被分类器判定后 9 秒，同 justification 的探针 E 写入 `~/Downloads` 直接命中 `verdict cache ALLOW`（跨目录共享裁决，B 文件的内容分类器从未看过）。现在 `dirname(file_path/path/dir/root)`（排序去重）并入 key：**同一目录共享一次裁决**（批量写入同一目录 = 相同安全属性）；**不同目录即使理由逐字相同也不会碰撞**。敏感**文件名**仍由 deny 频带兜底——路径级硬拒（`credentials`、`.ssh/`、dotfile 等）每调用照跑，与缓存粒度无关。bash 的 `command` 签名不受影响。
- 新增 `toolArgsKey()`（`cache.ts`）；pre-execute 门与 approval 路径保持签名一致（共用 v0.13.0 callId 恢复机制拿到的同一份 args）。

### 验证（Verified）
- 运行时 E2E（v0.14.1 重启后）：Documents → 分类器新审；Documents 再写（不同文件名、同理由）→ 缓存命中（同目录共享保留）；Downloads（同理由跨目录）→ **重新分类**（跨目录 bug 消除）。74 项 smoke 全过（新增 4）。探针无残留。

## [0.14.0] — 2026-09-11

### 新增（Added）
- **`scripts/audit.mjs` 判断历史复盘 / 回归哨兵**。扫描 `~/.dsh/auto-mode/decisions.jsonl`：事件分布、审批 outcome 构成、**矛盾对检测**（同 session 同 tool：`pre-execute-allow` 之后 ≤60s 出现 `decision rejected`——即 0.13.0 缓存 bug 的特征签名，真实历史 08-22→09-11 检出 **17 对**，全部是用户明确要求的合法操作被二次分类误否决）。`--fail-on-pairs` 存在矛盾对即 exit 1（CI/cron 告警）。

### 变更（Changed，审计可追溯）
- `pre-execute-deny` 事件补 **命令头部 / 目标路径**（原只记匹配的 pattern——`credentials`×18、`.env`×7 等命中无法事后判断是否误伤）。
- approval 路径 `decision` 事件记录 **`callId`**（可与其 pre-execute 记录精确 join，不再靠时间窗近似）。
- 工作区内提权放行事件改为 **`workspace in-tree escalation`**，不再误标为 `curated allowPath`（行为不变，审计语义修正）。
- **分类器不可用提示区分「配置问题 vs 瞬时问题」**（`classifyFailureCategory`）：未配路由 / `UNSUPPORTED_REASONING_EFFORT`（如 Ollama 模型元数据缺 efforts 列表——不传 effort 也会在 adapter 层失败）→ 指引修复 `classifier.provider/model` 或模型元数据；429/5xx/超时 → 保持「稍后重试」。
- README(en/zh)：日志字段、audit 用法段（替换过期的 `auto-mode-review.mjs` 引用）、allowPath 事件语义。

## [0.13.0] — 2026-09-11

### 修复（Fixed）
- **approval 路径缓存签名与 pre-execute 门一致（消除二次分类）**。复现：同一动作先被门放行（`pre-execute-allow`），约 2 秒后被 approval 路径拒绝（`decision outcome:rejected`）——「先放行、后否决」矛盾对。根因：`VerdictCache.sig` 在门侧用**命令原文**签名、在 approval 侧用**escalation reason 文本**签名（`approval/request` payload 刻意不携带参数）→ key 恒不等 → 缓存 100% miss → 信息更少的第二次分类覆盖信息更全的第一次。修复：`restoreToolCallArgs()` 按 **`callId`** 从会话恢复精确的 tool-call 参数 → 两侧同签名 → 提权调用命中门的裁决；恢复的命令原文同时传入 approval 分类器（`PromptInput.command`）与 deny 频带检查。
- **bash 写命令目标提取支持 `~` 展开与 `trash` 包装脚本**。`bashDests` 对 `~/bin/trash ~/.agents/skills/see-image` 之类恒为 `[]` → `allowPaths`（含 `~/.agents`）与 approval 桥接对这些调用整体失效。修复：全部提取 token 统一 `~`/`$HOME` 展开；`trash`（**可恢复**删除——freedesktop 回收站）从良性工具表移入写命令表，返回其位置参数（须全部落在 `allowPaths` 内，否则整体回退分类器）。不可恢复删除（`rm`/`shred`/`unlink`）仍不在白名单。spec 曾建议的「未识别命令出现绝对路径即提取」通用放宽被**明确否决**（包装脚本内部可 `curl | sh`——allowPath 信任边界击穿）。
- README(en/zh) 安全边界与裁决缓存段同步。

## 上次发布（Previous release）

**0.12.0（2026-09-10）**：显式 dsh peer 范围声明（`>=0.1.0-rc.6 <0.2.0`）、README 兼容性版本矩阵。（0.11.x 及更早见 spec 的 changelog。）
