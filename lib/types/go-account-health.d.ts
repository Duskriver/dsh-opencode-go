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
    private readonly rejections;
    private roster;
    constructor(source?: 'go' | 'free');
    reconcile(settings: AccountSettings): void;
    version(ref: string): number;
    private pruneVersions;
    forget(ref: string, credentialChanged?: boolean): void;
    publish(ref: string, version: number, result: {
        key: string;
    } | 'unavailable' | 'unknown'): void;
    private fingerprint;
    noteAttemptKey(ref: string, version: number, fingerprint: string): void;
    credentialState(ref: string): CredentialState['state'];
    isCurrent(ref: string, version: number): boolean;
    pool(settings: AccountSettings): SubagentPoolStatus;
    /** Explicit primaries keep their slot, even if they share a key with an earlier row. */
    fallbackRefs(settings: AccountSettings, preferred: string): string[];
    cooldown(ref: string, gateway: string, now?: number, fingerprint?: string | undefined): GoCooldown | undefined;
    remember(ref: string, version: number, gateway: string, ttlMs: number, reason: GoCooldown['reason']): void;
}
export {};
