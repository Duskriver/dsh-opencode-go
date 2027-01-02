import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { en } from '../../src/client/i18n/index.ts'
import {
  forgetQuotaPeriod,
  nextPeriod,
  readForecastBaselines,
  useMonthlyForecast,
  type ForecastBaseline,
  type MonthlyForecast,
} from '../../src/client/usage/sidebar/forecast.ts'
import { ForecastPanel, ForecastSpark } from '../../src/client/usage/sidebar/SidebarForecast.tsx'
import type { GoUsage } from '../../src/shared/contracts.ts'
import type { QuotaSurfaceSharedProps } from '../../src/client/usage/usage-shared.tsx'

const t: QuotaSurfaceSharedProps['t'] = (key, params) => {
  let text = String((en as Record<string, unknown>)[key] ?? key)
  for (const [name, value] of Object.entries(params ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

const DAY = 86_400_000
const NOW = Date.parse('2026-03-15T12:00:00.000Z')

beforeEach(() => { localStorage.clear() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear() })

function monthlyUsage(percent: number, resetsAt: string, source = 'src-a'): GoUsage {
  const windowOf = (p: number) => ({ percent: p, resetsAt, status: 'ok' as const })
  return {
    source,
    rolling: windowOf(10),
    weekly: windowOf(20),
    monthly: windowOf(percent),
  } as unknown as GoUsage
}

describe('sidebar forecast baseline storage and period transitions', () => {
  it('reads only valid persisted baselines and ignores malformed storage safely', () => {
    localStorage.setItem('dsh-opencode-go:quota-period:v2', '{"bad":{')
    expect(readForecastBaselines()).toEqual({})
    localStorage.setItem('dsh-opencode-go:quota-period:v2', JSON.stringify([1, 2]))
    expect(readForecastBaselines()).toEqual({})
    localStorage.setItem('dsh-opencode-go:quota-period:v2', JSON.stringify({
      ok: { account: 'a', reset: '2026-04-01T00:00:00.000Z', start: '2026-03-02T00:00:00.000Z' },
      noAccount: { reset: '2026-04-01T00:00:00.000Z' },
      badReset: { account: 'b', reset: 'not-a-date' },
      badStart: { account: 'c', reset: '2026-04-01T00:00:00.000Z', start: 123 },
    }))
    expect(readForecastBaselines()).toEqual({
      ok: { account: 'a', reset: '2026-04-01T00:00:00.000Z', start: '2026-03-02T00:00:00.000Z' },
    })
  })

  it('forgets only the requested ref and removes its persisted baseline', () => {
    localStorage.setItem('dsh-opencode-go:quota-period:v2', JSON.stringify({
      a: { account: 'A', reset: '2026-04-01T00:00:00.000Z' },
      b: { account: 'B', reset: '2026-04-01T00:00:00.000Z' },
    }))
    forgetQuotaPeriod('a')
    expect(readForecastBaselines()).toEqual({ b: { account: 'B', reset: '2026-04-01T00:00:00.000Z' } })
    forgetQuotaPeriod('missing')
    expect(Object.keys(readForecastBaselines())).toEqual(['b'])
  })

  it('records start only on genuine monthly renewals within the active boundary window', () => {
    const prev: ForecastBaseline = { account: 'A', reset: '2026-04-01T00:00:00.000Z' }
    expect(nextPeriod(undefined, 'A', prev.reset, NOW)).toEqual({ account: 'A', reset: prev.reset })
    expect(nextPeriod(prev, 'B', '2026-05-01T00:00:00.000Z', NOW)).toEqual({ account: 'B', reset: '2026-05-01T00:00:00.000Z' })
    expect(nextPeriod(prev, 'A', prev.reset, NOW)).toBe(prev)
    // Renewal after boundary crossed: start is previous reset.
    const afterBoundary = Date.parse('2026-04-01T00:00:01.000Z')
    expect(nextPeriod(prev, 'A', '2026-05-01T00:00:00.000Z', afterBoundary)).toEqual({
      account: 'A', reset: '2026-05-01T00:00:00.000Z', start: prev.reset,
    })
    // A reset pushed forward before the old boundary is a correction, not a renewal.
    expect(nextPeriod(prev, 'A', '2026-05-01T00:00:00.000Z', NOW)).toEqual({
      account: 'A', reset: '2026-05-01T00:00:00.000Z',
    })
  })
})

function ForecastProbe({ usage, account = 'A' }: { usage?: GoUsage; account?: string }) {
  const forecast = useMonthlyForecast(usage, 'ref-1', account)
  return <output data-testid="probe">{forecast ? JSON.stringify(forecast) : 'none'}</output>
}

describe('useMonthlyForecast and forecast views', () => {
  it('returns undefined without usage, baseline-only before one elapsed day, and projection with valid baseline', () => {
    const reset = '2026-04-01T00:00:00.000Z'
    const periodStart = Date.parse(reset) - 30 * DAY
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(periodStart + 10 * DAY)
    const empty = render(<ForecastProbe usage={undefined} />)
    expect(empty.getByTestId('probe').textContent).toBe('none')
    empty.unmount()

    const first = render(<ForecastProbe usage={monthlyUsage(40, reset)} />)
    expect(first.getByTestId('probe').textContent).toBe('{"percent":40,"resetsAt":"2026-04-01T00:00:00.000Z"}')
    first.unmount()
    expect(readForecastBaselines()['ref-1']).toEqual({ account: 'A', reset })

    localStorage.setItem('dsh-opencode-go:quota-period:v2', JSON.stringify({
      'ref-1': { account: 'A', reset, start: new Date(periodStart).toISOString() },
    }))
    const second = render(<ForecastProbe usage={monthlyUsage(30, reset)} />)
    const parsed = JSON.parse(second.getByTestId('probe').textContent!) as MonthlyForecast
    expect(parsed.pace).toBeCloseTo(3)
    expect(parsed.projected).toBeCloseTo(90)
    expect(parsed.daysToLimit).toBeUndefined()
    second.unmount()

    render(<ForecastProbe usage={monthlyUsage(50, reset)} />)
    const risky = JSON.parse(screen.getByTestId('probe').textContent!) as MonthlyForecast
    expect(risky.projected).toBeCloseTo(150)
    expect(risky.daysToLimit).toBeCloseTo(10)
    nowSpy.mockRestore()
  })

  it('renders ForecastPanel null/pending/risk/limited states and ForecastSpark tones', () => {
    const { container, rerender } = render(<ForecastPanel forecast={undefined} t={t} />)
    expect(container.innerHTML).toBe('')
    rerender(<ForecastPanel forecast={{ percent: 20, resetsAt: '2026-04-01T00:00:00.000Z' }} t={t} />)
    expect(container.firstElementChild?.getAttribute('data-state')).toBe('pending')
    expect(screen.getByText(en.sidebarQuotaForecastPending)).toBeTruthy()

    rerender(<ForecastPanel forecast={{ percent: 50, resetsAt: '2026-04-01T00:00:00.000Z', projected: 150, pace: 5, daysToLimit: 9.2 }} t={t} compact />)
    expect(container.firstElementChild?.getAttribute('data-state')).toBe('risk')
    expect(screen.getByText('150%')).toBeTruthy()

    rerender(<ForecastPanel forecast={{ percent: 100, resetsAt: '2026-04-01T00:00:00.000Z' }} t={t} />)
    expect(container.firstElementChild?.getAttribute('data-state')).toBe('limited')
    expect(screen.getByText(en.usageLimited)).toBeTruthy()

    for (const state of ['ok', 'risk', 'limited', 'pending'] as const) {
      const svg = render(<ForecastSpark state={state} percent={40} projected={80} />)
      expect(svg.container.querySelector('line')).toBeTruthy()
      expect(svg.container.querySelectorAll('path')).toHaveLength(2)
      svg.unmount()
    }
  })
})
