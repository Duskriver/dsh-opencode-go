import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RoutesPage } from '../../src/client/pages/RoutesPage.tsx'
import { en } from '../../src/client/i18n/index.ts'
import type { RouteRule, RouteSnapshot } from '../../src/shared/routes.ts'
import { accountsStateOf, pagePropsOf } from '../support/client.ts'

const entries = ['Alice', 'Bob', 'Disabled'].map((name, i) => ({
  id: name, apiKeyEnv: name, name, enabled: i !== 2,
}))
function fixture() {
  const attempt = { ref: 'Alice', model: 'free', reason: 'free' as const }
  const borrowed = { ...attempt, ref: 'Bob', reason: 'rate-limit' as const }
  const snapshot: RouteSnapshot = {
    pool: {
      accounts: entries.map(row => ({ ref: row.name, state: 'configured' })),
      ready: true, eligibleRefs: ['Alice', 'Bob'], configuredCount: 2,
      loads: [0, 1, 0].map(inFlight => ({ inFlight, sessions: 1 })),
    },
    sessions: [
      { id: 'child', parent: 'root', title: 'Review', preferred: 'Alice', active: [borrowed], last: borrowed },
      { id: 'root', title: 'Main', preferred: 'Alice', active: [], last: attempt },
    ],
    changes: [{ id: 'child', fromRef: 'Alice', toRef: 'Bob', at: Date.now(), reason: 'rate-limit' }],
  }
  const read = vi.fn(async () => structuredClone(snapshot))
  const select = vi.fn(async (id: string, ref?: string) => {
    snapshot.sessions.find(row => row.id === id)!.preferred = ref
    return true
  })
  const setRule = vi.fn(async (id: string, rule: RouteRule) => {
    const row = snapshot.sessions.find(row => row.id === id)!
    row.control = { mode: rule.mode, children: rule.children }
    return true
  })
  const props = pagePropsOf({ state: { accounts: accountsStateOf(entries, { mode: 'smart' }) }, readers: { routing: { read, select, setRule } } })
  return { props, read, select, setRule, snapshot }
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('routing tab', () => {
  it('groups agents, shows the real serving account, and changes only the child preference', async () => {
    const { props, select } = fixture()
    render(<RoutesPage {...props} />)
    const [main, child] = await screen.findAllByRole<HTMLSelectElement>('combobox')
    expect(main!.getAttribute('aria-label')).toContain('Main')
    expect(child!.closest('[data-depth]')?.getAttribute('data-depth')).toBe('1')
    expect(child!.value).toBe('Alice')
    expect(within(child!.closest('[data-depth]') as HTMLElement).getByTitle('Bob')).toBeDefined()
    expect(Array.from(child!.options).map(option => option.text)).toEqual([en.routeReset, 'Alice', 'Bob'])
    expect(screen.getByText('Alice → Bob')).toBeDefined()
    await act(async () => fireEvent.change(child!, { target: { value: 'Bob' } }))
    expect(select).toHaveBeenCalledWith('child', 'Bob')
    expect(child!.value).toBe('Bob')
    expect(main!.value).toBe('Alice')
    await act(async () => fireEvent.change(child!, { target: { value: '' } }))
    expect(select).toHaveBeenLastCalledWith('child', undefined)
    expect(child!.selectedOptions[0]?.text).toBe(en.routeAuto)
    select.mockResolvedValueOnce(false)
    await act(async () => fireEvent.change(child!, { target: { value: 'Bob' } }))
    expect(screen.getByRole('status').textContent).toBe(en.accountSwitchFailed)
    expect(child!.value).toBe('')
  })

  it('skips route calls in single account mode', () => {
    const { props, read } = fixture()
    props.state.accounts.mode = 'single'
    render(<RoutesPage {...props} />)
    expect(screen.getByText(en.routeSingle)).toBeDefined()
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('refreshes locally, suspends when hidden and stops after unmount', async () => {
    vi.useFakeTimers()
    const { props, read } = fixture()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    read.mockRejectedValueOnce(new Error('offline'))
    const view = render(<RoutesPage {...props} />)
    await act(async () => {})
    expect(screen.getByText(en.routeUnavailable)).toBeDefined()
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(screen.getAllByRole('combobox')).toHaveLength(2)
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await act(async () => vi.advanceTimersByTimeAsync(8000))
    expect(read).toHaveBeenCalledTimes(2)
    visibility.mockReturnValue('visible')
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(read).toHaveBeenCalledTimes(3)
    expect(props.actions.loadAccounts).toHaveBeenCalledOnce()
    view.unmount()
    await act(async () => vi.advanceTimersByTimeAsync(8000))
    expect(read).toHaveBeenCalledTimes(3)
  })
})

it('locks a tree only after confirmation, unlocks and enables following on one agent', async () => {
  const { props, setRule } = fixture()
  render(<RoutesPage {...props} />)
  const open = async (title: string) => {
    fireEvent.click(await screen.findByRole('button', { name: new RegExp('settings for ' + title) }))
    return within(screen.getByRole('dialog'))
  }
  let dialog = await open('Main')
  expect(dialog.queryByRole('radio', { name: en.routeFollow })).toBeNull()
  const sync = dialog.getByRole<HTMLInputElement>('checkbox', { name: en.routeSync })
  expect(sync.checked).toBe(false)
  fireEvent.click(sync)
  fireEvent.change(dialog.getByRole('combobox'), { target: { value: 'Bob' } })
  expect(setRule).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(dialog.getByRole('button', { name: en.routeLock })))
  expect(setRule).toHaveBeenCalledWith('root', { mode: 'lock', ref: 'Bob', children: true })
  expect(screen.queryByRole('dialog')).toBeNull()
  dialog = await open('Main')
  fireEvent.click(dialog.getByRole('radio', { name: en.routeAuto }))
  if (dialog.getByRole<HTMLInputElement>('checkbox').checked) fireEvent.click(dialog.getByRole('checkbox'))
  await act(async () => fireEvent.click(dialog.getByRole('button', { name: en.routeUnlock })))
  expect(setRule).toHaveBeenCalledWith('root', { mode: 'auto', children: false })
  dialog = await open('Review')
  fireEvent.click(dialog.getByRole('radio', { name: en.routeFollow }))
  await act(async () => fireEvent.click(dialog.getByRole('button', { name: en.accountConfirm })))
  expect(setRule).toHaveBeenCalledWith('child', { mode: 'follow', children: false })
})

it('renders at most one page of 2,000 agents and searches beyond the current page', async () => {
  const { props, snapshot } = fixture()
  const child = snapshot.sessions.shift()!
  for (let i = 0; i < 2000; i++) snapshot.sessions.push({ ...child, title: 'Agent ' + i, id: 'agent-' + i })
  const { container } = render(<RoutesPage {...props} />)
  await screen.findByText('Agent 0')
  expect(container.querySelectorAll('[data-depth]')).toHaveLength(50)
  fireEvent.click(screen.getByRole('button', { name: en.routeNext }))
  expect(screen.getByText('Agent 49')).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Agent 1999' } })
  expect(screen.getByText('Agent 1999')).toBeTruthy()
  expect(container.querySelectorAll('[data-depth]')).toHaveLength(1)
})
