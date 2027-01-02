import { describe, expect, it } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { SettingsGroup } from '../../src/client/settings/SettingsLayout.tsx'
import { HintMark } from '../../src/client/settings/HintMark.tsx'
import '../support/client.ts'

describe('SettingsGroup and HintMark shared modules', () => {
  it('renders orthogonal title, header-end, note, and card slots together', () => {
    const { container } = render(
      <SettingsGroup id="group-id" title="Fallback"
        titleSlot={<button type="button">Fold title</button>}
        titleAddon={<span>7</span>} note="Header note" headerEnd={<button type="button">Header action</button>}
        className="extraGroup" cardId="card-id" cardClassName="extraCard">
        <p>Card body</p>
      </SettingsGroup>,
    )
    const section = container.querySelector<HTMLElement>('section#group-id')!
    expect(section.className).toContain('extraGroup')
    expect(screen.getByRole('button', { name: 'Fold title' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Fallback' })).toBeNull()
    expect(screen.getByText('7')).toBeTruthy()
    expect(screen.getByText('Header note')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Header action' })).toBeTruthy()
    const card = container.querySelector<HTMLElement>('#card-id')!
    expect(card.className).toContain('extraCard')
    expect(card.textContent).toBe('Card body')
  })

  it('keeps default heading and card rendering when optional slots are omitted', () => {
    render(<SettingsGroup title="Plain title">Body</SettingsGroup>)
    expect(screen.getByRole('heading', { level: 3, name: 'Plain title' })).toBeTruthy()
  })

  it('renders HintMark with custom side/maxWidth and merged className', () => {
    render(<HintMark hint="Budget hint" side="right" maxWidth={220} className="extraHint" />)
    const button = screen.getByRole('button', { name: 'Budget hint' })
    expect(button.className).toContain('extraHint')
    act(() => { button.focus() })
    expect(screen.getByRole('tooltip').textContent).toBe('Budget hint')
  })
})
