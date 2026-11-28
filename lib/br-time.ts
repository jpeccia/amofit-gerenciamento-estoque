/**
 * Day/month boundaries in the store's time zone (America/Sao_Paulo).
 *
 * The server runs in UTC (Vercel), so `new Date(y, m, d)` there means midnight UTC,
 * i.e. 21:00 in Brasília — sales after 21h would fall on "tomorrow". These helpers
 * return the real instant when the day/month starts in São Paulo.
 */
const TZ = 'America/Sao_Paulo'

interface Parts {
  y: number
  m: number
  d: number
  h: number
  min: number
  s: number
}

function zonedParts(date: Date): Parts {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const get = (type: string) => Number(fmt.formatToParts(date).find((p) => p.type === type)?.value)
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute'), s: get('second') }
}

/** Offset (ms) between São Paulo wall-clock time and UTC at the given instant (−3h today). */
function offsetMs(date: Date): number {
  const p = zonedParts(date)
  const wallAsUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s)
  return Math.round((wallAsUtc - date.getTime()) / 60000) * 60000
}

/** Instant of a São Paulo wall-clock date at 00:00. */
function zonedMidnight(y: number, m: number, d: number): Date {
  const guess = Date.UTC(y, m - 1, d)
  return new Date(guess - offsetMs(new Date(guess)))
}

/** Start of the São Paulo calendar day that contains `date`. */
export function startOfDayBR(date: Date = new Date()): Date {
  const p = zonedParts(date)
  return zonedMidnight(p.y, p.m, p.d)
}

/** Start of the São Paulo calendar month that contains `date`. */
export function startOfMonthBR(date: Date = new Date()): Date {
  const p = zonedParts(date)
  return zonedMidnight(p.y, p.m, 1)
}
