declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'main': { kind: 'keyed'; scope: 'root' }
    'sidebar.panellist': {
      kind: 'list'
      scope: 'root'
      owner: { size: number; active: boolean }
    }
    'settings.section.icon': {
      kind: 'list'
      scope: 'root'
      owner: { size?: number }
    }
    'shell.overlay': {
      kind: 'list'
      scope: 'root'
    }
    'settings.models.provider-card': {
      kind: 'keyed'
      scope: 'root'
      owner: {
        provider: { provider: string; displayName: string; settingsNs: string }
        configured: boolean
        keyConfigured: boolean
      }
    }
  }
}

export const PAGE_PANEL_ID = 'opencode-go'

export const SETTINGS_SECTION_ID = 'opencode-go'

export const SETTINGS_SECTION_ICON_SLOT = 'settings.section.icon'

export const SHELL_OVERLAY_SLOT = 'shell.overlay'

export const SETTINGS_MODELS_PROVIDER_CARD_SLOT = 'settings.models.provider-card'

export const PAGE_SIDEBAR_ORDER = 2

export interface GoPanelInfo {
  readonly activePanelId: string | null
}

export interface GoHostObservable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export interface GoLayoutService {
  readonly panelInfo: GoHostObservable<GoPanelInfo>
  selectPanel(id: string | null): void
}
