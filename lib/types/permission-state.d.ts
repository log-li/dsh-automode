/**
 * Durable permission facts for one session.
 *
 * The permissions state lives in the durable `permissions` session projection —
 * the same fold the core `dsh-permission-presets` service reads through
 * `current()`. Reading it through `ctx.sessionProjections.stateOf` keeps the
 * plugin's permission facts on one supported host path.
 *
 * Because this plugin renders the current policy into every turn's system
 * prompt (`approval:policy` context), a failed read would land inside
 * `systemPrompt.assemble()` during `agent/pre-step`; a missing projection
 * registry therefore degrades to `{}` instead of throwing.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';
import type { ApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
/** One session's durable permission facts. A missing key was never recorded. */
export interface PermissionSnapshot {
    /** Last selected preset (`permission/preset`), else `null`. */
    preset?: string | null;
    /** Last set sandbox mode (`sandbox/mode`), else `null`. */
    sandbox?: string | null;
    /** Last set approval policy (`approval/policy`), else `null`. */
    approval?: ApprovalPolicy | null;
}
/**
 * Read one session's durable permission facts from the `permissions` session
 * projection.
 *
 * @param ctx - plugin context carrying the `sessionProjections` registry.
 * @param session - session whose permission facts are read.
 * @returns the recorded preset/sandbox/approval; `{}` when the projection is absent.
 */
export declare function permissionSnapshot(ctx: Context, session: Session): PermissionSnapshot;
/** Which session supplied the auto-mode identity for a gate decision. */
export interface AutoModeCoverage {
    /** Whether the pre-execute gate must run for this session. */
    readonly covered: boolean;
    /**
     * `self` = the session's own preset; `ancestor` = inherited; `none` = covered by
     * neither; `unresolved` = a delegated session whose ancestry cannot be walked
     * (parent not resident / store unavailable / depth exhausted) — same decision as
     * `none`, but recorded in the audit trail instead of failing silently.
     */
    readonly via: 'self' | 'ancestor' | 'none' | 'unresolved';
    /** The ancestor session whose preset covered this one (`via === 'ancestor'`). */
    readonly ancestorSessionId?: string;
}
/**
 * Whether this session is governed by auto mode — directly or through a parent.
 *
 * A subagent/teammate session is created with its OWN permission projection;
 * the host only propagates its built-in `auto` / `danger-full-access`
 * identities into children, so a third-party preset like `auto-mode` never
 * reaches them (and their approval policy is pinned to `never`). Without the
 * ancestry walk the gate silently no-ops for every spawned agent — the gap
 * reported in issue #4.
 *
 * Only DELEGATION lineage counts: `header.parentSession` is shared with forked
 * sessions ("seed lineage"), and a fork is a copy of a conversation the user
 * reopens under their own chosen preset — enforcing auto mode on it because its
 * source session was in auto mode would override that choice. The host marks
 * delegations with `origin: 'subagent'` and a positive `delegationDepth`;
 * anything else is treated as not delegated.
 *
 * Failure direction: an unresolvable ancestor chain means "not covered", i.e.
 * the historical behaviour. That keeps unrelated sessions untouched instead of
 * enforcing on a session whose lineage cannot be established.
 */
export declare function autoModeCoverage(ctx: Context, session: Session): AutoModeCoverage;
