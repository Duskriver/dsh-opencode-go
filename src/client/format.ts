const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()
const priceFormatters = new Map<string, Intl.NumberFormat>()
const tokenFormatters = new Map<string, Intl.NumberFormat>()

export function formatTokenPrice(rate: number, locale?: string): string {
  let formatter = priceFormatters.get(locale ?? '')
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: 2, maximumFractionDigits: 4 })
    priceFormatters.set(locale ?? '', formatter)
  }
  return formatter.format(rate)
}

export function formatTokenCount(value: number, locale?: string): string {
  let formatter = tokenFormatters.get(locale ?? '')
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale)
    tokenFormatters.set(locale ?? '', formatter)
  }
  return formatter.format(value)
}

const DEFAULT_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric',
}

export function formatDateTime(
  value: number | string | Date,
  locale?: string,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = value instanceof Date ? value : new Date(value)
  const resolved = options ?? DEFAULT_DATE_TIME_OPTIONS
  const key = `${locale ?? ''}:${options ? JSON.stringify(options) : 'default'}`
  let fmt = dateTimeFormatters.get(key)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, resolved)
    dateTimeFormatters.set(key, fmt)
  }
  return fmt.format(date)
}

export function dayText(day: string, locale?: string): string {
  return formatDateTime(day + 'T00:00:00Z', locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}
