import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import {
  DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  DEFAULT_REFRESH_MINUTES,
  DEFAULT_REQUEST_IMAGE_MAX_BYTES,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
  DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  type OpencodeGoConfig,
} from './contracts.ts'

export interface NumericFieldLimit {
  readonly min: number
  readonly max?: number
  readonly step: 1 | 'any'
  readonly unit: 'minutes' | 'ms' | 'bytes' | 'pixels' | 'count'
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
  maxImages: { min: 1, max: Number.MAX_SAFE_INTEGER, step: 1, unit: 'count' },
  maxRequestImageBytes: { min: 1, step: 1, unit: 'bytes', defaultValue: DEFAULT_MAX_REQUEST_IMAGE_BYTES },
  requestImagePixelBudget: { min: 1, step: 1, unit: 'pixels', defaultValue: DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET },
  requestImageMaxBytes: { min: 1, step: 1, unit: 'bytes', defaultValue: DEFAULT_REQUEST_IMAGE_MAX_BYTES },
} as const satisfies Partial<Record<keyof OpencodeGoConfig, NumericFieldLimit>>

export type NumericSetting = keyof typeof SETTING_LIMITS
