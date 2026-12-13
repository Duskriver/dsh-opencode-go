import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { DISPLAY_NAME, PROFILE_ENTRY_ID, PROVIDER_ID } from '../../shared/contracts.ts'
import { SETTINGS_MODELS_PROVIDER_CARD_SLOT } from '../host-slots.ts'
import { openSettingsSection } from './navigation.ts'
import css from './ModelsEntry.module.css'

export const SETTINGS_MODELS_CARD_MARKER = 'data-opencode-go-models-card'

const CARD_STYLE_ID = 'dsh-opencode-go/settings-models-entry'

export function settingsModelsEntryCss(displayName: string = DISPLAY_NAME, provider: string = PROVIDER_ID): string {
  const name = cssString(displayName)
  const id = cssString(provider)
  if (name.length === 0 || id.length === 0) return ''
  const identity = `${name} (${id})`
  const card = `[${SETTINGS_MODELS_CARD_MARKER}]`
  const edit = `${card} button:is([aria-label$="${identity}"], [aria-label^="${identity}"]):not([class*="dangerButton"])`
  const setupEditor = `${card}[class*="setupCard"] > [class*="editor"]`
  return [
    `${card} { order: 1; }`,
    `${edit} { display: none !important; }`,
    `${setupEditor} { display: none !important; }`,
  ].join('\n')
}

function cssString(value: string): string {
  return String(value ?? '').trim().replace(/["\\]/g, '\\$&')
}

export function installSettingsModelsEntryStyles(): () => void {
  if (typeof document === 'undefined' || document.head === null) return () => {}
  const selector = `style[data-plugin-css="${CARD_STYLE_ID}"]`
  const cssText = settingsModelsEntryCss()
  let style = document.head.querySelector<HTMLStyleElement>(selector)
  if (style === null) {
    style = document.createElement('style')
    style.dataset.plugin = 'dsh-opencode-go'
    style.dataset.pluginCss = CARD_STYLE_ID
    style.textContent = cssText
    document.head.appendChild(style)
  } else if (style.textContent !== cssText) {
    style.textContent = cssText
  }
  style.dataset.users = String(Number(style.dataset.users ?? '0') + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    const current = style.isConnected ? style : document.head?.querySelector<HTMLStyleElement>(selector) ?? null
    if (current === null) return
    const next = Number(current.dataset.users ?? '1') - 1
    if (next <= 0) current.remove()
    else current.dataset.users = String(next)
  }
}

export interface SettingsModelsEntryCopy {
  readonly open: string
  readonly hint: string
  readonly unavailable: string
}

export function installSettingsModelsEntry(
  ctx: ClientContext,
  resolveCopy: () => SettingsModelsEntryCopy,
  resolveSectionLabel: () => string,
): () => void {
  let stopInject: (() => void) | undefined
  const stop = (): void => {
    const dispose = stopInject
    stopInject = undefined
    dispose?.()
  }
  ctx.effect(() => {
    const dispose = ctx.slots.inject(SETTINGS_MODELS_PROVIDER_CARD_SLOT, () => {
      const stopStyles = installSettingsModelsEntryStyles()
      const disposeEntry = ctx.slots.register({
        name: SETTINGS_MODELS_PROVIDER_CARD_SLOT,
        key: PROFILE_ENTRY_ID,
      }, () => <SettingsModelsEntry resolveCopy={resolveCopy} resolveSectionLabel={resolveSectionLabel} />)
      return () => {
        if (typeof disposeEntry === 'function') disposeEntry()
        stopStyles()
      }
    })
    stopInject = typeof dispose === 'function' ? dispose : undefined
    return stop
  }, 'llm-opencode-go: settings models entry')
  return stop
}

export function SettingsModelsEntry(props: {
  readonly resolveCopy: () => SettingsModelsEntryCopy
  readonly resolveSectionLabel: () => string
}): ReactNode {
  const copy = props.resolveCopy()
  const entry = useRef<HTMLButtonElement | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    const card = entry.current?.closest('li')
    if (card == null) return
    card.setAttribute(SETTINGS_MODELS_CARD_MARKER, '')
    return () => { card.removeAttribute(SETTINGS_MODELS_CARD_MARKER) }
  }, [])
  return <>
    <button
      ref={entry}
      type="button"
      className={css.entry}
      onClick={() => { setUnavailable(!openSettingsSection(props.resolveSectionLabel())) }}
    >
      <span className={css.text}>
        <span className={css.label}>{copy.open}</span>
        <span className={css.hint}>{copy.hint}</span>
      </span>
      <span className={css.arrow} aria-hidden="true">→</span>
    </button>
    {unavailable ? <p className={css.notice} role="status">{copy.unavailable}</p> : null}
  </>
}
