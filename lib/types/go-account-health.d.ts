import { type AccountSettings, type GoAccountSwitch, type SubagentPoolStatus } from './contracts.ts';
type CredentialState = {
    state: 'configured';
    fingerprint: string;
} | {
    state: 'unavailable' | 'unknown';
};
export type GoCooldown = {
    until: number;
    reason: GoAccountSwitch['reason'];
};
export declare function credentialFingerprint(key: string): string;
export declare function accountGateway(config: {
    baseURL: string;
    freeBaseURL: string;
}, source?: 'go' | 'free'): string;
/** Mount-local credential and cooldown state. Free uses a separate instance. */
export declare class GoAccountHealth {
    private readonly source;
    private epoch;
    private readonly versions;
    private readonly credentials;
    private readonly attemptedKeys;
    /** Go cooldowns keyed by credential fingerprint, shared by every ref using that key. */
    private readonly rejections;
    /** Fallback cooldowns for a ref whose key fingerprint is not known yet. */
    private readonly unboundRejections;
    private roster;
    constructor(source?: 'go' | 'free');
    reconcile(settings: AccountSettings): void;
    version(ref: string): number;
    private pruneVersions;
    /** Fence an older credential read without discarding the last verified state. */
    invalidate(ref: string): void;
    /** Drop one ref's cooldown binding; a key shared with other accounts keeps its cooldown. */
    forget(ref: string, credentialChanged?: boolean): void;
    /** Remove a fingerprint's cooldown once no tracked ref still points at it. */
    private release;
    publish(ref: string, version: number, result: {
        key: string;
    } | 'unavailable' | 'unknown'): void;
    private fingerprint;
    /** Move fallback cooldowns onto the fingerprint once the key becomes known. */
    private adopt;
    noteAttemptKey(ref: string, version: number, fingerprint: string): void;
    credentialState(ref: string): CredentialState['state'];
    isCurrent(ref: string, version: number): boolean;
    pool(settings: AccountSettings): SubagentPoolStatus;
    /** Explicit primaries keep their slot, even if they share a key with an earlier row. */
    fallbackRefs(settings: AccountSettings, preferred: string): string[];
    cooldown(ref: string, gateway: string, now?: number, fingerprint?: string | undefined): GoCooldown | undefined;
    remember(ref: string, version: number, gateway: string, ttlMs: number, reason: GoCooldown['reason']): void;
    private pruneExpired;
}
export {};
