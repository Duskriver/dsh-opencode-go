import { Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { ModelSource, PriceMultiplier, OpencodeGoConfig, GoModel, AccountSettings, SubagentPoolStatus, GoAccountSwitch } from "./shared/contracts.js";
export { DEFAULT_BASE_URL, DEFAULT_FREE_BASE_URL, DISPLAY_NAME, FREE_DISPLAY_NAME, FREE_PROVIDER_ID, PROVIDER_ID, assertProxyURL } from "./shared/contracts.js";
import { SessionId } from "@deepseek-ai/dsh-api-remotes/client";
import { LlmDiscoveredModel, LlmAdapter, ImageAttachmentAccess, GenerateOptions, ResolvedRetryPolicy, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from "@deepseek-ai/dsh-llm";
import { ImageRequestTarget, AttachmentStore, ImageAttachmentRef } from "@deepseek-ai/dsh-attachment";
import Anthropic from "@anthropic-ai/sdk";
import { ResponseCreateParamsStreaming } from "openai/resources/responses/responses.js";
import OpenAI from "openai";
import "@deepseek-ai/dsh-typert-protocol";
interface InstrumentOptions {
    description?: string;
    unit?: string;
}
interface HistogramOptions extends InstrumentOptions {
    boundaries?: readonly number[];
}
interface TelemetryCounter {
    add(value: number, attributes?: SpanAttributes): void;
}
interface TelemetryUpDownCounter {
    add(value: number, attributes?: SpanAttributes): void;
}
interface TelemetryHistogram {
    record(value: number, attributes?: SpanAttributes, context?: TelemetryContext): void;
}
interface TelemetryMetrics {
    counter(name: string, options?: InstrumentOptions): TelemetryCounter;
    upDownCounter(name: string, options?: InstrumentOptions): TelemetryUpDownCounter;
    histogram(name: string, options?: HistogramOptions): TelemetryHistogram;
}
type AttributeValue = string | number | boolean | readonly string[] | readonly number[] | readonly boolean[];
interface SpanAttributes {
    [name: string]: AttributeValue | undefined;
}
type TelemetryCarrier = Record<string, string>;
interface TelemetryPropagation {
    inject(context: TelemetryContext): TelemetryCarrier | undefined;
    extract(carrier: TelemetryCarrier | undefined): TelemetryContext;
}
interface SpanLink {
    context: TelemetryContext;
    attributes?: SpanAttributes;
}
interface SpanOptions {
    name: string;
    attributes?: SpanAttributes;
    links?: readonly SpanLink[];
}
type SpanStatus = {
    status: "ok";
} | {
    status: "error";
    error?: {
        name: string;
        message: string;
    };
};
interface TelemetryContext {
    readonly metrics?: TelemetryMetrics;
    readonly propagation?: TelemetryPropagation;
    startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T>;
}
interface TelemetrySpan extends TelemetryContext {
    addLink(link: SpanLink): void;
    addEvent(name: string, attributes?: SpanAttributes): void;
    setAttributes(attributes: SpanAttributes): void;
    setStatus(status: SpanStatus): void;
}
interface AzureEndpointOptions extends StreamOptions {
    azureApiVersion?: string;
    azureResourceName?: string;
    azureBaseUrl?: string;
    azureDeploymentName?: string;
}
interface AzureOpenAIResponsesOptions extends AzureEndpointOptions {
    reasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    toolChoice?: ResponseCreateParamsStreaming["tool_choice"];
    reasoningSummary?: "auto" | "detailed" | "concise" | null;
}
type BedrockThinkingDisplay = "summarized" | "omitted";
interface BedrockOptions extends StreamOptions {
    region?: string;
    profile?: string;
    toolChoice?: "auto" | "any" | "none" | {
        type: "tool";
        name: string;
    };
    reasoning?: ThinkingLevel;
    thinkingBudgets?: ThinkingBudgets;
    interleavedThinking?: boolean;
    thinkingDisplay?: BedrockThinkingDisplay;
    requestMetadata?: Record<string, string>;
    bearerToken?: string;
}
type GoogleApiThinkingLevel = "THINKING_LEVEL_UNSPECIFIED" | "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";
interface GoogleOptions extends StreamOptions {
    toolChoice?: "auto" | "none" | "any";
    thinking?: {
        enabled: boolean;
        budgetTokens?: number;
        level?: GoogleApiThinkingLevel;
    };
}
interface GoogleVertexOptions extends StreamOptions {
    toolChoice?: "auto" | "none" | "any";
    thinking?: {
        enabled: boolean;
        budgetTokens?: number;
        level?: GoogleApiThinkingLevel;
    };
    project?: string;
    location?: string;
}
type MistralReasoningEffort = "none" | "low" | "medium" | "high" | "max";
interface MistralOptions extends StreamOptions {
    toolChoice?: "auto" | "none" | "any" | "required" | {
        type: "function";
        function: {
            name: string;
        };
    };
    promptMode?: "reasoning";
    reasoningEffort?: MistralReasoningEffort;
}
interface OpenAICodexResponsesOptions extends StreamOptions {
    reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    reasoningSummary?: "auto" | "concise" | "detailed" | "off" | "on" | null;
    serviceTier?: ResponseCreateParamsStreaming["service_tier"];
    textVerbosity?: "low" | "medium" | "high";
    toolChoice?: "auto" | "none" | "required";
}
interface OpenAICompletionsOptions extends StreamOptions {
    toolChoice?: OpenAI.Chat.Completions.ChatCompletionToolChoiceOption;
    reasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    thinkingBudgets?: ThinkingBudgets;
}
interface OpenAIResponsesOptions extends StreamOptions {
    reasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    reasoningSummary?: "auto" | "detailed" | "concise" | null;
    serviceTier?: ResponseCreateParamsStreaming["service_tier"];
    toolChoice?: ResponseCreateParamsStreaming["tool_choice"];
}
interface PiMessagesOptions extends StreamOptions {
    reasoning?: ThinkingLevel;
    toolChoice?: "auto" | "none" | "required" | {
        type: "function";
        function: {
            name: string;
        };
    };
    debug?: boolean;
}
type TypeBoxStatic<S> = S extends {
    readonly "~kind": infer K;
} ? KindStatic<S, K> : S extends {
    readonly "~unsafe": infer T;
} ? T : unknown;
interface Primitives {
    String: string;
    Number: number;
    Integer: number;
    Boolean: boolean;
    Null: null;
    Unknown: unknown;
    Any: any;
}
type KindStatic<S, K> = K extends keyof Primitives ? Primitives[K] : K extends "Literal" ? S extends {
    readonly const: infer V;
} ? V : unknown : K extends "Array" ? S extends {
    readonly items: infer I;
} ? Static<I>[] : unknown : K extends "Object" ? S extends {
    readonly properties: infer P;
} ? ObjectStatic<P> : unknown : K extends "Union" ? S extends {
    readonly anyOf: readonly (infer B)[];
} ? Static<B> : unknown : K extends "Record" ? S extends {
    readonly patternProperties: infer P;
} ? Record<RecordKey<keyof P>, Static<P[keyof P]>> : unknown : unknown;
type Optional = {
    readonly "~optional": true;
};
type Readonly$1 = {
    readonly "~readonly": true;
};
type ObjectStatic<P> = keyof P extends never ? object : Simplify<{
    -readonly [K in keyof P as P[K] extends Optional | Readonly$1 ? never : K]: Static<P[K]>;
} & {
    -readonly [K in keyof P as P[K] extends Optional ? (P[K] extends Readonly$1 ? never : K) : never]?: Static<P[K]>;
} & {
    readonly [K in keyof P as P[K] extends Readonly$1 ? (P[K] extends Optional ? never : K) : never]: Static<P[K]>;
} & {
    readonly [K in keyof P as P[K] extends Optional ? (P[K] extends Readonly$1 ? K : never) : never]?: Static<P[K]>;
}>;
type Simplify<T> = {
    [K in keyof T]: T[K];
} & {};
type RecordKey<Pattern> = Pattern extends "^-?(?:0|[1-9][0-9]*)$" | "^-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$" ? number : string;
declare const STATIC: unique symbol;
type Schema<T = unknown> = {
    readonly [keyword: string]: unknown;
} & {
    readonly [STATIC]?: T;
};
type Static<S> = S extends {
    readonly "~kind": unknown;
} | {
    readonly "~unsafe": unknown;
} ? TypeBoxStatic<S> : S extends {
    readonly [STATIC]?: infer T;
} ? unknown extends T ? unknown : T : unknown;
declare const OpenAICompletionsCompatSchema: Schema<{
    supportsStore?: boolean | undefined;
    supportsDeveloperRole?: boolean | undefined;
    supportsReasoningEffort?: boolean | undefined;
    supportsUsageInStreaming?: boolean | undefined;
    supportsFinishReason?: boolean | undefined;
    maxTokensField?: "max_completion_tokens" | "max_tokens" | undefined;
    requiresToolResultName?: boolean | undefined;
    requiresAssistantAfterToolResult?: boolean | undefined;
    requiresThinkingAsText?: boolean | undefined;
    requiresReasoningContentOnAssistantMessages?: boolean | undefined;
    thinkingFormat?: "ant-ling" | "baseten" | "chat-template" | "deepseek" | "openai" | "openrouter" | "qwen" | "qwen-chat-template" | "string-thinking" | "together" | "zai" | undefined;
    chatTemplateKwargs?: Record<string, string | number | boolean | {
        $var: "thinking.budget" | "thinking.effort" | "thinking.enabled";
        omitWhenOff?: boolean | undefined;
    } | null> | undefined;
    chatTemplateArgs?: Record<string, string | number | boolean | {
        $var: "thinking.budget" | "thinking.effort" | "thinking.enabled";
        omitWhenOff?: boolean | undefined;
    } | null> | undefined;
    openRouterRouting?: {
        allow_fallbacks?: boolean | undefined;
        require_parameters?: boolean | undefined;
        data_collection?: "allow" | "deny" | undefined;
        zdr?: boolean | undefined;
        enforce_distillable_text?: boolean | undefined;
        order?: string[] | undefined;
        only?: string[] | undefined;
        ignore?: string[] | undefined;
        quantizations?: string[] | undefined;
        sort?: string | {
            by?: string | undefined;
            partition?: string | null | undefined;
        } | undefined;
        max_price?: {
            prompt?: string | number | undefined;
            completion?: string | number | undefined;
            image?: string | number | undefined;
            audio?: string | number | undefined;
            request?: string | number | undefined;
        } | undefined;
        preferred_min_throughput?: number | {
            p50?: number | undefined;
            p75?: number | undefined;
            p90?: number | undefined;
            p99?: number | undefined;
        } | undefined;
        preferred_max_latency?: number | {
            p50?: number | undefined;
            p75?: number | undefined;
            p90?: number | undefined;
            p99?: number | undefined;
        } | undefined;
    } | undefined;
    vercelGatewayRouting?: {
        only?: string[] | undefined;
        order?: string[] | undefined;
    } | undefined;
    zaiToolStream?: boolean | undefined;
    thinkingTokenBudgetField?: "thinking_budget" | "thinking_budget_tokens" | "thinking_token_budget" | undefined;
    supportsThinkingTokenBudget?: boolean | undefined;
    supportsOpenAIGrammarTools?: boolean | undefined;
    supportsMidConvoSystemMessages?: boolean | undefined;
    supportsMidConvoToolAdditions?: boolean | undefined;
    supportsStrictMode?: boolean | undefined;
    cacheControlFormat?: "anthropic" | undefined;
    sendSessionAffinityHeaders?: boolean | undefined;
    sessionAffinityFormat?: "openai" | "openai-nosession" | "openrouter" | undefined;
    supportsLongCacheRetention?: boolean | undefined;
    vllmPriority?: number | undefined;
}>;
declare const OpenAIResponsesCompatSchema: Schema<{
    supportsDeveloperRole?: boolean | undefined;
    supportsMidConvoSystemMessages?: boolean | undefined;
    sessionAffinityFormat?: "openai" | "openai-nosession" | "openrouter" | undefined;
    supportsLongCacheRetention?: boolean | undefined;
    supportsStrictMode?: boolean | undefined;
    supportsOpenAIGrammarTools?: boolean | undefined;
    supportsAdditionalTools?: boolean | undefined;
    supportsToolSearch?: boolean | undefined;
    supportsExplicitPromptCacheMode?: boolean | undefined;
    supportsMidConvoEffort?: boolean | undefined;
    supportsMaxOutputTokens?: boolean | undefined;
}>;
declare const AnthropicMessagesCompatSchema: Schema<{
    supportsEagerToolInputStreaming?: boolean | undefined;
    supportsLongCacheRetention?: boolean | undefined;
    sendSessionAffinityHeaders?: boolean | undefined;
    sessionAffinityFormat?: "openrouter" | undefined;
    supportsCacheControlOnTools?: boolean | undefined;
    supportsTemperature?: boolean | undefined;
    forceAdaptiveThinking?: boolean | undefined;
    allowEmptySignature?: boolean | undefined;
    supportsStrictTools?: boolean | undefined;
    supportsMidConvoEffort?: boolean | undefined;
    supportsMidConvoSystemMessages?: boolean | undefined;
    supportsMidConvoToolChanges?: boolean | undefined;
    allowedFallbackModels?: {
        provider: string;
        model: string;
        cost: {
            input: number;
            output: number;
            cacheRead: number;
            cacheWrite: number;
            tiers?: {
                input: number;
                output: number;
                cacheRead: number;
                cacheWrite: number;
                inputTokensAbove: number;
            }[] | undefined;
        };
    }[] | undefined;
}>;
declare const BedrockCompatSchema: Schema<{
    supportsStrictMode?: boolean | undefined;
}>;
declare const MistralConversationsCompatSchema: Schema<{
    supportsMidConvoSystemMessages?: boolean | undefined;
}>;
declare const SystemOneCompatSchema: Schema<{
    imageInput?: "assets" | "images" | "state-image-urls" | undefined;
    sendImageOptInHeader?: boolean | undefined;
}>;
interface OpenAICompletionsCompat extends Static<typeof OpenAICompletionsCompatSchema> {
}
interface OpenAIResponsesCompat extends Static<typeof OpenAIResponsesCompatSchema> {
}
interface AnthropicMessagesCompat extends Static<typeof AnthropicMessagesCompatSchema> {
}
interface BedrockCompat extends Static<typeof BedrockCompatSchema> {
}
interface MistralConversationsCompat extends Static<typeof MistralConversationsCompatSchema> {
}
interface SystemOneCompat extends Static<typeof SystemOneCompatSchema> {
}
declare const ThinkingLevelSchema: Schema<"high" | "low" | "max" | "medium" | "minimal" | "xhigh">;
declare const ModelThinkingLevelSchema: Schema<"high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh">;
declare const ModelInputModalitySchema: Schema<"image" | "text">;
declare const CacheRetentionSchema: Schema<"long" | "none" | "short">;
declare const ThinkingLevelMapSchema: Schema<{
    off?: string | null | undefined;
    minimal?: string | null | undefined;
    low?: string | null | undefined;
    medium?: string | null | undefined;
    high?: string | null | undefined;
    xhigh?: string | null | undefined;
    max?: string | null | undefined;
}>;
declare const ModelPromptCacheSchema: Schema<{
    short?: number | undefined;
    long?: number | undefined;
}>;
declare const ModelCostSchema: Schema<{
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    tiers?: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        inputTokensAbove: number;
    }[] | undefined;
}>;
declare const ModelInputLimitsSchema: Schema<{
    maxRequestBytes?: number | undefined;
    images?: {
        resize?: {
            maxWidth?: number | undefined;
            maxHeight?: number | undefined;
            maxBytes?: number | undefined;
            jpegQuality?: number | undefined;
        } | undefined;
        maxPerMessage?: number | undefined;
        maxPerRequest?: number | undefined;
    } | undefined;
}>;
type ThinkingLevel = Static<typeof ThinkingLevelSchema>;
type ModelThinkingLevel = Static<typeof ModelThinkingLevelSchema>;
type ThinkingLevelMap = Static<typeof ThinkingLevelMapSchema>;
type ModelInputModality = Static<typeof ModelInputModalitySchema>;
type CacheRetention = Static<typeof CacheRetentionSchema>;
type ModelPromptCache = Static<typeof ModelPromptCacheSchema>;
type ModelCost = Static<typeof ModelCostSchema>;
type ModelInputLimits = Static<typeof ModelInputLimitsSchema>;
interface DiagnosticErrorInfo {
    name?: string;
    message: string;
    stack?: string;
    code?: string | number;
}
interface AssistantMessageDiagnostic {
    type: string;
    timestamp: number;
    error?: DiagnosticErrorInfo;
    details?: JsonObject;
}
declare class EventStream<T, R = T> implements AsyncIterable<T> {
    private queue;
    private waiting;
    protected done: boolean;
    private finalResultPromise;
    private resolveFinalResult;
    private isComplete;
    private extractResult;
    constructor(isComplete: (event: T) => boolean, extractResult: (event: T) => R);
    push(event: T): void;
    end(result?: R): void;
    [Symbol.asyncIterator](): AsyncIterator<T>;
    result(): Promise<R>;
}
declare class AssistantMessageEventStream extends EventStream<AssistantMessageEvent, AssistantMessage> {
    #private;
    constructor();
    push(event: AssistantMessageEvent): void;
    end(result?: AssistantMessage): void;
}
interface ModelAuth {
    apiKey?: string;
    headers?: ProviderHeaders;
    baseUrl?: string;
}
interface ApiKeyCredential {
    type: "api_key";
    key?: string;
    env?: ProviderEnv;
}
interface OAuthCredentials {
    refresh: string;
    access: string;
    expires: number;
    [key: string]: unknown;
}
interface OAuthCredential extends OAuthCredentials {
    type: "oauth";
}
type Credential = ApiKeyCredential | OAuthCredential;
interface AuthContext {
    env(name: string): Promise<string | undefined>;
    fileExists(path: string): Promise<boolean>;
}
interface AuthResult {
    auth: ModelAuth;
    env?: ProviderEnv;
    source?: string;
}
interface AuthCheck {
    source?: string;
    type: "api_key" | "oauth";
}
type AuthPrompt = {
    signal?: AbortSignal;
} & ({
    type: "text";
    message: string;
    placeholder?: string;
} | {
    type: "secret";
    message: string;
    placeholder?: string;
} | {
    type: "select";
    message: string;
    options: readonly {
        id: string;
        label: string;
        description?: string;
    }[];
} | {
    type: "manual_code";
    message: string;
    placeholder?: string;
});
interface AuthInfoLink {
    url: string;
    label?: string;
}
type AuthEvent = {
    type: "info";
    message: string;
    links?: readonly AuthInfoLink[];
} | {
    type: "auth_url";
    url: string;
    instructions?: string;
} | {
    type: "device_code";
    userCode: string;
    verificationUri: string;
    openBrowserOnConfirm?: boolean;
    copyCodeOnConfirm?: boolean;
    intervalSeconds?: number;
    expiresInSeconds?: number;
} | {
    type: "progress";
    message: string;
};
interface AuthInteraction {
    signal?: AbortSignal;
    prompt(prompt: AuthPrompt): Promise<string>;
    notify(event: AuthEvent): void;
}
type ProviderAuthInteraction = AuthInteraction & {
    signal: AbortSignal;
};
interface ApiKeyAuth {
    name: string;
    login?(interaction: ProviderAuthInteraction): Promise<ApiKeyCredential>;
    check?(input: {
        ctx: AuthContext;
        credential?: ApiKeyCredential;
        signal: AbortSignal;
    }): Promise<AuthCheck | undefined>;
    resolve(input: {
        ctx: AuthContext;
        credential?: ApiKeyCredential;
        signal: AbortSignal;
    }): Promise<AuthResult | undefined>;
}
interface LoginOptions {
    getDeviceId?: () => string;
    agentName?: string;
}
interface OAuthAuth {
    name: string;
    isSubscription?: boolean;
    loginLabel?: string;
    login(interaction: ProviderAuthInteraction, options?: LoginOptions): Promise<OAuthCredential>;
    refresh(credential: OAuthCredential, signal: AbortSignal): Promise<OAuthCredential>;
    toAuth(credential: OAuthCredential): Promise<ModelAuth>;
}
interface ProviderAuth {
    apiKey?: ApiKeyAuth;
    oauth?: OAuthAuth;
}
interface ModelsStoreEntry {
    models: readonly AnyModel[];
    lastModified?: number;
    checkedAt?: number;
    etag?: string;
}
interface ModelsPublication {
    persist?: ModelsStoreEntry | null;
    update?: () => void;
}
interface RefreshModelsContext {
    credential?: Credential;
    stored?: Readonly<ModelsStoreEntry>;
    publish(publication: ModelsPublication): Promise<boolean>;
    allowNetwork: boolean;
    force?: boolean;
    signal: AbortSignal;
    baseUrl?: string;
}
type ProviderModel<TApi extends Api> = Model$1<TApi> | ImageModel<ImageApi> | ClassifierModel<ClassifierApi>;
interface Provider<TApi extends Api = Api> {
    readonly id: string;
    readonly name: string;
    readonly baseUrl?: string;
    readonly headers?: ProviderHeaders;
    readonly auth: ProviderAuth;
    getModels(): readonly Model$1<TApi>[];
    getAllModels?(): readonly ProviderModel<TApi>[];
    refreshModels?(context: RefreshModelsContext): Promise<void>;
    filterModels?(models: readonly Model$1<TApi>[], credential: Credential | undefined): readonly Model$1<TApi>[];
    filterAllModels?(models: readonly ProviderModel<TApi>[], credential: Credential | undefined): readonly ProviderModel<TApi>[];
    stream<T extends TApi>(model: Model$1<T>, context: TranscriptContext, options?: ApiStreamOptions<T>): AssistantMessageEventStream;
    streamSimple(model: Model$1<TApi>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream;
    fetchDeferred?(model: Model$1<TApi>, handle: DeferredHandle, options?: DeferredFetchOptions): AssistantMessageEventStream;
    cancelDeferred?(model: Model$1<TApi>, handle: DeferredHandle, options?: DeferredCancelOptions): Promise<void>;
    generateImages?(model: ImageModel<ImageApi>, context: ImagesContext, options?: ImagesOptions): Promise<AssistantImages>;
    classify?(model: ClassifierModel<ClassifierApi>, context: ClassifierContext, options?: ClassifierOptions): Promise<ClassifierResult>;
}
type UserAgentMode = "short" | "detailed" | {
    custom: string;
};
interface ClientAttribution {
    name: string;
    url: string;
    categories?: string[];
}
interface ClientIdentity {
    userAgent?: UserAgentMode;
    attribution?: ClientAttribution | null;
    version?: string;
}
type KnownApi = "openai-completions" | "mistral-conversations" | "openai-responses" | "azure-openai-responses" | "openai-codex-responses" | "anthropic-messages" | "bedrock-converse-stream" | "google-generative-ai" | "google-vertex" | "pi-messages";
type Api = KnownApi | (string & {});
type KnownImageApi = "openrouter-images";
type ImageApi = KnownImageApi | (string & {});
type KnownClassifierApi = "typesafe-system-one" | "cloudflare-workers-ai-system-one" | "llama-cpp-classify" | "openai-decisions";
type ClassifierApi = KnownClassifierApi | (string & {});
type KnownProvider = "amazon-bedrock" | "ant-ling" | "anthropic" | "google" | "google-vertex" | "openai" | "azure" | "openai-codex" | "radius" | "typesafe" | "nvidia" | "deepseek" | "github-copilot" | "xai" | "groq" | "cerebras" | "openrouter" | "vercel-ai-gateway" | "zai" | "zai-coding-cn" | "mistral" | "minimax" | "minimax-cn" | "moonshotai" | "moonshotai-cn" | "huggingface" | "fireworks" | "together" | "baseten" | "opencode" | "opencode-go" | "kimi-coding" | "meta" | "cloudflare-workers-ai" | "cloudflare-ai-gateway" | "qwen-token-plan" | "qwen-token-plan-cn" | "qwen-token-plan-individual" | "xiaomi" | "xiaomi-token-plan-cn" | "xiaomi-token-plan-ams" | "xiaomi-token-plan-sgp";
type ProviderId = KnownProvider | string;
type ToolChoice = "auto" | "none";
type SamplingParams = Record<string, unknown>;
type SamplingParamsByThinkingLevel = Partial<Record<ModelThinkingLevel, SamplingParams>>;
interface ThinkingBudgets {
    minimal?: number;
    low?: number;
    medium?: number;
    high?: number;
}
type Transport = "sse" | "websocket" | "websocket-cached" | "auto";
type ProviderEnv = Record<string, string>;
type ProviderHeaders = Record<string, string | null>;
type FetchFunction = typeof globalThis.fetch;
interface ProviderResponse {
    status: number;
    headers: Record<string, string>;
}
interface ProviderRequestOptions<TModel = Model$1<Api>> {
    signal?: AbortSignal;
    telemetry?: TelemetrySpan;
    apiKey?: string;
    fetch?: FetchFunction;
    env?: ProviderEnv;
    onPayload?: (payload: unknown, model: TModel) => unknown | undefined | Promise<unknown | undefined>;
    onResponse?: (response: ProviderResponse, model: TModel) => void | Promise<void>;
    headers?: ProviderHeaders;
    identity?: ClientIdentity;
    timeoutMs?: number;
    maxRetries?: number;
    maxRetryDelayMs?: number;
}
interface StreamOptions extends ProviderRequestOptions<Model$1<Api>> {
    onResponse?: (response: ProviderResponse, model: Model$1<Api>) => void | Promise<void>;
    onProviderStreamEvent?: (data: unknown, model: Model$1<Api>) => void | Promise<void>;
    temperature?: number;
    samplingParams?: SamplingParams;
    maxTokens?: number;
    transport?: Transport;
    cacheRetention?: CacheRetention;
    sessionId?: string;
    websocketConnectTimeoutMs?: number;
    metadata?: Record<string, unknown>;
}
interface DeferredFetchOptions extends ProviderRequestOptions<Model$1<Api>> {
    wait?: number;
}
type DeferredCancelOptions = ProviderRequestOptions<Model$1<Api>>;
interface ApiOptionsMap {
    "anthropic-messages": AnthropicOptions;
    "openai-completions": OpenAICompletionsOptions;
    "openai-responses": OpenAIResponsesOptions;
    "openai-codex-responses": OpenAICodexResponsesOptions;
    "azure-openai-responses": AzureOpenAIResponsesOptions;
    "google-generative-ai": GoogleOptions;
    "google-vertex": GoogleVertexOptions;
    "mistral-conversations": MistralOptions;
    "bedrock-converse-stream": BedrockOptions;
    "pi-messages": PiMessagesOptions;
}
type ApiStreamOptions<TApi extends Api> = TApi extends keyof ApiOptionsMap ? ApiOptionsMap[TApi] : StreamOptions & Record<string, unknown>;
interface ClassifierOptions extends ProviderRequestOptions<ClassifierModel<ClassifierApi>> {
    temperature?: number;
}
interface ImagesOptions extends ProviderRequestOptions<ImageModel<ImageApi>> {
    metadata?: Record<string, unknown>;
}
interface SimpleStreamOptions extends StreamOptions {
    toolChoice?: ToolChoice;
    reasoning?: ThinkingLevel;
    deferred?: boolean | {
        window?: "15m" | "1h" | "24h";
    };
    thinkingBudgets?: ThinkingBudgets;
}
interface TextContent {
    type: "text";
    text: string;
    textSignature?: string;
}
interface ThinkingContent {
    type: "thinking";
    thinking: string;
    thinkingSignature?: string;
    redacted?: boolean;
}
interface ImageContent {
    type: "image";
    data: string;
    mimeType: string;
}
interface ToolCall {
    type: "toolCall";
    id: string;
    name: string;
    arguments: JsonObject;
    thoughtSignature?: string;
    namespace?: string;
    argumentsError?: string;
}
interface Usage {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h?: number;
    reasoning?: number;
    totalTokens: number;
    cost: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        total: number;
        totalFromProvider?: boolean;
    };
}
type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";
type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
type JsonObject = {
    [key: string]: JsonValue;
};
type IsAny<T> = 0 extends 1 & T ? true : false;
type IsExactlyJsonValue<T> = [
    T
] extends [
    JsonValue
] ? ([
    JsonValue
] extends [
    T
] ? true : false) : false;
type IsJsonProperty<T> = IsAny<T> extends true ? false : unknown extends T ? false : [
    Exclude<T, undefined>
] extends [
    never
] ? true : IsJsonCompatible<Exclude<T, undefined>>;
type InvalidJsonKeys<T extends object> = {
    [TKey in keyof T]-?: TKey extends string | number ? (IsJsonProperty<T[TKey]> extends true ? never : TKey) : TKey;
}[keyof T];
type IsJsonCompatible<T> = IsAny<T> extends true ? false : unknown extends T ? false : IsExactlyJsonValue<T> extends true ? true : T extends null | boolean | number | string ? true : T extends undefined ? false : T extends readonly (infer TItem)[] ? IsJsonCompatible<TItem> : T extends (...args: never[]) => unknown ? false : T extends object ? [
    InvalidJsonKeys<T>
] extends [
    never
] ? true : false : false;
type JsonRepresentation<T> = IsAny<T> extends true ? JsonValue : unknown extends T ? JsonValue : [
    T
] extends [
    JsonValue
] ? T : T extends readonly unknown[] ? {
    [TKey in keyof T]: JsonRepresentation<Exclude<T[TKey], undefined>>;
} : T extends object ? {
    [TKey in keyof T]: JsonRepresentation<Exclude<T[TKey], undefined>>;
} : never;
interface DeferredHandle {
    provider: string;
    modelId: string;
    api: string;
    id: string;
    expiresAt?: number;
    pollAfterMs?: number;
    data?: JsonValue;
}
interface SystemMessage {
    role: "system";
    content: string | TextContent[];
    sections?: Record<string, string | null>;
    toolsAdded?: Tool[];
    toolsRemoved?: ToolReference[];
    timestamp: number;
}
interface UserMessage {
    role: "user";
    content: string | (TextContent | ImageContent)[];
    timestamp: number;
}
interface AssistantMessage {
    role: "assistant";
    content: (TextContent | ThinkingContent | ToolCall)[];
    api: Api;
    provider: ProviderId;
    model: string;
    responseModel?: string;
    responseId?: string;
    providerThinkingLevel?: string;
    thinkingLevel?: ModelThinkingLevel;
    diagnostics?: AssistantMessageDiagnostic[];
    usage: Usage;
    stopReason: StopReason;
    deferred?: DeferredHandle;
    errorMessage?: string;
    rawStopReason?: string;
    endTurn?: boolean;
    timestamp: number;
    durationMs?: number;
}
interface NestedToolCallRecord {
    id: string;
    name: string;
    arguments?: JsonObject;
    argumentsBytes?: number;
    status: "ok" | "error" | "unfinished";
    durationMs?: number;
    error?: string;
}
interface NestedToolCalls {
    calls: NestedToolCallRecord[];
    complete: boolean;
}
type ToolResultMessage<TDetails = JsonValue> = IsJsonCompatible<TDetails> extends true ? {
    role: "toolResult";
    toolCallId: string;
    toolName: string;
    content: (TextContent | ImageContent)[];
    details?: JsonRepresentation<TDetails>;
    usage?: Usage;
    nestedCalls?: NestedToolCalls;
    isError: boolean;
    timestamp: number;
    durationMs?: number;
} : never;
type Message = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage;
type ImagesInputContent = TextContent | ImageContent;
type ImagesOutputContent = TextContent | ImageContent;
interface ImagesContext {
    input: ImagesInputContent[];
}
type ImagesStopReason = "stop" | "error" | "aborted";
interface AssistantImages {
    api: ImageApi;
    provider: ProviderId;
    model: string;
    output: ImagesOutputContent[];
    responseId?: string;
    usage?: Usage;
    stopReason: ImagesStopReason;
    errorMessage?: string;
    timestamp: number;
}
interface ClassifierChoiceQuestion {
    type: "choice";
    instructions: string;
    criteria: Record<string, string>;
}
interface ClassifierScoreQuestion {
    type: "score";
    instructions: string;
    criteria: string[];
}
interface ClassifierBoolQuestion {
    type: "bool";
    instructions: string;
    criteria: {
        true: string;
        false: string;
    };
}
type ClassifierQuestion = ClassifierChoiceQuestion | ClassifierScoreQuestion | ClassifierBoolQuestion;
interface ClassifierContext {
    state: JsonObject;
    images?: ImageContent[];
    questions: Record<string, ClassifierQuestion>;
}
interface ClassifierChoiceAnswer {
    type: "choice";
    choice: string;
    probabilities: Record<string, number>;
    confidence: number;
}
interface ClassifierScoreAnswer {
    type: "score";
    score: number;
    confidence: number;
}
interface ClassifierBoolAnswer {
    type: "bool";
    probability: number;
}
type ClassifierAnswer = ClassifierChoiceAnswer | ClassifierScoreAnswer | ClassifierBoolAnswer;
type ClassifierStopReason = "stop" | "error" | "aborted";
interface ClassifierResult {
    api: ClassifierApi;
    provider: ProviderId;
    model: string;
    answers: Record<string, ClassifierAnswer>;
    usage?: Usage;
    stopReason: ClassifierStopReason;
    errorMessage?: string;
    timestamp: number;
}
type GrammarFormat = "openai_lark" | "openai_regex";
type GrammarVariants = Partial<Record<GrammarFormat, string>>;
type ConstrainedSamplingConfig = {
    type: "json_schema";
    strict: "prefer" | "require";
} | {
    type: "grammar";
    variants: GrammarVariants;
};
interface Tool<TParameters extends object = object> {
    name: string;
    description: string;
    parameters: TParameters;
    constrainedSampling?: false | ConstrainedSamplingConfig;
}
interface ToolReference {
    name: string;
}
declare const transcriptContextBrand: unique symbol;
type TranscriptContext = {
    messages: Message[];
    readonly [transcriptContextBrand]: true;
};
type AssistantMessageEvent = {
    type: "start";
    partial: AssistantMessage;
} | {
    type: "text_start";
    contentIndex: number;
    partial: AssistantMessage;
} | {
    type: "text_delta";
    contentIndex: number;
    delta: string;
    partial: AssistantMessage;
} | {
    type: "text_end";
    contentIndex: number;
    content: string;
    partial: AssistantMessage;
} | {
    type: "thinking_start";
    contentIndex: number;
    partial: AssistantMessage;
} | {
    type: "thinking_delta";
    contentIndex: number;
    delta: string;
    partial: AssistantMessage;
} | {
    type: "thinking_end";
    contentIndex: number;
    content: string;
    partial: AssistantMessage;
} | {
    type: "toolcall_start";
    contentIndex: number;
    partial: AssistantMessage;
} | {
    type: "toolcall_delta";
    contentIndex: number;
    delta: string;
    partial: AssistantMessage;
} | {
    type: "toolcall_end";
    contentIndex: number;
    toolCall: ToolCall;
    partial: AssistantMessage;
} | {
    type: "done";
    reason: Extract<StopReason, "stop" | "length" | "toolUse" | "deferred">;
    message: AssistantMessage;
} | {
    type: "error";
    reason: Extract<StopReason, "aborted" | "error">;
    error: AssistantMessage;
};
interface BaseModel<TApi extends string> {
    id: string;
    name: string;
    api: TApi;
    provider: ProviderId;
    baseUrl: string;
    input: ModelInputModality[];
    inputLimits?: ModelInputLimits;
    cost: ModelCost;
    headers?: Record<string, string>;
}
interface Model$1<TApi extends Api> extends BaseModel<TApi> {
    type?: "chat";
    reasoning: boolean;
    thinkingLevelMap?: ThinkingLevelMap;
    promptCache?: ModelPromptCache;
    contextWindow: number;
    maxTokens: number;
    samplingParams?: SamplingParams;
    samplingParamsByThinkingLevel?: SamplingParamsByThinkingLevel;
    compat?: TApi extends "openai-completions" ? OpenAICompletionsCompat : TApi extends "openai-responses" | "azure-openai-responses" | "openai-codex-responses" ? OpenAIResponsesCompat : TApi extends "anthropic-messages" ? AnthropicMessagesCompat : TApi extends "bedrock-converse-stream" ? BedrockCompat : TApi extends "mistral-conversations" ? MistralConversationsCompat : never;
}
interface ImageModel<TApi extends ImageApi> extends BaseModel<TApi> {
    type: "image";
    output: ("text" | "image")[];
}
interface ClassifierModel<TApi extends ClassifierApi> extends BaseModel<TApi> {
    type: "classifier";
    contextWindow: number;
    compat?: TApi extends "typesafe-system-one" | "cloudflare-workers-ai-system-one" ? SystemOneCompat : never;
}
interface ModelTypeMap {
    chat: Model$1<Api>;
    image: ImageModel<ImageApi>;
    classifier: ClassifierModel<ClassifierApi>;
}
type ModelType = keyof ModelTypeMap;
type AnyModel = ModelTypeMap[ModelType];
type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";
type AnthropicThinkingDisplay = "summarized" | "omitted";
interface AnthropicOptions extends StreamOptions {
    thinkingEnabled?: boolean;
    thinkingBudgetTokens?: number;
    effort?: AnthropicEffort;
    thinkingDisplay?: AnthropicThinkingDisplay;
    interleavedThinking?: boolean;
    toolChoice?: "auto" | "any" | "none" | {
        type: "tool";
        name: string;
    };
    client?: Anthropic;
}
type Model<TApi extends Api> = Model$1<TApi> & {
    source?: ModelSource;
    reasoningControl?: "toggle" | "effort" | "budget";
    reasoningBudget?: {
        min: number;
        max: number;
    };
    reasoningBudgetPresets?: readonly number[];
    multipliers?: readonly PriceMultiplier[];
};
declare const PlainConfig: z<OpencodeGoConfig>;
type LiveConfig = {
    [K in keyof OpencodeGoConfig]-?: {
        get(): OpencodeGoConfig[K];
    };
};
declare const Config: z<Partial<OpencodeGoConfig>, LiveConfig>;
declare function assertBaseURL(raw: string, field?: "baseURL" | "freeBaseURL"): string;
type CompatibleImageRequestTarget = ImageRequestTarget & {
    maxBytes: number;
    maxImageBytes: number;
    imageTargetBytes: number;
};
declare class ProxyTransport {
    private current;
    private readonly retired;
    private disposed;
    forProxy(raw?: string): typeof globalThis.fetch | undefined;
    private retire;
    dispose(): Promise<void>;
}
type ModelDetails = Pick<GoModel, "deprecated" | "releaseDate" | "inputModalities" | "goMonthlyUsage" | "pricingMultipliers"> & {
    readonly costKnown?: false;
};
interface ModelDirectory {
    readonly models: ReadonlyMap<string, Model<Api>>;
    readonly details: ReadonlyMap<string, ModelDetails>;
    readonly errors: ReadonlyMap<string, string>;
    readonly warning?: string;
}
declare function readLiveModelIds(body: unknown, onInvalidRows?: (warning: string) => void): readonly string[];
interface CatalogSnapshot {
    readonly source: ModelSource;
    readonly details: ModelDirectory["details"];
    readonly models: ReadonlyMap<string, Model<Api>>;
    readonly unavailable: ReadonlyMap<string, string>;
    readonly provider: Provider;
    readonly live: boolean;
    readonly failure?: unknown;
    readonly warning?: string;
    readonly updatedAtMs?: number;
    readonly fetchedAtMs: number;
}
declare class OpencodeGoCatalog {
    private readonly baseURL;
    private readonly refreshMs;
    private readonly onFallback;
    private readonly onOmitted;
    private readonly onRefresh;
    private readonly fetcher?;
    private readonly onWarning?;
    readonly source: ModelSource;
    private served;
    private pending;
    private initialized;
    private cached;
    private startupCache;
    private refreshAtMs;
    private failures;
    private readonly url;
    private readonly cachePath;
    constructor(baseURL: string, refreshMs: number, onFallback?: (detail: {
        url: string;
        error: unknown;
        kept: number;
    }) => void, onOmitted?: (ids: readonly string[]) => void, onRefresh?: () => void, fetcher?: typeof globalThis.fetch | undefined, onWarning?: ((warning: string) => void) | undefined, source?: ModelSource);
    snapshot(force?: boolean, signal?: AbortSignal): Promise<CatalogSnapshot>;
    private empty;
    private build;
    private restore;
    private refresh;
    forModel(id: string, signal?: AbortSignal): Promise<CatalogSnapshot>;
}
declare function discoverCatalogModels(catalog: OpencodeGoCatalog, signal?: AbortSignal): Promise<readonly LlmDiscoveredModel[]>;
type CredentialState = {
    state: "configured";
    fingerprint: string;
} | {
    state: "unavailable" | "unknown";
};
type GoCooldown = {
    until: number;
    reason: GoAccountSwitch["reason"];
};
declare class GoAccountHealth {
    private readonly source;
    private epoch;
    private readonly versions;
    private readonly credentials;
    private readonly attemptedKeys;
    private readonly rejections;
    private readonly unboundRejections;
    private roster;
    constructor(source?: "go" | "free");
    reconcile(settings: AccountSettings): void;
    version(ref: string): number;
    private pruneVersions;
    invalidate(ref: string): void;
    forget(ref: string, credentialChanged?: boolean): void;
    private release;
    publish(ref: string, version: number, result: {
        key: string;
    } | "unavailable" | "unknown"): void;
    private fingerprint;
    private adopt;
    noteAttemptKey(ref: string, version: number, fingerprint: string): void;
    credentialState(ref: string): CredentialState["state"];
    isCurrent(ref: string, version: number): boolean;
    pool(settings: AccountSettings): SubagentPoolStatus;
    fallbackRefs(settings: AccountSettings, preferred: string): string[];
    cooldown(ref: string, gateway: string, now?: number, fingerprint?: string | undefined): GoCooldown | undefined;
    remember(ref: string, version: number, gateway: string, ttlMs: number, reason: GoCooldown["reason"]): void;
    private pruneExpired;
}
type AccountSource = "default" | "manual" | "subagent-pool";
interface GoSessionRoute {
    ref?: string;
    revision: number;
    source?: AccountSource;
    primaryRemoved?: boolean;
    cooldowns?: readonly {
        ref: string;
        cooldown: GoCooldown;
    }[];
}
type Network = Pick<OpencodeGoConfig, "freeBaseURL" | "proxyURL">;
interface FreeAttemptTicket {
    key: string;
    sequence: number;
}
interface FreeAttemptResult {
    outcome: "success" | "error" | "aborted";
    code?: string;
    retryAt?: number;
}
declare class FreeChannelState {
    private readonly entries;
    private sequence;
    private key;
    cooldownUntil(config: Network): number | undefined;
    assertReady(config: Network): void;
    begin(config: Network): FreeAttemptTicket;
    finish(ticket: FreeAttemptTicket, result: FreeAttemptResult): void;
}
interface OpencodeGoImageAccess {
    resolveAttachments: () => AttachmentStore | undefined;
    resolveImageAccess: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined;
}
interface OpencodeGoRequestExecutorOptions {
    freeChannel?: FreeChannelState;
    resolveApiKey: (config: OpencodeGoConfig, signal?: AbortSignal) => Promise<string | undefined>;
    imageAccess?: OpencodeGoImageAccess;
    onReplayDegrade?: (reason: string) => void;
    onModelWarning?: (detail: {
        model: string;
        reason: string;
    }) => void;
}
interface GoAccountSettlement {
    seq: number;
    generation: number;
    sessionId?: string;
    sessionRevision?: number;
    credentialVersion?: number;
    config: OpencodeGoConfig;
    ref: string;
    notice?: GoAccountSwitch;
}
interface OpencodeGoAdapterOptions extends OpencodeGoRequestExecutorOptions {
    source?: ModelSource;
    transport?: ProxyTransport;
    catalog?: (config: OpencodeGoConfig) => OpencodeGoCatalog;
    config: () => OpencodeGoConfig;
    onFallback?: (detail: {
        url: string;
        error: unknown;
        kept: number;
    }) => void;
    onOmitted?: (ids: readonly string[]) => void;
    onCatalogWarning?: (warning: string) => void;
    onCatalogRefresh?: () => void;
    onBadgeStale?: () => void;
    accountGeneration?: () => number;
    goAccountHealth?: GoAccountHealth;
    sessionAccount?: (sessionId: string, config: OpencodeGoConfig, options: GenerateOptions) => GoSessionRoute;
    isSessionCurrent?: (sessionId: string, revision: number) => boolean;
    canSettleSession?: (sessionId: string, options: GenerateOptions) => boolean;
    nextCallSequence?: () => number;
    onAccountSettled?: (event: GoAccountSettlement) => void;
    onAccountSwitch?: (notice: GoAccountSwitch | undefined, config: OpencodeGoConfig, seq: number) => void;
    onFreeCredentialWithheld?: (detail: {
        reason: "unbound-free-endpoint";
        freeBaseURL: string;
    }) => void;
}
declare class OpencodeGoAdapter extends LlmAdapter {
    private readonly options;
    private readonly source;
    private readonly resolveCatalog;
    private readonly transport;
    private readonly ownsTransport;
    private readonly requestExecutor;
    private readonly freeTransport;
    private readonly freeChannel;
    private readonly accountHealth;
    private callSeq;
    private badgeClock;
    private badgeSchedules;
    private nextCallSequence;
    constructor(options: OpencodeGoAdapterOptions);
    dispose(): Promise<void>;
    catalogOf(config: OpencodeGoConfig): OpencodeGoCatalog;
    providerInfo(provider: string): {
        id: string;
        name: string;
    };
    providerRetryPolicy(_provider: string): ResolvedRetryPolicy | undefined;
    imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef): CompatibleImageRequestTarget;
    listModels(_provider: string): Promise<readonly LlmModelInfo[]>;
    private badgePublisherOf;
    private armBadgeClock;
    resolveModel(_provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo>;
    private modelSnapshot;
    prepareCall(_provider: string, model: string, signal?: AbortSignal): Promise<{
        model: LlmResolvedModelInfo;
        stream: (options: GenerateOptions) => AsyncIterable<StreamChunk>;
    }>;
    private modelInfo;
    stream(options: GenerateOptions): AsyncIterable<StreamChunk>;
    private streamWithSnapshot;
    private dispatch;
    private streamGoAccounts;
    private streamFreeAccounts;
    private freeAccountCandidates;
    forgetRejectedKey(ref: string, credentialChanged?: boolean): void;
}
declare module "@deepseek-ai/cordis" {
    interface Events {
        "api-session/removed"(sessionId: SessionId): void;
        "loader/volatile-update"(paths: readonly (readonly string[])[]): void;
        "llm/models-updated"(provider: string): void;
    }
}
declare const name = "llm-opencode-go";
declare const inject: string[];
declare const NS = "llm-opencode-go";
declare function apply(ctx: Context, raw?: OpencodeGoConfig | LiveConfig): void;
declare function registerGoRemotes(ctx: Context): void;
export { Config, NS, OpencodeGoAdapter, OpencodeGoCatalog, OpencodeGoConfig, PlainConfig, apply, assertBaseURL, discoverCatalogModels, inject, name, readLiveModelIds, registerGoRemotes };
export type { GoAccountSettlement, OpencodeGoAdapterOptions, OpencodeGoImageAccess };
