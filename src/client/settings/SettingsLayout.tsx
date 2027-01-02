import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ReactNode } from 'react'
import shared from './Section.module.css'
import { HintMark } from './HintMark.tsx'
import layout from './SettingsLayout.module.css'

export function SettingsGroup({ id, title, titleSlot, titleAddon, note, headerEnd, children, className, cardId, cardClassName }: {
  id?: string
  title?: ReactNode
  titleSlot?: ReactNode
  titleAddon?: ReactNode
  note?: ReactNode
  headerEnd?: ReactNode
  children: ReactNode
  className?: string
  cardId?: string
  cardClassName?: string
}) {
  return <section id={id} className={className ? `${layout.group} ${className}` : layout.group}>
    <div className={layout.groupHead}>
      <div className={layout.groupHeading}>
        <div className={layout.groupTitleLine}>
          {titleSlot !== undefined ? titleSlot : <h3 className={layout.groupTitle}>{title}</h3>}
          {titleAddon}
        </div>
      </div>
      {note ? <span className={layout.groupNote}>{note}</span> : null}
      {headerEnd}
    </div>
    <div id={cardId} className={cardClassName ? `${layout.groupCard} ${cardClassName}` : layout.groupCard}>{children}</div>
  </section>
}

export function SettingsSwitchRow({ title, description, hint, checked, disabled, label, onChange }: {
  title: ReactNode
  description?: ReactNode
  hint?: string
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return <div className={layout.row}>
    <div className={layout.fieldCopy}>
      <div className={layout.fieldTitle}>
        {title}
        {hint ? <HintMark hint={hint} /> : null}
      </div>
      {description ? <p className={shared.settingDesc}>{description}</p> : null}
    </div>
    <div className={layout.rowControl}>
      <Switch checked={checked} label={label} disabled={disabled} onChange={onChange} />
    </div>
  </div>
}
