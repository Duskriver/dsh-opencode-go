export type AnalyticsIconName = 'close' | 'refresh' | 'chart' | 'chevronDown' | 'chevronRight' | 'filter'

export function AnalyticsIcon({ name }: { name: AnalyticsIconName }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'close' ? (
        <path d="m5 5 10 10M15 5 5 15" />
      ) : name === 'refresh' ? (
        <>
          <path d="M16.5 9A6.5 6.5 0 1 1 14 4.8" />
          <path d="M16.5 3v4h-4" />
        </>
      ) : name === 'chevronDown' ? (
        <path d="m6 8 4 4 4-4" />
      ) : name === 'chevronRight' ? (
        <path d="m8 6 4 4-4 4" />
      ) : name === 'filter' ? (
        <path d="M3 5h14M6 10h8M8.5 15h3" />
      ) : (
        <path d="M3 3v14h14M6 13V9m4 4V5m4 8V7" />
      )}
    </svg>
  )
}
