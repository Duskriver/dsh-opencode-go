import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import {
  DEFAULT_REFRESH_MINUTES,
  DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  type OpencodeGoConfig,
} from './contracts.ts'

export interface NumericFieldLimit {
  readonly min: number
  readonly max?: number
  readonly step: 1 | 'any'
  readonly unit: 'minutes' | 'ms' | 'count'
  readonly defaultValue?: number
}

// Retry settings are views of one policy, not individual Host fields.
export const SETTING_LIMITS = {
  refreshMinutes: { min: 1, max: 7 * 24 * 60, step: 1, unit: 'minutes', defaultValue: DEFAULT_REFRESH_MINUTES },
  streamIdleTimeoutMs: {
    min: Number.MIN_VALUE, max: MAX_TIMER_DELAY_MS, step: 'any', unit: 'ms', defaultValue: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  },
  requestPreparationTimeoutMs: {
    min: 1, max: MAX_TIMER_DELAY_MS, step: 1, unit: 'ms', defaultValue: DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  },
  requestTimeoutMs: { min: 1, max: MAX_TIMER_DELAY_MS, step: 1, unit: 'ms', defaultValue: DEFAULT_REQUEST_TIMEOUT_MS },
} as const satisfies Partial<Record<keyof OpencodeGoConfig, NumericFieldLimit>>

export type NumericSetting = keyof typeof SETTING_LIMITS
