import { RemoteResult, TypertRemoteContribution } from "@deepseek-ai/dsh-typert-protocol";
declare function validReleaseDate(value: unknown): value is string;
type Comparison<T> = {
    in?: T[];
    eq?: T;
    gt?: T;
    gte?: T;
    lt?: T;
    lte?: T;
};
interface PricingCondition {
    all?: PricingCondition[];
    any?: PricingCondition[];
    utc_days?: Comparison<string>;
    utc_hours?: Comparison<string>;
    date?: Comparison<string>;
}
interface PriceMultiplier {
    when: PricingCondition;
    factor: number;
}
declare const PROVIDER_ID = "dsh-opencode-go";
declare const DISPLAY_NAME = "DSH OpenCode Go";
declare const FREE_PROVIDER_ID = "dsh-opencode-free";
declare const FREE_DISPLAY_NAME = "DSH OpenCode Free";
type ModelSource = "go" | "free";
declare const LEGAL_API_KEY: RegExp;
declare function isLegalApiKey(raw: string): boolean;
declare function modelSettingsKey(model: {
    id: string;
    source?: ModelSource;
}): string;
declare const SDK_PROVIDER_ID = "opencode-go";
declare const DEFAULT_BASE_URL = "https://opencode.ai/inference/go/v1";
declare const DEFAULT_FREE_BASE_URL = "https://opencode.ai/inference/v1";
declare function migrateGatewayBaseURL(baseURL: string): string;
declare function assertProxyURL(raw: string | undefined): string;
declare const USAGE_DISPLAY_MODES: readonly [
    "auto",
    "always",
    "off"
];
type UsageDisplayMode = typeof USAGE_DISPLAY_MODES[number];
declare const DEFAULT_USAGE_DISPLAY: UsageDisplayMode;
declare const USAGE_PILL_STYLES: readonly [
    "badge",
    "concentric",
    "fill",
    "bars",
    "rings"
];
type UsagePillStyle = typeof USAGE_PILL_STYLES[number];
declare const DEFAULT_USAGE_PILL_STYLE: UsagePillStyle;
declare const DEFAULT_USAGE_PILL_BORDER = true;
declare const DEFAULT_SHOW_MODEL_MULTIPLIER = true;
declare const DEFAULT_SHOW_SIDEBAR_QUOTA = true;
declare const LEGACY_USAGE_PILL_STYLE: "plain";
declare function resolveUsagePillAppearance(style: unknown, border: unknown, hasExplicitBorder?: boolean): {
    style: UsagePillStyle;
    border: boolean;
};
declare const OPENCODE_GO_THEMES: readonly [
    "native",
    "classic"
];
type OpencodeGoTheme = typeof OPENCODE_GO_THEMES[number];
declare const DEFAULT_OPENCODE_GO_THEME: OpencodeGoTheme;
declare const GO_PLANS: readonly [
    "go",
    "go-plus",
    "go-teams"
];
type GoPlan = typeof GO_PLANS[number];
declare const DEFAULT_GO_PLAN: GoPlan;
type GoMonthlyUsage = Record<GoPlan, number>;
type GoAccount = {
    id: string;
    name: string;
    apiKeyEnv: string;
    plan?: GoPlan;
    participateInSubagentPool?: boolean;
};
declare function accountPlanOf(account: Pick<GoAccount, "plan"> | undefined, fallback?: GoPlan): GoPlan;
declare const MAX_ACCOUNTS = 20;
declare const MAX_THINKING_BUDGET_TOKENS = 1000000;
declare const ACCOUNT_REF_PREFIX = "DSH_OPENCODE_GO_ACCOUNT_";
declare const DEFAULT_ACCOUNT_REF = "OPENCODE_API_KEY";
declare const ACCOUNT_REF_PATTERN: RegExp;
interface AccountSettings {
    apiKeyEnv?: string;
    accounts?: readonly GoAccount[] | null;
    autoSwitch?: boolean;
    autoAssignSubagents?: boolean;
    excludeDefaultFromSubagentPool?: boolean;
    goPlan?: GoPlan;
}
declare function accountRefOf(settings: AccountSettings): string;
declare function moveAccountFirst(accounts: readonly GoAccount[], ref: string): readonly GoAccount[];
declare function accountsOf(settings: AccountSettings): readonly GoAccount[];
declare function assertAccounts(accounts: readonly GoAccount[] | null | undefined, selectedRef?: string): void;
interface GoAccountSwitch {
    fromRef: string;
    toRef: string;
    reason: "quota" | "rate-limit" | "credential";
    at: number;
}
declare const SETTINGS_NAMESPACE = "llm-opencode-go";
declare const PROFILE_ENTRY_ID = "opencode-go";
interface OpencodeGoModelLimit {
    contextWindow?: number | null;
    maxTokens?: number | null;
    thinkingBudgets?: number[] | null;
}
type OpencodeGoModelLimits = Record<string, OpencodeGoModelLimit | null>;
declare const RETRY_MODES: readonly [
    "normal",
    "always"
];
type RetryMode = typeof RETRY_MODES[number];
declare const DEFAULT_RETRY_MODE: RetryMode;
declare const DEFAULT_RETRY_MAX_RETRIES = 5;
declare const DEFAULT_RETRY_INITIAL_DELAY_MS = 500;
declare const DEFAULT_RETRY_MAX_DELAY_MS = 30000;
declare const DEFAULT_RETRY_JITTER_RATIO = 0.1;
declare const DEFAULT_RETRYABLE_CODES: readonly [
    "EMPTY_RESPONSE",
    "RATE_LIMIT",
    "SERVER",
    "TIMEOUT",
    "TRANSPORT"
];
interface GoRetryBackoffConfig {
    initialDelayMs?: number;
    maxDelayMs?: number;
    jitterRatio?: number;
}
type GoRetryPolicyConfig = {
    mode: "normal";
    maxRetries?: number;
    retryableCodes?: string[];
    backoff?: GoRetryBackoffConfig;
} | {
    mode: "always";
    backoff?: GoRetryBackoffConfig;
};
declare function defaultGoRetryPolicy(): GoRetryPolicyConfig;
interface ResolvedGoRetryFields {
    mode: RetryMode;
    maxRetries: number;
    initialDelayMs: number;
    maxDelayMs: number;
    jitterRatio: number;
    retryableCodes: string[];
}
declare function resolveGoRetryFields(policy?: GoRetryPolicyConfig): ResolvedGoRetryFields;
declare function mergeGoRetryPolicy(base: GoRetryPolicyConfig | undefined, patch: {
    mode?: RetryMode;
    maxRetries?: number;
    maxDelayMs?: number;
    retryableCodes?: readonly string[];
}): GoRetryPolicyConfig;
interface OpencodeGoConfig {
    enabled: boolean;
    freeEnabled: boolean;
    sidebarEntry: boolean;
    usageDisplay: UsageDisplayMode;
    showSidebarQuota: boolean;
    showComposerQuota: boolean;
    showModelMultiplier: boolean;
    usagePillStyle: UsagePillStyle;
    usagePillBorder: boolean;
    appearanceTheme: OpencodeGoTheme;
    goPlan: GoPlan;
    modelVisibility?: Record<string, boolean>;
    apiKeyEnv: string;
    accounts?: GoAccount[] | null;
    autoSwitch?: boolean;
    autoAssignSubagents?: boolean;
    excludeDefaultFromSubagentPool?: boolean;
    baseURL: string;
    freeBaseURL: string;
    proxyURL: string;
    refreshMinutes: number;
    streamIdleTimeoutMs: number;
    requestPreparationTimeoutMs?: number;
    requestTimeoutMs?: number;
    retryPolicy?: GoRetryPolicyConfig;
    maxImages?: number | null;
    maxRequestImageBytes: number;
    requestImagePixelBudget: number;
    requestImageMaxBytes: number;
    modelLimits: OpencodeGoModelLimits;
}
type OpencodeGoSettings = Partial<OpencodeGoConfig>;
interface GoModel {
    id: string;
    source?: ModelSource;
    name?: string;
    contextWindow?: number;
    maxTokens?: number;
    reasoningBudget?: ThinkingBudgetRange;
    deprecated?: boolean;
    releaseDate?: string;
    inputModalities?: readonly InputModality[];
    price?: GoModelPrice;
    goMonthlyUsage?: GoMonthlyUsage;
    pricingMultipliers?: readonly PriceMultiplier[];
    configurationMissing?: boolean;
}
interface GoModelPrice {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    tiers?: readonly GoModelPriceTier[];
    multipliers?: boolean;
}
interface GoModelPriceTier {
    inputTokensAbove: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
}
interface ThinkingBudgetRange {
    min: number;
    max: number;
}
declare function parseGoMonthlyUsage(value: unknown): GoMonthlyUsage | undefined;
declare const INPUT_MODALITIES: readonly [
    "text",
    "image",
    "audio",
    "video",
    "pdf"
];
type InputModality = typeof INPUT_MODALITIES[number];
declare function normalizeInputModalities(value: unknown): readonly InputModality[] | undefined;
interface GoCatalogSourceStatus {
    readonly updatedAt?: number;
    readonly error?: string;
    readonly warning?: string;
}
interface GoModelCatalog {
    readonly models: readonly GoModel[];
    readonly stale: boolean;
    readonly error?: string;
    readonly sources?: {
        readonly go: GoCatalogSourceStatus;
        readonly free: GoCatalogSourceStatus;
    };
}
declare function isModelEnabled(model: Pick<GoModel, "id" | "source" | "deprecated" | "configurationMissing">, modelVisibility?: Readonly<Record<string, boolean>>): boolean;
declare function isNewModel(model: GoModel, now?: number): boolean;
declare function sortModels(models: readonly GoModel[], now?: number): GoModel[];
declare function parseGoModels(value: unknown): GoModel[];
declare function parseGoModelCatalog(value: unknown): GoModelCatalog;
interface ConnectionProbeInput {
    baseURL?: string;
    freeBaseURL?: string;
    proxyURL?: string;
    includeFree?: boolean;
}
interface ProbeEndpointResult {
    readonly ok: boolean;
    readonly url?: string;
    readonly status?: number;
    readonly latencyMs: number;
    readonly modelCount?: number;
    readonly error?: string;
}
interface ConnectionProbeResult {
    readonly go: ProbeEndpointResult;
    readonly free?: ProbeEndpointResult;
}
declare function parseConnectionProbeInput(value: unknown): ConnectionProbeInput;
declare function parseConnectionProbeResult(value: unknown): ConnectionProbeResult;
declare const modelsRemote: TypertRemoteContribution;
interface UsageWindow {
    status: "ok" | "rate-limited";
    percent: number;
    resetsAt: string;
}
interface GoUsage {
    source?: string;
    lastSwitch?: GoAccountSwitch;
    rolling: UsageWindow;
    weekly: UsageWindow;
    monthly: UsageWindow;
}
declare function parseAccountSwitch(value: unknown): GoAccountSwitch;
declare function parseGoUsage(value: unknown): GoUsage;
declare const usageRemote: TypertRemoteContribution;
type AccountCommand = {
    kind: "add";
    id: string;
    name: string;
    key: string;
    plan?: GoPlan;
} | {
    kind: "remove";
    ref: string;
} | {
    kind: "select";
    ref: string;
} | {
    kind: "rename";
    ref: string;
    name: string;
} | {
    kind: "replace-key";
    ref: string;
    key: string;
} | {
    kind: "move";
    ref: string;
    toIndex: number;
} | {
    kind: "auto-switch";
    value: boolean;
} | {
    kind: "set-auto-assign-subagents";
    value: boolean;
} | {
    kind: "set-exclude-default-from-subagent-pool";
    value: boolean;
} | {
    kind: "set-subagent-pool-participation";
    ref: string;
    value: boolean;
} | {
    kind: "set-plan";
    ref: string;
    plan: GoPlan;
};
declare function parseAccountCommand(value: unknown): AccountCommand;
interface SubagentPoolStatus {
    accounts: {
        ref: string;
        state: "configured" | "unavailable" | "unknown";
        duplicateOf?: string;
    }[];
    eligibleRefs: string[];
    configuredCount: number;
    ready: boolean;
    coolingRefs?: string[];
}
interface GoSessionAccount {
    ref: string;
    notice?: GoAccountSwitch;
}
declare const accountsRemote: TypertRemoteContribution;
type SettingsWriteResult = "applied" | "rejected" | "unknown";
type AnalyticsRange = "today" | "7d" | "30d" | "90d";
interface AnalyticsQuery {
    accountRef: string;
    range: AnalyticsRange;
    refresh?: boolean;
}
interface AnalyticsTotals {
    requests: string;
    inputTokens: string;
    outputTokens: string;
    cacheReadTokens: string;
    cacheWrite5mTokens: string;
    cacheWrite1hTokens: string;
    cacheWriteTokens: string;
    tokens: string;
    costMicroCents: string;
}
interface AnalyticsModelRow extends AnalyticsTotals {
    provider: string;
    model: string;
}
interface AnalyticsDayRow extends AnalyticsTotals {
    day: string;
}
interface AnalyticsReport {
    accountRef: string;
    source: string;
    generatedAt: number;
    period: AnalyticsRange;
    range: {
        from: number;
        to: number;
    };
    timeZone: "UTC";
    totals: AnalyticsTotals;
    byModel: AnalyticsModelRow[];
    byDay: AnalyticsDayRow[];
}
interface AnalyticsExport {
    filename: string;
    csv: string;
}
type AnalyticsFailureReason = "invalid-query" | "unknown-account" | "missing-credential" | "credential-unavailable" | "unsupported-gateway" | "invalid-proxy" | "permission-denied" | "upstream" | "network" | "timeout" | "invalid-response";
declare function parseAnalyticsQuery(value: unknown): AnalyticsQuery;
declare function parseAnalyticsReport(value: unknown): AnalyticsReport;
declare function parseAnalyticsExport(value: unknown): AnalyticsExport;
declare module "@deepseek-ai/dsh-typert-protocol" {
    interface TypertRemoteNamespaceMap {
        opencodeGoModels: {
            read(): Promise<RemoteResult<GoModelCatalog>>;
            probe(input: ConnectionProbeInput): Promise<RemoteResult<ConnectionProbeResult>>;
        };
    }
}
declare module "@deepseek-ai/dsh-typert-protocol" {
    interface RemoteErrorDetailsMap {
        "opencode-go/usage-unavailable": {
            readonly retryable: boolean;
            readonly retainPrevious: boolean;
            readonly missingCredential?: true;
            readonly source?: string;
            readonly lastSwitch?: GoAccountSwitch;
        };
    }
    interface TypertRemoteNamespaceMap {
        opencodeGoUsage: {
            read(): Promise<RemoteResult<GoUsage>>;
            readAccount(ref: string): Promise<RemoteResult<GoUsage>>;
        };
    }
}
declare module "@deepseek-ai/dsh-typert-protocol" {
    interface TypertRemoteNamespaceMap {
        opencodeGoAccounts: {
            execute(command: AccountCommand): Promise<RemoteResult<SettingsWriteResult>>;
            readSubagentPool(): Promise<RemoteResult<SubagentPoolStatus>>;
            readSession(sessionId: string): Promise<RemoteResult<GoSessionAccount>>;
            selectSession(sessionId: string, ref: string): Promise<RemoteResult<GoSessionAccount>>;
        };
    }
}
declare module "@deepseek-ai/dsh-typert-protocol" {
    interface RemoteErrorDetailsMap {
        "opencode-go/analytics-unavailable": {
            readonly reason: AnalyticsFailureReason;
            readonly retryable: boolean;
            readonly retainPrevious?: boolean;
            readonly source?: string;
        };
    }
    interface TypertRemoteNamespaceMap {
        opencodeGoAnalytics: {
            read(query: AnalyticsQuery, signal?: AbortSignal): Promise<RemoteResult<AnalyticsReport>>;
            exportCsv(query: AnalyticsQuery, signal?: AbortSignal): Promise<RemoteResult<AnalyticsExport>>;
        };
    }
}
declare const analyticsRemote: TypertRemoteContribution;
declare const goRemote: TypertRemoteContribution;
declare const DEFAULT_MAX_REQUEST_IMAGE_BYTES: number;
declare const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET: number;
declare const DEFAULT_REQUEST_IMAGE_MAX_BYTES: number;
export { ACCOUNT_REF_PATTERN, ACCOUNT_REF_PREFIX, DEFAULT_ACCOUNT_REF, DEFAULT_BASE_URL, DEFAULT_FREE_BASE_URL, DEFAULT_GO_PLAN, DEFAULT_MAX_REQUEST_IMAGE_BYTES, DEFAULT_OPENCODE_GO_THEME, DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, DEFAULT_RETRYABLE_CODES, DEFAULT_RETRY_INITIAL_DELAY_MS, DEFAULT_RETRY_JITTER_RATIO, DEFAULT_RETRY_MAX_DELAY_MS, DEFAULT_RETRY_MAX_RETRIES, DEFAULT_RETRY_MODE, DEFAULT_SHOW_MODEL_MULTIPLIER, DEFAULT_SHOW_SIDEBAR_QUOTA, DEFAULT_USAGE_DISPLAY, DEFAULT_USAGE_PILL_BORDER, DEFAULT_USAGE_PILL_STYLE, DISPLAY_NAME, FREE_DISPLAY_NAME, FREE_PROVIDER_ID, GO_PLANS, INPUT_MODALITIES, LEGACY_USAGE_PILL_STYLE, LEGAL_API_KEY, MAX_ACCOUNTS, MAX_THINKING_BUDGET_TOKENS, OPENCODE_GO_THEMES, PROFILE_ENTRY_ID, PROVIDER_ID, RETRY_MODES, SDK_PROVIDER_ID, SETTINGS_NAMESPACE, USAGE_DISPLAY_MODES, USAGE_PILL_STYLES, accountPlanOf, accountRefOf, accountsOf, accountsRemote, analyticsRemote, assertAccounts, assertProxyURL, defaultGoRetryPolicy, goRemote, isLegalApiKey, isModelEnabled, isNewModel, mergeGoRetryPolicy, migrateGatewayBaseURL, modelSettingsKey, modelsRemote, moveAccountFirst, normalizeInputModalities, parseAccountCommand, parseAccountSwitch, parseAnalyticsExport, parseAnalyticsQuery, parseAnalyticsReport, parseConnectionProbeInput, parseConnectionProbeResult, parseGoModelCatalog, parseGoModels, parseGoMonthlyUsage, parseGoUsage, resolveGoRetryFields, resolveUsagePillAppearance, sortModels, usageRemote, validReleaseDate };
export type { AccountCommand, AccountSettings, AnalyticsDayRow, AnalyticsExport, AnalyticsFailureReason, AnalyticsModelRow, AnalyticsQuery, AnalyticsRange, AnalyticsReport, AnalyticsTotals, ConnectionProbeInput, ConnectionProbeResult, GoAccount, GoAccountSwitch, GoCatalogSourceStatus, GoModel, GoModelCatalog, GoModelPrice, GoModelPriceTier, GoMonthlyUsage, GoPlan, GoRetryBackoffConfig, GoRetryPolicyConfig, GoSessionAccount, GoUsage, InputModality, ModelSource, OpencodeGoConfig, OpencodeGoModelLimit, OpencodeGoModelLimits, OpencodeGoSettings, OpencodeGoTheme, PriceMultiplier, ProbeEndpointResult, ResolvedGoRetryFields, RetryMode, SettingsWriteResult, SubagentPoolStatus, ThinkingBudgetRange, UsageDisplayMode, UsagePillStyle, UsageWindow };
