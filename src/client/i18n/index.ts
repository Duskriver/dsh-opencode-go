import type { en } from './en.ts'

export { en } from './en.ts'
export { zh } from './zh.ts'

export type OpencodeGoKey = keyof typeof en
export type Translate = (key: OpencodeGoKey, params?: Record<string, unknown>) => string
