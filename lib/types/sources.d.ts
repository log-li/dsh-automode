/**
 * Producer-owned message source for everything this plugin injects.
 *
 * DSH session format v4 retired the catch-all `{ kind: 'plugin', plugin: '…' }`
 * source: v4 admission rejects it outright (`format v4 message requires a
 * producer-owned source kind`) across every durable message slot, including
 * `agent/inbox/spliced` — the event `agent.inject()` writes. Each producer now
 * declares its own kind, so this plugin declares `plugin:auto-mode`.
 *
 * See spec §版本支持声明 → 「注入消息的来源标识」.
 */
declare module '@deepseek-ai/dsh-llm/types' {
    interface MessageSourceMap {
        'plugin:auto-mode': {
            kind: 'plugin:auto-mode';
        };
    }
}
/** The one source every auto-mode injection carries. */
export declare const AUTO_MODE_SOURCE: {
    readonly kind: "plugin:auto-mode";
};
/** Retired catch-all kind: v4 refuses durable messages that still use it. */
export declare const RETIRED_PLUGIN_KIND = "plugin";
