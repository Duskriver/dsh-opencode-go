import { Context } from "@deepseek-ai/cordis";
import { ConfigForm } from "@deepseek-ai/dsh-client-ui-settings/client";
import { OpencodeGoModelLimits, GoPlan, GoAccount, GoUsage, SubagentPoolStatus, OpencodeGoTheme, GoModel, GoModelCatalog, AccountCommand, SettingsWriteResult, ConnectionProbeInput, ConnectionProbeResult, AnalyticsQuery, AnalyticsReport, AnalyticsExport, OpencodeGoSettings } from "../shared/contracts.js";
import * as _deepseek_ai_dsh_client_store from "@deepseek-ai/dsh-client-store";
import { SnapshotStore } from "@deepseek-ai/dsh-client-store";
import { InjectFace } from "@deepseek-ai/dsh-client-ui-slots";
import "@deepseek-ai/dsh-typert-protocol";
declare const OPENCODE_GO_NS = "llm-opencode-go";
declare const IMMEDIATE_TEXT_FIELDS: readonly [
    "usageDisplay",
    "usagePillStyle",
    "usagePillBorder",
    "appearanceTheme",
    "goPlan",
    "showSidebarQuota",
    "showModelMultiplier",
    "freeEnabled"
];
type ImmediateTextField = typeof IMMEDIATE_TEXT_FIELDS[number];
declare const TEXT_FIELDS: readonly [
    "usageDisplay",
    "usagePillStyle",
    "usagePillBorder",
    "appearanceTheme",
    "goPlan",
    "showSidebarQuota",
    "showModelMultiplier",
    "freeEnabled",
    "baseURL",
    "freeBaseURL",
    "proxyURL",
    "refreshMinutes",
    "streamIdleTimeoutMs",
    "requestPreparationTimeoutMs",
    "requestTimeoutMs",
    "retryMode",
    "retryMaxRetries",
    "retryMaxDelayMs",
    "maxImages",
    "maxRequestImageBytes",
    "requestImagePixelBudget",
    "requestImageMaxBytes"
];
type TextField = typeof TEXT_FIELDS[number];
type ImmediateField = ImmediateTextField | "modelLimits";
declare const editableKeys: readonly [
    "usageDisplay",
    "usagePillStyle",
    "usagePillBorder",
    "appearanceTheme",
    "goPlan",
    "showSidebarQuota",
    "showModelMultiplier",
    "freeEnabled",
    "baseURL",
    "freeBaseURL",
    "proxyURL",
    "refreshMinutes",
    "streamIdleTimeoutMs",
    "requestPreparationTimeoutMs",
    "requestTimeoutMs",
    "retryMode",
    "retryMaxRetries",
    "retryMaxDelayMs",
    "maxImages",
    "maxRequestImageBytes",
    "requestImagePixelBudget",
    "requestImageMaxBytes",
    "modelLimits"
];
type EditableField = typeof editableKeys[number];
interface FieldState {
    text: string;
    overridden: boolean;
    invalid: boolean;
}
interface FormActions {
    edit(field: TextField, text: string): void;
    editModelLimits(value: OpencodeGoModelLimits): void;
    resetField(field: EditableField): void;
    save(): void;
    discard(): void;
}
type SettingsStatus = "loading" | "ready" | "unavailable";
interface FormShell {
    status: SettingsStatus;
    writable: boolean;
    dirty: boolean;
    invalid: boolean;
    saving: boolean;
    failed: boolean;
}
type OpencodeGoModels = {
    readonly status: "idle";
} | {
    readonly status: "loading";
} | {
    readonly status: "ready";
    readonly count: number;
    readonly preview: readonly string[];
    readonly entries: readonly GoModel[];
    readonly stale?: boolean;
    readonly message?: string;
    readonly refreshing?: boolean;
    readonly sources?: GoModelCatalog["sources"];
} | {
    readonly status: "failed";
    readonly message?: string;
    readonly sources?: GoModelCatalog["sources"];
};
type ExecuteAccountCommand = (command: AccountCommand) => Promise<SettingsWriteResult>;
interface GoAccountView extends GoAccount {
    configured?: boolean;
    writable?: boolean;
    usage?: GoUsage;
    updatedAt?: number;
    stale?: boolean;
    loading?: boolean;
    failed?: boolean;
    problem?: string;
}
interface GoAccountsState {
    entries: readonly GoAccountView[];
    activeRef: string;
    autoSwitch: boolean;
    autoAssignSubagents: boolean;
    excludeDefaultFromSubagentPool: boolean;
    subagentPool?: SubagentPoolStatus;
    busy: boolean;
    blocked: boolean;
    refreshing: boolean;
    failure?: "write" | "cleanup" | "remove" | "read";
}
interface GoAccountsActions {
    loadAccounts: () => void;
    addAccount: (name: string, key: string, plan?: GoPlan) => Promise<boolean>;
    resetAddition?: () => void;
    renameAccount: (ref: string, name: string) => Promise<boolean>;
    removeAccount: (ref: string) => Promise<boolean>;
    selectAccount: (ref: string) => Promise<boolean>;
    setAutoSwitch: (next: boolean) => Promise<boolean>;
    setAutoAssignSubagents?: (next: boolean) => Promise<boolean>;
    setExcludeDefaultFromSubagentPool?: (next: boolean) => Promise<boolean>;
    setSubagentPoolParticipation?: (ref: string, next: boolean) => Promise<boolean>;
    replaceAccountKey: (ref: string, key: string) => Promise<boolean>;
    moveAccount: (ref: string, toIndex: number) => Promise<boolean>;
    setAccountPlan?: (ref: string, plan: GoPlan) => Promise<boolean>;
}
interface OpencodeGoSectionState extends FormShell {
    accounts: GoAccountsState;
    enabled: boolean;
    sidebarEntry: boolean;
    sidebarEntryFailed: boolean;
    writeFailed?: ImmediateField;
    usageDisplay: FieldState;
    showSidebarQuota: FieldState;
    showModelMultiplier: FieldState;
    freeEnabled: FieldState;
    usagePillStyle: FieldState;
    usagePillBorder: FieldState;
    appearanceTheme: FieldState;
    goPlan: FieldState;
    appliedAppearanceTheme: OpencodeGoTheme;
    modelVisibility: Readonly<Record<string, boolean>>;
    pickerSaving: boolean;
    pickerFailed: boolean;
    enabledFailed: boolean;
    baseURL: FieldState;
    freeBaseURL: FieldState;
    proxyURL: FieldState;
    refreshMinutes: FieldState;
    streamIdleTimeoutMs: FieldState;
    requestPreparationTimeoutMs: FieldState;
    requestTimeoutMs: FieldState;
    retryMode: FieldState;
    retryMaxRetries: FieldState;
    retryMaxDelayMs: FieldState;
    maxImages: FieldState;
    maxRequestImageBytes: FieldState;
    requestImagePixelBudget: FieldState;
    requestImageMaxBytes: FieldState;
    models: OpencodeGoModels;
    modelLimits: Omit<FieldState, "text">;
    modelLimitDraft: OpencodeGoModelLimits;
}
interface OpencodeGoSectionFace extends FormActions, GoAccountsActions {
    hooks: {
        opencodeGo: SnapshotStore<OpencodeGoSectionState>;
    };
    loadModels(): void;
    setEnabled(next: boolean): void;
    setSidebarEntry(next: boolean): void;
    setModelEnabled(id: string | readonly string[], next: boolean): void;
}
declare const en: {
    accountsTitle: string;
    accountsRefresh: string;
    accountsBlocked: string;
    accountsEmpty: string;
    accountsWriteFailed: string;
    accountsReadFailed: string;
    accountsCleanupFailed: string;
    accountsRemoveKeyFailed: string;
    accountsStatusUnknown: string;
    accountDefault: string;
    accountDefaultTag: string;
    accountAdd: string;
    accountRename: string;
    accountReplaceKey: string;
    accountRemove: string;
    accountSetPrimary: string;
    accountKeyShow: string;
    accountKeyHide: string;
    accountRemoveHint: string;
    accountName: string;
    accountKeyHint: string;
    accountConfirm: string;
    accountRemoveConfirm: string;
    accountCancel: string;
    accountAutoSwitch: string;
    accountAutoSwitchHint: string;
    accountPoliciesFailover: string;
    accountPoliciesFailoverDesc: string;
    accountPoliciesSubagent: string;
    accountPoliciesSubagentDesc: string;
    failoverActiveHint: string;
    failoverInactiveHint: string;
    subagentAutoAssign: string;
    subagentAutoAssignHint: string;
    subagentActiveHint: string;
    subagentInactiveHint: string;
    subagentPoolInclude: string;
    subagentPoolQuickLabel: string;
    subagentPoolSelectAll: string;
    subagentPoolChipDuplicate: string;
    subagentPoolChipMissing: string;
    subagentPoolChipDefaultExcluded: string;
    subagentPoolExcludeDefault: string;
    subagentPoolDefaultExcluded: string;
    subagentPoolDuplicate: string;
    subagentPoolPanelTitle: string;
    subagentPoolCount: string;
    subagentPoolPending: string;
    subagentPoolReadOnly: string;
    subagentPoolNeedsAccounts: string;
    subagentPoolNeedsSelection: string;
    subagentPoolPaused: string;
    subagentPoolCooling: string;
    accountReorderHint: string;
    accountPreferredTag: string;
    accountSwitchAction: string;
    accountSwitchTitle: string;
    accountSwitchBack: string;
    accountSwitchHint: string;
    accountSwitchFailed: string;
    sidebarChooseAccount: string;
    sidebarSearchAccounts: string;
    sidebarNoMatchingAccounts: string;
    sidebarFollowingAccount: string;
    sidebarReturnToMain: string;
    accountSessionMain: string;
    sidebarAnalytics: string;
    sidebarQuotaSetupHint: string;
    sidebarQuotaConfigure: string;
    sidebarQuotaOpeningSettings: string;
    sidebarCredentialChecking: string;
    sidebarCredentialFailed: string;
    sidebarCredentialRetry: string;
    sidebarQuotaFloat: string;
    sidebarQuotaDock: string;
    sidebarQuotaCollapse: string;
    sidebarQuotaExpand: string;
    sidebarQuotaDragHandle: string;
    sidebarQuotaResizeHandle: string;
    settingsNavigationUnavailable: string;
    accountFallbackQuota: string;
    accountFallbackRateLimit: string;
    accountFallbackCredential: string;
    accountsSummary: string;
    accountsSummaryEmpty: string;
    accountsAvailability: string;
    accountsAvailabilityFailed: string;
    accountsDetails: string;
    accountsDetailsHide: string;
    accountRankBackup: string;
    accountManagePrimary: string;
    accountManageBackup: string;
    accountDragHandle: string;
    accountConfigureHint: string;
    usageResetMinutes: string;
    usageResetHours: string;
    usageResetDays: string;
    usageResetDue: string;
    usageResetUnknown: string;
    usageResetCompactMinutes: string;
    usageResetCompactHours: string;
    usageResetCompactDays: string;
    usageResetCompactDue: string;
    usageResetCompactUnknown: string;
    usageTitle: string;
    usageRollingCompact: string;
    usageRollingShort: string;
    usageWeekShort: string;
    usageMonthShort: string;
    usage_rolling: string;
    usage_weekly: string;
    usage_monthly: string;
    usageResets: string;
    usageLimited: string;
    usageLoading: string;
    usageUnavailable: string;
    usageStaleShort: string;
    usageFallbackShort: string;
    usageStaleHint: string;
    usageRefreshFailed: string;
    usageLastUpdated: string;
    usageRetry: string;
    usageRefresh: string;
    usageRefreshing: string;
    analyticsOpen: string;
    analyticsTitle: string;
    analyticsSubtitle: string;
    analyticsClose: string;
    analyticsRange: string;
    analyticsRangeToday: string;
    analyticsRange7d: string;
    analyticsRange30d: string;
    analyticsRange90d: string;
    analyticsAccount: string;
    analyticsNoAccounts: string;
    analyticsRefresh: string;
    analyticsRetry: string;
    analyticsLoading: string;
    analyticsEmpty: string;
    analyticsFailed: string;
    analyticsRefreshed: string;
    analyticsRefreshing: string;
    analyticsStale: string;
    analyticsRequests: string;
    analyticsTokens: string;
    analyticsSpend: string;
    analyticsCacheHit: string;
    analyticsInput: string;
    analyticsOutput: string;
    analyticsCacheRead: string;
    analyticsCacheWrite: string;
    analyticsDailyAverage: string;
    analyticsModels: string;
    analyticsActiveDays: string;
    analyticsPerDay: string;
    analyticsByDay: string;
    analyticsTrendHint: string;
    analyticsTokensMode: string;
    analyticsRequestsMode: string;
    analyticsSpendMode: string;
    analyticsLegendHint: string;
    analyticsChartHelp: string;
    analyticsSelectDay: string;
    analyticsByModel: string;
    analyticsRankingHint: string;
    analyticsDetails: string;
    analyticsModel: string;
    analyticsShare: string;
    analyticsAllModels: string;
    analyticsFewerModels: string;
    analyticsExport: string;
    analyticsExporting: string;
    analyticsExported: string;
    analyticsExportFailed: string;
    analyticsPermission: string;
    analyticsCredentials: string;
    analyticsUnsupported: string;
    analyticsInvalid: string;
    analyticsQuota: string;
    analyticsQuotaFailed: string;
    analyticsAmountHint: string;
    analyticsLagHint: string;
    analyticsExportHint: string;
    analyticsKicker: string;
    nav: string;
    modelsEntryOpen: string;
    modelsEntryHint: string;
    modelsEntryUnavailable: string;
    title: string;
    titleLabel: string;
    intro: string;
    starProject: string;
    starProjectTitle: string;
    enabledLabel: string;
    enabledHint: string;
    enabledOff: string;
    enabledFailed: string;
    keyLabel: string;
    keyConfigured: string;
    keyMissing: string;
    modelsLabel: string;
    modelSourcesLabel: string;
    modelsGoTab: string;
    modelsFreeTab: string;
    modelsGoSource: string;
    modelsFreeSource: string;
    modelsRefresh: string;
    modelsBatchMenu: string;
    modelsBatchMenuLabel: string;
    modelsEnableAll: string;
    modelsDisableAll: string;
    modelsLoading: string;
    modelsFailed: string;
    modelsStale: string;
    modelsSourceFailed: string;
    modelsSourceCurrent: string;
    modelsSourceNeverFetched: string;
    modelsSourceUpdated: string;
    modelsRefreshing: string;
    modelsRefreshingShort: string;
    modelsEmpty: string;
    modelsFreeDisabledTitle: string;
    modelsFreeDisabledBody: string;
    modelsFreeEnableAction: string;
    modelsBatchEnabled: string;
    modelsBatchDisabled: string;
    modelsBatchUndo: string;
    modelsBatchDismiss: string;
    limitsLabel: string;
    limitsFilterLabel: string;
    limitsFilterPlaceholder: string;
    limitsSummary: string;
    limitsModel: string;
    limitsContext: string;
    limitsOutput: string;
    thinkingBudgets: string;
    thinkingBudgetsHint: string;
    thinkingBudgetAddLabel: string;
    thinkingBudgetAdd: string;
    thinkingBudgetRemove: string;
    thinkingBudgetQuickLabel: string;
    capacityDefault: string;
    capacityDefaultCapped: string;
    capacityMissing: string;
    capacitySaved: string;
    modalityLabel: string;
    modalityText: string;
    modalityImage: string;
    modalityAudio: string;
    modalityVideo: string;
    modalityPdf: string;
    modalityUnknown: string;
    modalityUpstreamHint: string;
    priceLabel: string;
    priceInput: string;
    priceOutput: string;
    priceCacheRead: string;
    priceCacheWrite: string;
    priceTier: string;
    priceFree: string;
    priceMultiplier: string;
    priceUnpublished: string;
    goPlanLabel: string;
    goPlanHint: string;
    goPlan_go: string;
    "goPlan_go-plus": string;
    "goPlan_go-teams": string;
    quotaEstimateLabel: string;
    quotaPlanCap: string;
    quotaRequestCount: string;
    quotaPeakDoubleNote: string;
    quotaPeakFactorNote: string;
    quotaBasisNote: string;
    quotaBasisNote_chat: string;
    quotaBasisNote_agent: string;
    quotaProfileLabel: string;
    quotaProfile_chat: string;
    quotaProfile_coding: string;
    quotaProfile_agent: string;
    quotaPlanPreviewLabel: string;
    quotaPillRemainingCalls: string;
    quotaPillModelLimited: string;
    quotaBottleneck_rolling: string;
    quotaBottleneck_weekly: string;
    quotaBottleneck_monthly: string;
    quotaPillPeakBadge: string;
    quotaPillPeakTitle: string;
    quotaPillOffPeakBadge: string;
    quotaPillOffPeakTitle: string;
    modelMultiplierFreeBadge: string;
    modelMultiplierFreeTitle: string;
    modelMultiplierTooltip: string;
    modelMultiplierPeakActiveNote: string;
    modelMultiplierPeakScheduleNote: string;
    modelMultiplierDateChangeNote: string;
    modelMultiplierTierNote: string;
    modelMultiplierAria: string;
    visibilityHint: string;
    modelVisibleLabel: string;
    configurationMissing: string;
    configurationMissingHint: string;
    pickerFailed: string;
    deprecatedBadge: string;
    deprecatedHint: string;
    newHint: string;
    newBadge: string;
    releaseSource: string;
    modelDetails: string;
    filterLabel: string;
    filterAll: string;
    filterEnabled: string;
    filterDisabled: string;
    filterNew: string;
    filterCustom: string;
    filterDeprecated: string;
    modelsFilterSortBtn: string;
    modelsFilterSortLabel: string;
    modelsMoreFiltersHeading: string;
    modelsResetFilterSort: string;
    modelSortLabel: string;
    modelSortDefault: string;
    modelSortMultiplier: string;
    modelSortContext: string;
    modelSortRelease: string;
    modelSortShort_multiplier: string;
    modelSortShort_context: string;
    modelSortShort_release: string;
    limitsResetModel: string;
    limitsResetAll: string;
    limitsNoMatches: string;
    limitsContextLabel: string;
    limitsOutputLabel: string;
    advancedResetAll: string;
    advancedLabel: string;
    groupFree: string;
    freeEnabledLabel: string;
    freeEnabledSummary: string;
    freeEnabledHint: string;
    sidebarEntryLabel: string;
    sidebarEntrySummary: string;
    sidebarEntryFailed: string;
    immediateWriteFailed: string;
    advancedSaveHint: string;
    settingsTabsLabel: string;
    settingsTabOverview: string;
    settingsTabModels: string;
    settingsTabAppearance: string;
    settingsTabAdvanced: string;
    usageAppearanceLabel: string;
    usageAppearanceReset: string;
    appearanceGroupTheme: string;
    appearanceGroupComposer: string;
    appearanceGroupWorkspace: string;
    appearanceThemeLabel: string;
    appearanceThemeHint: string;
    appearanceTheme_native: string;
    appearanceTheme_classic: string;
    appearanceThemeTag_native: string;
    appearanceThemeTag_classic: string;
    appearanceSandboxTitle: string;
    appearanceSandboxNormal: string;
    appearanceSandboxAlert: string;
    appearanceSandboxAccount: string;
    usageDisplayOffNote: string;
    usagePillLegendConcentric: string;
    usagePillLegendRings: string;
    showSidebarQuotaLabel: string;
    showSidebarQuotaSummary: string;
    showSidebarQuotaHint: string;
    showModelMultiplierLabel: string;
    showModelMultiplierSummary: string;
    showModelMultiplierHint: string;
    usagePillStyleLabel: string;
    usagePillStylePreviewHint: string;
    usagePillStyle_badge: string;
    usagePillStyle_concentric: string;
    usagePillStyle_fill: string;
    usagePillStyle_bars: string;
    usagePillStyle_rings: string;
    usagePillBorderLabel: string;
    usagePillBorderSummary: string;
    groupConnection: string;
    groupCacheTimeouts: string;
    groupRetryPolicy: string;
    groupImages: string;
    usageDisplayLabel: string;
    usageDisplaySummary: string;
    usageDisplayHint: string;
    usageDisplay_auto: string;
    usageDisplay_always: string;
    usageDisplay_off: string;
    freeBaseURLLabel: string;
    freeBaseURLHint: string;
    baseURLLabel: string;
    baseURLHint: string;
    proxyURLLabel: string;
    proxyURLHint: string;
    proxyURLInvalid: string;
    refreshMinutesLabel: string;
    refreshMinutesHint: string;
    streamIdleTimeoutMsLabel: string;
    streamIdleTimeoutMsHint: string;
    requestPreparationTimeoutMsLabel: string;
    requestPreparationTimeoutMsHint: string;
    requestTimeoutMsLabel: string;
    requestTimeoutMsHint: string;
    retryModeLabel: string;
    retryModeHint: string;
    retryMode_normal: string;
    retryMode_always: string;
    retryMaxRetriesLabel: string;
    retryMaxRetriesHint: string;
    retryMaxDelayMsLabel: string;
    retryMaxDelayMsHint: string;
    maxImagesLabel: string;
    maxImagesHint: string;
    maxRequestImageBytesLabel: string;
    maxRequestImageBytesHint: string;
    requestImagePixelBudgetLabel: string;
    requestImagePixelBudgetHint: string;
    requestImageMaxBytesLabel: string;
    requestImageMaxBytesHint: string;
    overridden: string;
    tabIssue: string;
    tabUnsaved: string;
    reset: string;
    invalidValue: string;
    invalidUrlDetail: string;
    invalidIntRangeDetail: string;
    invalidIntMinDetail: string;
    invalidNumberRangeDetail: string;
    invalidRetryMaxDelayDetail: string;
    advancedDefaultValue: string;
    advancedDefaultEmpty: string;
    advancedResetField: string;
    advancedUnitApprox: string;
    advancedUnitSeconds: string;
    advancedUnitMinutes: string;
    advancedUnitHours: string;
    advancedUnitDays: string;
    probeConnection: string;
    probeTesting: string;
    probeHint: string;
    probeGoLabel: string;
    probeFreeLabel: string;
    probeOk: string;
    probeFailed: string;
    save: string;
    discard: string;
    saving: string;
    savedFailed: string;
    readOnly: string;
    settingsLoading: string;
    unavailable: string;
    navLabel: string;
    pageStatusOn: string;
    pageStatusOff: string;
    pageTitle: string;
    pageSubtitle: string;
    pageTabsLabel: string;
    tabOverview: string;
    tabUsage: string;
    tabAccounts: string;
    tabModels: string;
    tabAppearance: string;
    tabAdvanced: string;
    tabAbout: string;
    pageLoading: string;
    pageUnavailable: string;
    pageCrashTitle: string;
    pageCrashHint: string;
    pageRetry: string;
    openFullPage: string;
    pageDataNote: string;
    overviewTodayRequests: string;
    overviewTodayTokens: string;
    overviewCacheHitRate: string;
    overviewTodaySpend: string;
    overviewRequestsFoot: string;
    overviewTokensFoot: string;
    overviewCacheFoot: string;
    overviewSpendFoot: string;
    overviewCurrentAccount: string;
    overviewSwitchAccount: string;
    overviewManageAccounts: string;
    overviewOpenUsage: string;
    overviewProviderStatus: string;
    overviewWorkspaceTitle: string;
    overviewWorkspaceModels: string;
    overviewWorkspaceModelsCount: string;
    overviewWorkspaceTheme: string;
    overviewOpenModels: string;
    overviewOpenAppearance: string;
    overviewOnboardTitle: string;
    overviewOnboardSub: string;
    overviewOnboardStep1: string;
    overviewOnboardStep2: string;
    overviewOnboardStep3: string;
    overviewOnboardCta: string;
    overviewRecent: string;
    overviewRecentSub: string;
    overviewRecentPeak: string;
    overviewRecentReadout: string;
    overviewRecentSelectHint: string;
    overviewDetails: string;
    overviewFallbackOrder: string;
    overviewQuickLinks: string;
    overviewNoReport: string;
    overviewLoading: string;
    analyticsUnavailable: string;
    accountsPageHint: string;
    modelsPageHint: string;
    aboutTitle: string;
    aboutVersion: string;
    aboutPackage: string;
    aboutHost: string;
    aboutEntry: string;
    aboutBuild: string;
    aboutDiagnostics: string;
    aboutCopyDiagnostics: string;
    aboutCopiedDiagnostics: string;
    aboutCopyFailed: string;
    aboutExportHint: string;
    aboutRepo: string;
    aboutDocs: string;
    aboutReleases: string;
    aboutOk: string;
    aboutOff: string;
    aboutNa: string;
    aboutHistory: string;
    aboutLastRefresh: string;
    aboutEntryValue: string;
    aboutEntryHidden: string;
};
type OpencodeGoKey = keyof typeof en;
type SectionTranslate = (key: keyof typeof en, params?: Record<string, unknown>) => string;
interface OpencodeGoSectionInjected extends OpencodeGoSectionFace {
    t: SectionTranslate;
    getLocale?: () => string;
    openPage?: () => void;
    probeConnection?: (input: ConnectionProbeInput) => Promise<ConnectionProbeResult>;
}
type OpencodeGoSectionProps = Partial<InjectFace<OpencodeGoSectionInjected>>;
declare const PAGE_TABS: readonly [
    "overview",
    "usage",
    "accounts",
    "models",
    "appearance",
    "advanced",
    "about"
];
type PageTab = typeof PAGE_TABS[number];
interface PageReaders {
    analyticsReady?: _deepseek_ai_dsh_client_store.SnapshotStore<boolean>;
    readUsage?: (force?: boolean) => Promise<GoUsage>;
    readAccountUsage?: (ref: string, force?: boolean) => Promise<GoUsage>;
    readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>;
    exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>;
}
interface SharedModelCatalog {
    readonly store: SnapshotStore<readonly GoModel[] | null>;
    publish(catalog: GoModelCatalog, endpointKey: string): void;
    ensureLoaded(endpointKey: string, ttlMs?: number): Promise<readonly GoModel[] | null>;
    syncEndpoint(endpointKey: string): void;
}
type SidebarQuotaPlacementMode = "docked" | "floating";
interface SidebarQuotaPoint {
    x: number;
    y: number;
}
interface SidebarQuotaStoredPlacement {
    mode: SidebarQuotaPlacementMode;
    x?: number;
    y?: number;
    width?: number;
    collapsed?: boolean;
}
interface SidebarQuotaPlacementSnapshot extends SidebarQuotaStoredPlacement {
    overlayReady: boolean;
    focusToken: number;
    anchor?: SidebarQuotaPoint;
}
interface SidebarQuotaPlacement {
    getSnapshot(): SidebarQuotaPlacementSnapshot;
    subscribe(listener: () => void): () => void;
    setMode(mode: SidebarQuotaPlacementMode, anchor?: SidebarQuotaPoint): void;
    setPosition(point: SidebarQuotaPoint): void;
    setGeometry(point: SidebarQuotaPoint, size: {
        width?: number;
    }): void;
    setCollapsed(collapsed: boolean): void;
    setOverlayReady(ready: boolean): void;
}
declare function createSidebarQuotaPlacement(storage?: Pick<Storage, "getItem" | "setItem">, initial?: SidebarQuotaStoredPlacement): SidebarQuotaPlacement;
type SidebarCredentialReader = (refs: readonly string[]) => Promise<Readonly<Record<string, {
    configured?: boolean;
} | undefined>>>;
declare module "@deepseek-ai/dsh-client-ui-slots" {
    interface SlotMap {
        "main": {
            kind: "keyed";
            scope: "root";
        };
        "sidebar.panellist": {
            kind: "list";
            scope: "root";
            owner: {
                size: number;
                active: boolean;
            };
        };
        "settings.section.icon": {
            kind: "list";
            scope: "root";
            owner: {
                size?: number;
            };
        };
        "shell.overlay": {
            kind: "list";
            scope: "root";
        };
        "settings.models.provider-card": {
            kind: "keyed";
            scope: "root";
            owner: {
                provider: {
                    provider: string;
                    displayName: string;
                    settingsNs: string;
                };
                configured: boolean;
                keyConfigured: boolean;
            };
        };
    }
}
declare const PAGE_PANEL_ID = "opencode-go";
declare const PAGE_SIDEBAR_ORDER = 2;
declare function setPageTab(tab: PageTab, accountRef?: string): void;
declare module "@deepseek-ai/dsh-client-ui-slots" {
    interface SlotMap {
        "sidebar.footer.action": {
            kind: "list";
            scope: "root";
            owner: {
                wide: boolean;
            };
        };
    }
    interface LocaleNamespaceMap {
        "settings.opencode-go": keyof typeof en;
    }
}
declare const inject: string[];
declare function apply(ctx: Context): void;
declare function accountCommands(ctx: Context, poolReader?: (read: Context["remote"]["opencodeGoAccounts"]["readSubagentPool"] | undefined) => void): ExecuteAccountCommand;
declare function registerUsagePill(ctx: Context, settings: ConfigForm<OpencodeGoSettings>, selectAccount?: (ref: string) => Promise<boolean>, readers?: PageReaders, openPage?: (tab?: PageTab, accountRef?: string) => void | boolean, canOpenPage?: () => boolean, readModels?: () => Promise<GoModelCatalog>, catalog?: SharedModelCatalog, describeCredentials?: SidebarCredentialReader, openSettings?: () => Promise<boolean>, placement?: ReturnType<typeof createSidebarQuotaPlacement>): void;
export { OPENCODE_GO_NS, OpencodeGoSettings, PAGE_PANEL_ID, PAGE_SIDEBAR_ORDER, accountCommands, apply, inject, registerUsagePill, setPageTab };
export type { OpencodeGoKey, OpencodeGoSectionProps, OpencodeGoSectionState, PageTab };
