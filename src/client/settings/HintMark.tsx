import { IconQuestionOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import shared from './Section.module.css'

export function HintMark({ hint, side = 'bottom', maxWidth = 280, className }: {
  hint: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  maxWidth?: number
  className?: string
}) {
  return <Tooltip label={hint} side={side} maxWidth={maxWidth}>
    <button type="button" className={className ? `${shared.info} ${className}` : shared.info} aria-label={hint}>
      <span aria-hidden="true"><IconQuestionOutlineRegular /></span>
    </button>
  </Tooltip>
}
