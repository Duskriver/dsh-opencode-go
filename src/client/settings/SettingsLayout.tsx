import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ReactNode } from 'react'
import { HintMark } from './Fields.tsx'
import layout from './SettingsLayout.module.css'

export function SettingsGroup({ title, note, children, className, cardClassName }: {
  title: ReactNode
  note?: ReactNode
  children: ReactNode
  className?: string
  cardClassName?: string
}) {
  return <section className={className ? `${layout.group} ${className}` : layout.group}>
    <div className={layout.groupHead}>
      <div className={layout.groupHeading}>
        <div className={layout.groupTitleLine}>
          <h3 className={layout.groupTitle}>{title}</h3>
        </div>
      </div>
      {note ? <span className={layout.groupNote}>{note}</span> : null}
    </div>
    <div className={cardClassName ? `${layout.groupCard} ${cardClassName}` : layout.groupCard}>{children}</div>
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
      {description ? <p className={layout.fieldDesc}>{description}</p> : null}
    </div>
    <div className={layout.rowControl}>
      <Switch checked={checked} label={label} disabled={disabled} onChange={onChange} />
    </div>
  </div>
}
