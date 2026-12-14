import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { DEFAULT_OPENCODE_GO_THEME, type OpencodeGoTheme } from '../../shared/contracts.ts'
import { GO_THEME_TOKENS, type GoThemeScheme, type GoThemeTokens } from './tokens.ts'

export type HostScheme = ObservableSnapshot<GoThemeScheme>

export function hostSchemeOf(ctx: Context): HostScheme {
  return {
    getSnapshot: () => ctx.theme.getTheme().active.colorScheme,
    subscribe: listener => ctx.on('theme/change', listener),
  }
}

const Scheme = createContext<GoThemeScheme>('light')
const light = () => 'light' as const
const noSubscription = () => () => {}

export function HostSchemeProvider({ source, children }: { source?: HostScheme; children: ReactNode }) {
  const scheme = useSyncExternalStore(source?.subscribe ?? noSubscription, source?.getSnapshot ?? light, light)
  return createElement(Scheme.Provider, { value: scheme }, children)
}

export function useHostScheme(): GoThemeScheme {
  return useContext(Scheme)
}

export function useGoThemeTokens(theme: OpencodeGoTheme = DEFAULT_OPENCODE_GO_THEME): GoThemeTokens {
  return GO_THEME_TOKENS[theme][useHostScheme()]
}
