import shared from './Section.module.css'
import segCss from '../Segmented.module.css'
import css from './Fields.module.css'
import { Switch, Tooltip, IconQuestionOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { OpencodeGoSectionState } from './controller.ts'

export function HintMark(props: { hint: string }) {
  return <Tooltip label={props.hint} side="bottom" maxWidth={280}>
    <button type="button" className={shared.info} aria-label={props.hint}>
      <span aria-hidden="true"><IconQuestionOutlineRegular /></span>
    </button>
  </Tooltip>
}

interface ValueFieldProps {
  id: string
  label: string
  summary?: string
  hint: string
  field: OpencodeGoSectionState['baseURL']
  invalidLabel: string
  invalidDetail?: string
  unitHint?: string
  defaultHint?: string
  resetLabel?: string
  resetAriaLabel?: string
  onReset?: () => void
  disabled: boolean
  toggle?: boolean
  numeric?: boolean
  min?: number
  max?: number
  step?: number | 'any'
  placeholder?: string
  options?: readonly { value: string; label: string }[]
  onEdit: (text: string) => void
}

export function ValueField(props: ValueFieldProps) {
  const summaryId = props.summary ? props.id + '-summary' : undefined
  const hintId = props.id + '-hint'
  const errorId = props.id + '-error'
  const labelId = props.id + '-label'
  const options = props.options
  const selected = options ? options.findIndex(option => option.value === props.field.text) : -1
  const describedBy = [props.field.invalid ? errorId : undefined, summaryId, hintId].filter(Boolean).join(' ')
  const hasMeta = Boolean(props.unitHint || props.defaultHint || props.onReset)
  const labelContent = <>
    {options || props.toggle
      ? <span id={labelId} className={shared.rowTitle}>{props.label}</span>
      : <label htmlFor={props.id} className={shared.rowTitle}>{props.label}</label>}
    {props.field.overridden && props.defaultHint
      ? <span className={css.rowOverrideDot} aria-hidden="true" /> : null}
    <HintMark hint={props.hint} />
  </>
  return (
    <div className={props.summary ? `${css.row} ${css.rowWithSummary}` : css.row}>
      {props.summary ? <div className={shared.rowHeading}>
        <div className={shared.rowLabel}>{labelContent}</div>
        <p id={summaryId} className={shared.settingDesc}>{props.summary}</p>
      </div> : <div className={shared.rowLabel}>{labelContent}</div>}
      <div className={css.rowControlCol}>
        <div className={props.toggle ? `${shared.rowControl} ${css.rowSwitch}` : shared.rowControl}>
          {props.toggle ? (
            <Switch
              checked={props.field.text !== 'false'}
              label={props.label}
              disabled={props.disabled}
              describedBy={describedBy}
              onChange={next => { props.onEdit(String(next)) }}
            />
          ) : options ? (
            <div
              className={`${segCss.sliding} ${css.seg}`}
              role="radiogroup"
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              data-count={options.length}
              data-index={selected < 0 ? 0 : selected}
              {...props.field.invalid ? { 'aria-invalid': true } : {}}
              onKeyDown={event => {
                const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
                  : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
                if (step === 0) return
                event.preventDefault()
                const next = (Math.max(0, selected) + step + options.length) % options.length
                props.onEdit(options[next].value)
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
              }}
            >
              {selected >= 0 && <span className={css.segThumb} aria-hidden="true" />}
              {options.map((option, index) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={option.value === props.field.text}
                  tabIndex={index === Math.max(0, selected) ? 0 : -1}
                  className={css.segOption}
                  disabled={props.disabled}
                  onClick={() => { props.onEdit(option.value) }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : <input
            id={props.id}
            name={props.id}
            autoComplete="off"
            placeholder={props.placeholder}
            aria-describedby={describedBy}
            className={props.field.invalid ? shared.inputInvalid : shared.input}
            type={props.numeric === true ? 'number' : 'text'}
            {...props.numeric === true ? { inputMode: 'numeric' as const } : {}}
            {...props.numeric === true && props.min !== undefined ? { min: props.min } : {}}
            {...props.numeric === true && props.max !== undefined ? { max: props.max } : {}}
            {...props.numeric === true && props.step !== undefined ? { step: props.step } : {}}
            {...props.field.invalid ? { 'aria-invalid': true } : {}}
            value={props.field.text}
            disabled={props.disabled}
            onChange={(event) => { props.onEdit(event.target.value) }}
          />}
        </div>
        {hasMeta ? <div className={css.rowMeta}>
          {props.unitHint ? <span className={css.rowUnit}>{props.unitHint}</span> : null}
          {props.defaultHint ? <span className={css.rowDefault}>{props.defaultHint}</span> : null}
          {props.onReset ? <button type="button" className={css.rowReset} disabled={props.disabled}
            aria-label={props.resetAriaLabel} onClick={props.onReset}>
            {props.resetLabel}
          </button> : null}
        </div> : null}
      </div>
      <p id={hintId} className={shared.visuallyHidden}>{props.hint}</p>
      {props.field.invalid ? <p id={errorId} className={shared.rowInvalid} role="alert">
        {props.invalidDetail
          ? <><span>{props.invalidLabel}</span><span className={css.rowInvalidDetail}> — {props.invalidDetail}</span></>
          : props.invalidLabel}
      </p> : null}
    </div>
  )
}
