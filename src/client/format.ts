const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()
const priceFormatters = new Map<string, Intl.NumberFormat>()
const usdAmountFormatters = new Map<string, Intl.NumberFormat>()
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

export function formatUsdAmount(amount: number, locale?: string): string {
  const whole = Number.isInteger(amount)
  const key = `${locale ?? ''}:${whole ? '0' : '2'}`
  let formatter = usdAmountFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2,
    })
    usdAmountFormatters.set(key, formatter)
  }
  return formatter.format(amount)
}

export function formatTokenCount(value: number, locale?: string): string {
  let formatter = tokenFormatters.get(locale ?? '')
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale)
    tokenFormatters.set(locale ?? '', formatter)
  }
  return formatter.format(value)
}

const kFormatters = new Map<string, Intl.NumberFormat>()

function formatKDecimal(k: number, locale?: string, maxDecimals = 1): string {
  const key = `${locale ?? ''}:${maxDecimals}`
  let formatter = kFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: maxDecimals })
    kFormatters.set(key, formatter)
  }
  return formatter.format(k)
}

export function formatContextKNumber(value: number, locale?: string, maxDecimals = 1): string {
  return formatKDecimal(Number((value / 1_000).toFixed(maxDecimals)), locale, maxDecimals)
}

export function formatContextK(value: number, locale?: string, maxDecimals = 1): string {
  return formatContextKNumber(value, locale, maxDecimals) + 'K'
}

/** Floor to maxDecimals in K so entering the displayed upper limit never exceeds the catalog cap. */
export function formatContextKFloor(value: number, locale?: string, maxDecimals = 1): string {
  const factor = 10 ** maxDecimals
  const floored = Math.floor((value * factor) / 1_000) / factor
  return formatKDecimal(floored, locale, maxDecimals) + 'K'
}

/** Ceil to maxDecimals in K so entering the displayed minimum always meets the lower bound. */
export function formatContextKCeil(value: number, locale?: string, maxDecimals = 1): string {
  const factor = 10 ** maxDecimals
  const ceiled = Math.ceil((value * factor) / 1_000) / factor
  return formatKDecimal(ceiled, locale, maxDecimals) + 'K'
}

/** Locale-safe ungrouped dot-decimal K value (floored) matching parseContextKInput syntax. */
export function formatContextKPlaceholder(value: number, maxDecimals = 1): string {
  const factor = 10 ** maxDecimals
  const floored = Math.floor((value * factor) / 1_000) / factor
  return String(floored)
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
