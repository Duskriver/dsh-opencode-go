/** Serialized account commands, primary selection and official quota reads. */
import { type SettingsWriteResult, type GoAccountSwitch, type GoSessionAccount, type AccountCommand, type GoUsage } from './contracts.ts';
import { type CredentialProvider } from '@deepseek-ai/dsh-credentials';
import type { GoAccountSettlement } from './adapter.ts';
import { GoAccountHealth, type GoCooldown } from './go-account-health.ts';
import { type OpencodeGoConfig } from './config.ts';
import type { Context } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { ProxyTransport } from './transport.ts';
export interface AccountSettingsWriter {
    describe(): readonly {
        ns: string;
        revision: number;
        value: unknown;
    }[];
    mutate(ns: string, ops: readonly {
        op: 'set';
        path: string[];
        value: unknown;
    }[], expectedRevision?: number): Promise<unknown>;
}
/** Locate the profile entry that owns this mount's account metadata. */
export declare function accountSettingsRow(settings: AccountSettingsWriter): {
    ns: string;
    revision: number;
    value: unknown;
} | undefined;
export interface AttemptOutcome {
    failure?: {
        code: string;
    };
    emitted: boolean;
    totalTokens: number;
    aborted: boolean;
    hasNext: boolean;
}
/** Switching accounts must never replay output, charged work or model permission failures. */
export declare function accountFallback(outcome: AttemptOutcome): GoAccountSwitch['reason'] | undefined;
/** Default key cooldown (5 minutes) for quota exhaustion and rejected credentials. */
export declare const REJECTED_KEY_TTL_MS: number;
/** Default key cooldown (15 seconds) for transient HTTP 429 rate limits without a Retry-After header. */
export declare const DEFAULT_RATE_LIMIT_KEY_TTL_MS = 15000;
/** Minimum key cooldown for transient HTTP 429 rate limits. */
export declare const MIN_RATE_LIMIT_KEY_TTL_MS = 1000;
/** Only credential, rate and quota failures cool down a key; PERMISSION_DENIED is model-scoped. */
export declare function isGatewayKeyRejection(failure: {
    code: string;
}): boolean;
/**
 * Compute how long a gateway-rejected key should be cooled down before being
 * retried. Credential and quota rejections use the 5-minute window; transient
 * `RATE_LIMIT` failures honor `providerRetryAfterMs` (defaulting to 15s, bounded
 * to `[1s, 5m]`).
 */
export declare function gatewayKeyRejectionTtlMs(failure: {
    code: string;
    providerRetryAfterMs?: number;
}): number | undefined;
type AccountCredentials = Pick<CredentialProvider, 'describe' | 'resolve' | 'set' | 'unset'>;
type AccountSource = 'default' | 'manual' | 'subagent-pool';
export interface GoSessionRoute {
    ref?: string;
    revision: number;
    source?: AccountSource;
    primaryRemoved?: boolean;
    /** Pool cooldowns observed by the synchronous binding, for dispatch fallback. */
    cooldowns?: readonly {
        ref: string;
        cooldown: GoCooldown;
    }[];
}
/** Profile changes are serialized. Request selections belong to the individual session. */
export declare class GoAccountManager {
    private readonly config;
    private readonly logger;
    private readonly health;
    private connection;
    private queue;
    private generation;
    private signature;
    private credentialGeneration;
    private settingsGeneration;
    private latestSeq;
    private notice;
    private sessionRevision;
    private readonly sessions;
    private lastAssignedId;
    constructor(config: () => OpencodeGoConfig, logger: {
        warn(message: string): void;
    }, health?: GoAccountHealth);
    connect(settings: AccountSettingsWriter, credentials: AccountCredentials): () => void;
    private enqueue;
    private read;
    private write;
    execute(raw: AccountCommand): Promise<SettingsWriteResult>;
    /**
     * Write one or more profile fields on the same serialized lane as account
     * commands. Used by native surfaces that manage settings the Web UI owns in
     * its own form (model visibility, auto-switch, ...).
     */
    updateProfile(patch: Record<string, unknown>): Promise<SettingsWriteResult>;
    private publishCredential;
    private executeCommand;
    /**
     * The Host announces every revision of this profile entry, including edits
     * made outside this manager (forms, native config, `A -> C -> A` round
     * trips). Counting them keeps `capture()` free of `settings.describe()`,
     * which deep-clones every namespace, on request and usage-poll hot paths.
     */
    settingsChanged(): void;
    /** A freshness fence prevents an old request from overriding a later user choice. */
    capture(): number;
    credentialChanged(): void;
    lastSwitch(): GoAccountSwitch | undefined;
    subagentPool(): import("./contracts.ts").SubagentPoolStatus;
    /**
     * Bind a verified local subagent model step in one synchronous section. The
     * whole pool is re-scanned at dispatch, so a cooldown that starts or ends
     * between the proposed step and this call cannot leak the excluded default
     * account. With no healthy candidate nothing is written: the next legal
     * model step retries from the pool after the cooldown.
     */
    bindSubagentSession(sessionId: string, config?: OpencodeGoConfig): GoSessionRoute;
    /** Whether this session already has a committed route source. */
    isSessionBound(sessionId: string): boolean;
    isSessionCurrent(sessionId: string, revision: number): boolean;
    sessionAccount(sessionId: string, config?: OpencodeGoConfig): GoSessionAccount & {
        revision: number;
    };
    /** Give a pending dispatch a revision without pinning the default
     * account before settlement or creating state from UI reads. */
    captureSession(sessionId: string, config?: OpencodeGoConfig, lockDefault?: boolean): GoSessionRoute & {
        ref: string;
    };
    selectSession(sessionId: string, ref: string): GoSessionAccount;
    removeSession(sessionId: string): void;
    settle(event: GoAccountSettlement): void;
}
/** The browser sends commands; the host owns credentials and metadata writes. */
export declare class GoAccountsService extends TypertRemoteService {
    private readonly options;
    constructor(ctx: Context, options: {
        manager: GoAccountManager;
    });
    execute(command: AccountCommand): Promise<SettingsWriteResult>;
    readSubagentPool(): import("./contracts.ts").SubagentPoolStatus;
    readSession(sessionId: string): GoSessionAccount;
    selectSession(sessionId: string, ref: string): GoSessionAccount;
    private requireOwner;
}
interface UsageOptions {
    baseURL: () => string;
    proxyURL?: () => string;
    transport?: ProxyTransport;
    resolveApiKey: (ref?: string) => Promise<string | undefined>;
    activeRef?: () => string;
    accountRefs?: () => readonly string[];
    lastSwitch?: () => GoAccountSwitch | undefined;
}
/** Account statistics are fetched on the Host; credentials never enter the browser. */
export declare class GoUsageService extends TypertRemoteService {
    private readonly options;
    private readonly identities;
    private readonly pending;
    private readonly transport;
    constructor(ctx: Context, options: UsageOptions);
    read(): Promise<GoUsage>;
    readAccount(ref: string): Promise<GoUsage>;
    private readRef;
    private fetchUsage;
}
export {};
