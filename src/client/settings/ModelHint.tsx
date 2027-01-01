import { IconQuestionOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './Models.module.css'

export function ModelHint(props: { hint: string; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return <Tooltip label={props.hint} side={props.side ?? 'top'} maxWidth={300}>
    <button type="button" className={css.modelHint} aria-label={props.hint}>
      <span aria-hidden="true"><IconQuestionOutlineRegular /></span>
    </button>
  </Tooltip>
}
