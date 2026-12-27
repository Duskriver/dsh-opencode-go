import css from './AccountSelect.module.css'
import selectCss from './Select.module.css'

export interface AccountSelectEntry {
  readonly id?: string
  readonly apiKeyEnv: string
  readonly name?: string
  readonly enabled?: boolean
}

export function AccountSelect({
  accounts,
  value,
  onChange,
  label,
  ariaLabel,
  defaultName,
  disabledLabel,
  size = 'md',
  disabled = false,
}: {
  accounts: readonly AccountSelectEntry[]
  value: string
  onChange: (value: string) => void
  label: string
  ariaLabel: string
  defaultName: string
  disabledLabel: string
  size?: 'sm' | 'md'
  disabled?: boolean
}) {
  return (
    <label className={css.root} data-size={size}>
      <span className={css.label} aria-hidden="true">{label}</span>
      <span className={css.sep} aria-hidden="true" />
      <select
        className={selectCss.picker}
        aria-label={ariaLabel}
        value={value}
        onChange={event => {
          onChange(event.target.value)
        }}
        disabled={disabled || !accounts.length}
      >
        {accounts.map(entry => (
          <option key={entry.id ?? entry.apiKeyEnv} value={entry.apiKeyEnv}>
            {entry.enabled === false
              ? `${entry.name || defaultName} (${disabledLabel})`
              : (entry.name || defaultName)}
          </option>
        ))}
      </select>
      <span className={css.chevron} aria-hidden="true">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.25 6.25 8 10l3.75-3.75" />
        </svg>
      </span>
    </label>
  )
}
