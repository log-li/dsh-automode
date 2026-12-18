/**
 * dsh-automode — CC-style auto mode for DeepSeek Harness (v0.6.0).
 *
 * Merges dsh-auto-mode v0.4.1 (deterministic bands, pre-execute gate,
 * robust parser, circuit breaker, verdict cache) with Nuo-cl/dsh-auto-mode
 * (native preset integration, three-state decision, system-prompt shadowing,
 * /auto command) and pi-automode ($defaults, two-stage classifier,
 * allowInsideWorkingDirectory).
 *
 * Two enforcement points:
 *   1. tools/pre-execute gate — ALL tools, first defense
 *   2. approval/request waterfall — triggered approvals, second defense
 */
import type { Context } from '@deepseek-ai/cordis';
import '@deepseek-ai/dsh-commands';
declare module '@deepseek-ai/cordis' {
    interface Events {
        'permission-presets/catalog-changed'(): void;
    }
}
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Session } from '@deepseek-ai/dsh-session';
import { Config } from './config.js';
export declare const name = "dsh-automode";
export { Config };
export declare const inject: string[];
/**
 * v0.15.3 (spec 2026-09-14): the standing agent guidance. The escalation half is
 * the lesson from a live end-of-day session — the model bare-ran a `git` write to
 * an allowlisted directory outside the workspace (`~/.agents`), the file sandbox
 * rejected it, and only the escalated retry was auto-granted. The instruction to
 * escalate on the FIRST attempt now lives in the standing prompt instead of only
 * in the README, so the model does not have to learn it by hitting the error.
 */
export declare const ALLOWLIST_SENTENCE: string;
/**
 * v0.18.0 (issue #4): the deletion policy is now enforced deterministically in
 * the pre-execute gate, so the model has to know the allowed replacement
 * BEFORE it hits the wall. Kept next to the allowlist sentence because both are
 * standing auto-mode guidance rather than per-call denials.
 */
export declare const DELETION_SENTENCE: string;
export declare function isAuto(ctx: Context, session: Session): boolean;
/** v0.14.3: probe a (possibly removed) void setter off a namespace module. */
export declare function probeSetter(module: unknown, name: string): ((...args: unknown[]) => void) | undefined;
export declare function writeAutoMode(ctx: Context, agent: Agent): void;
export declare function apply(ctx: Context, rawConfig: unknown): void;
