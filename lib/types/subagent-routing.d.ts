import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type GenerateOptions } from '@deepseek-ai/dsh-llm';
export interface GoSubagentStep {
    agent: Agent;
    turn: number;
    step: number;
    signal: AbortSignal;
}
/** Correlate the proposed step with the actual request before the host copies its envelope. */
export declare function routeSubagentSteps(ctx: Context): {
    isFresh: (sessionId: string) => boolean;
    isModelStep: (options: GenerateOptions) => boolean;
    /** A model step also carrying the verified local-subagent identity for this exact stream. */
    isSubagentModelStep(options: GenerateOptions): boolean;
};
/** Observe fresh local identities and the real model-step waterfall. */
export declare function installSubagentRouting(ctx: Context, onGoStep?: (step: GoSubagentStep) => void): {
    has: (sessionId: string) => boolean;
    matches: (agent: Agent) => boolean;
};
