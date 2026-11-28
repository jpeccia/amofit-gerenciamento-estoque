/**
 * Period-based sales analytics for the "Relatórios e análise" screen.
 * Pure functions (no React, no DB) so the same numbers feed the screen, the PDF and the CSV.
 */
import type { Movement } from '@/lib/constants'

export type PeriodKey = 'hoje' | 'semana' | 'mes' | 'mesAnterior' | 'personalizado' | 'geral'
export type BucketKind = 'turno' | 'dia' | 'semana' | 'mes'

/** Half-open range: start <= date < end. */
export interface DateRange {
  start: Date
  end: Date
}

export interface PeriodSpec {
  key: PeriodKey
  /** Short chip label, e.g. "Este mês". */
  label: string
  /** Full description, e.g. "Novembro de 2026 (até 27/11)". */
  title: string
  /** null = todo o tempo. */
  range: DateRange | null
  /** Same-length previous period to compare with (null when there is none). */
  prev: (DateRange & { label: string }) | null
  bucket: BucketKind
}

export const PERIOD_OPTIONS: { key: PeriodKey; label: string }[] = [
  { key: 'hoje', label: 'Hoje' },
  { key: 'semana', label: 'Esta semana' },
  { key: 'mes', label: 'Este mês' },
  { key: 'mesAnterior', label: 'Mês anterior' },
  { key: 'personalizado', label: 'Personalizado' },
  { key: 'geral', label: 'Todo o tempo' },
]

const DAY_MS = 24 * 60 * 60 * 1000

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

export function addDays(d: Date, n: number): Date {
  const x = new Date(d)
  x.setDate(x.getDate() + n)
  return x
}

/** Whole calendar days from a to b (b - a). */
export function daysBetween(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS)
}

function monthIndex(d: Date): number {
  return d.getFullYear() * 12 + d.getMonth()
}

function fmtDM(d: Date): string {
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(d)
}

function fmtDMY(d: Date): string {
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d)
}

function monthName(d: Date): string {
  return new Intl.DateTimeFormat('pt-BR', { month: 'long' }).format(d)
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function weekdayShort(d: Date): string {
  const w = new Intl.DateTimeFormat('pt-BR', { weekday: 'short' }).format(d).replace('.', '')
  return capitalize(w)
}

/** Parses "yyyy-mm-dd" (from <input type="date">) as a local date. */
export function parseInputDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

/** Formats a date as "yyyy-mm-dd" for <input type="date">. */
export function toInputDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * Resolves a period key into concrete date ranges.
 * "Este mês" and "Esta semana" compare against the same number of days of the previous
 * month/week, so a partial month is never compared with a full one.
 */
export function resolvePeriod(
  key: PeriodKey,
  now: Date = new Date(),
  custom?: { from: string; to: string }
): PeriodSpec {
  const today = startOfDay(now)
  const tomorrow = addDays(today, 1)

  if (key === 'hoje') {
    const yesterday = addDays(today, -1)
    return {
      key,
      label: 'Hoje',
      title: `Hoje, ${fmtDM(today)}`,
      range: { start: today, end: tomorrow },
      prev: { start: yesterday, end: today, label: 'ontem' },
      bucket: 'turno',
    }
  }

  if (key === 'semana') {
    const offset = (today.getDay() + 6) % 7 // segunda = 0
    const start = addDays(today, -offset)
    return {
      key,
      label: 'Esta semana',
      title: `Esta semana (${fmtDM(start)} a ${fmtDM(today)})`,
      range: { start, end: tomorrow },
      prev: { start: addDays(start, -7), end: addDays(tomorrow, -7), label: 'semana passada' },
      bucket: 'dia',
    }
  }

  if (key === 'mes') {
    const start = new Date(today.getFullYear(), today.getMonth(), 1)
    const prevStart = new Date(today.getFullYear(), today.getMonth() - 1, 1)
    const elapsed = daysBetween(start, tomorrow) // dias decorridos no mês, incluindo hoje
    const prevEndCandidate = addDays(prevStart, elapsed)
    const prevEnd = prevEndCandidate.getTime() > start.getTime() ? start : prevEndCandidate
    const lastPrevDay = addDays(prevEnd, -1).getDate()
    return {
      key,
      label: 'Este mês',
      title: `${capitalize(monthName(start))} de ${start.getFullYear()} (até ${fmtDM(today)})`,
      range: { start, end: tomorrow },
      prev: { start: prevStart, end: prevEnd, label: `1–${lastPrevDay} de ${monthName(prevStart)}` },
      bucket: 'semana',
    }
  }

  if (key === 'mesAnterior') {
    const start = new Date(today.getFullYear(), today.getMonth() - 1, 1)
    const end = new Date(today.getFullYear(), today.getMonth(), 1)
    const prevStart = new Date(today.getFullYear(), today.getMonth() - 2, 1)
    return {
      key,
      label: 'Mês anterior',
      title: `${capitalize(monthName(start))} de ${start.getFullYear()}`,
      range: { start, end },
      prev: { start: prevStart, end: start, label: monthName(prevStart) },
      bucket: 'semana',
    }
  }

  if (key === 'personalizado') {
    const fromDate = (custom && parseInputDate(custom.from)) || addDays(today, -6)
    const toDate = (custom && parseInputDate(custom.to)) || today
    const [a, b] = fromDate.getTime() <= toDate.getTime() ? [fromDate, toDate] : [toDate, fromDate]
    const start = startOfDay(a)
    const end = addDays(startOfDay(b), 1)
    const length = daysBetween(start, end)
    const prevStart = addDays(start, -length)
    return {
      key,
      label: 'Personalizado',
      title: `${fmtDMY(start)} a ${fmtDMY(addDays(end, -1))}`,
      range: { start, end },
      prev: { start: prevStart, end: start, label: `${fmtDM(prevStart)} a ${fmtDM(addDays(start, -1))}` },
      bucket: length <= 14 ? 'dia' : length <= 92 ? 'semana' : 'mes',
    }
  }

  return {
    key: 'geral',
    label: 'Todo o tempo',
    title: 'Todo o tempo',
    range: null,
    prev: null,
    bucket: 'mes',
  }
}

/** Keeps rows created inside the range (all rows when range is null). */
export function filterByRange<T extends { createdAt: Date | string }>(rows: T[], range: DateRange | null): T[] {
  if (!range) return rows
  const s = range.start.getTime()
  const e = range.end.getTime()
  return rows.filter((r) => {
    const t = new Date(r.createdAt).getTime()
    return t >= s && t < e
  })
}

export interface PeriodKpis {
  /** Faturamento (soma dos totais). */
  valor: number
  /** Número de vendas (agrupadas por saleGroupId). */
  vendas: number
  pecas: number
  ticket: number
  /** Custo das peças vendidas. */
  custo: number
  /** Lucro bruto = valor − custo das peças vendidas. */
  bruto: number
  /** Margem bruta em % do faturamento. */
  margem: number
}

export function computeKpis(sales: Movement[], costByProduct: Map<number, number>): PeriodKpis {
  const groups = new Set<string>()
  let valor = 0
  let pecas = 0
  let custo = 0
  for (const s of sales) {
    if (s.type !== 'sale') continue
    groups.add(s.saleGroupId || `single-${s.id}`)
    valor += Number(s.total)
    pecas += s.quantity
    const unit = s.unitCost ? Number(s.unitCost) : s.productId ? costByProduct.get(s.productId) ?? 0 : 0
    custo += unit * s.quantity
  }
  const vendas = groups.size
  const bruto = valor - custo
  return {
    valor,
    vendas,
    pecas,
    ticket: vendas > 0 ? valor / vendas : 0,
    custo,
    bruto,
    margem: valor > 0 ? (bruto / valor) * 100 : 0,
  }
}

/** % change from prev to cur, or null when there is nothing to compare with. */
export function percentChange(cur: number, prev: number): number | null {
  if (!Number.isFinite(prev) || prev <= 0) return null
  return ((cur - prev) / prev) * 100
}

export interface Bucket {
  label: string
  cur: number
  prev: number
}

/**
 * Splits current and previous sales into aligned buckets (turno, dia, semana or mês) so
 * bucket i of the current period is compared with bucket i of the previous one.
 */
export function buildBuckets(
  spec: PeriodSpec,
  cur: Movement[],
  prev: Movement[],
  now: Date = new Date()
): Bucket[] {
  const curSales = cur.filter((s) => s.type === 'sale')
  const prevSales = prev.filter((s) => s.type === 'sale')

  let labels: string[] = []
  let idxCur: (d: Date) => number = () => -1
  let idxPrev: (d: Date) => number = () => -1

  if (spec.bucket === 'turno') {
    labels = ['Manhã', 'Tarde', 'Noite']
    const byHour = (d: Date) => (d.getHours() < 12 ? 0 : d.getHours() < 18 ? 1 : 2)
    idxCur = byHour
    idxPrev = byHour
  } else if (spec.bucket === 'dia' && spec.range) {
    const start = spec.range.start
    const count = daysBetween(start, spec.range.end)
    labels = Array.from({ length: count }, (_, i) => {
      const d = addDays(start, i)
      return spec.key === 'semana' ? `${weekdayShort(d)} ${d.getDate()}` : fmtDM(d)
    })
    idxCur = (d) => daysBetween(start, d)
    const prevStart = spec.prev?.start
    idxPrev = (d) => (prevStart ? daysBetween(prevStart, d) : -1)
  } else if (spec.bucket === 'semana' && spec.range) {
    const start = spec.range.start
    const days = daysBetween(start, spec.range.end)
    const count = Math.ceil(days / 7)
    const sameMonth = spec.key === 'mes' || spec.key === 'mesAnterior'
    labels = Array.from({ length: count }, (_, i) => {
      const a = addDays(start, i * 7)
      const b = addDays(start, Math.min(i * 7 + 6, days - 1))
      return sameMonth ? `${a.getDate()}–${b.getDate()}` : fmtDM(a)
    })
    idxCur = (d) => Math.floor(daysBetween(start, d) / 7)
    const prevStart = spec.prev?.start
    idxPrev = (d) => (prevStart ? Math.floor(daysBetween(prevStart, d) / 7) : -1)
  } else {
    // mês: todo o tempo ou personalizado longo
    const firstSale = curSales.reduce<Date | null>((min, s) => {
      const d = new Date(s.createdAt)
      return !min || d < min ? d : min
    }, null)
    const startDate = spec.range ? spec.range.start : firstSale || now
    const endDate = spec.range ? addDays(spec.range.end, -1) : now
    let startM = monthIndex(startDate)
    const endM = monthIndex(endDate)
    if (endM - startM > 11) startM = endM - 11 // no máximo 12 meses no gráfico
    const multiYear = Math.floor(startM / 12) !== Math.floor(endM / 12)
    labels = Array.from({ length: endM - startM + 1 }, (_, i) => {
      const m = startM + i
      const d = new Date(Math.floor(m / 12), m % 12, 1)
      const short = capitalize(new Intl.DateTimeFormat('pt-BR', { month: 'short' }).format(d).replace('.', ''))
      return multiYear ? `${short}/${String(d.getFullYear()).slice(2)}` : short
    })
    idxCur = (d) => monthIndex(d) - startM
    const prevStartM = spec.prev ? monthIndex(spec.prev.start) : null
    idxPrev = (d) => (prevStartM === null ? -1 : monthIndex(d) - prevStartM)
  }

  const buckets: Bucket[] = labels.map((label) => ({ label, cur: 0, prev: 0 }))
  for (const s of curSales) {
    const i = idxCur(new Date(s.createdAt))
    if (i >= 0 && i < buckets.length) buckets[i].cur += Number(s.total)
  }
  for (const s of prevSales) {
    const i = idxPrev(new Date(s.createdAt))
    if (i >= 0 && i < buckets.length) buckets[i].prev += Number(s.total)
  }
  return buckets
}

export interface TopProduct {
  name: string
  qty: number
  revenue: number
}

export function topProducts(sales: Movement[], limit = 5): TopProduct[] {
  const map = new Map<string, TopProduct>()
  for (const s of sales) {
    if (s.type !== 'sale') continue
    const e = map.get(s.productName) || { name: s.productName, qty: 0, revenue: 0 }
    e.qty += s.quantity
    e.revenue += Number(s.total)
    map.set(s.productName, e)
  }
  return Array.from(map.values())
    .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
    .slice(0, limit)
}

export interface PaymentShare {
  method: string
  value: number
  pct: number
}

/** Partes de cada venda com pagamento dividido: saleGroupId → [{ forma, valor }]. */
export type SplitParts = Record<string, { method: string; amount: number }[]>

/**
 * Quanto foi vendido em cada forma de pagamento. Venda dividida ("Pix + Dinheiro") é repartida
 * pelo valor real de cada parte (quando conhecido) ou em partes iguais entre as formas.
 */
export function paymentBreakdown(sales: Movement[], splits: SplitParts = {}): PaymentShare[] {
  const map = new Map<string, number>([
    ['Pix', 0],
    ['Cartão', 0],
    ['Dinheiro', 0],
  ])
  const add = (method: string, v: number) => map.set(method, (map.get(method) || 0) + v)
  let total = 0
  for (const s of sales) {
    if (s.type !== 'sale') continue
    const v = Number(s.total)
    total += v
    if (s.paymentMethod.includes(' + ')) {
      const parts = (s.saleGroupId && splits[s.saleGroupId]) || []
      const sum = parts.reduce((t, p) => t + p.amount, 0)
      if (sum > 0) {
        for (const p of parts) add(p.method, (v * p.amount) / sum)
      } else {
        const methods = s.paymentMethod.split(' + ').map((m) => m.trim()).filter(Boolean)
        for (const m of methods) add(m, v / methods.length)
      }
    } else {
      add(s.paymentMethod, v)
    }
  }
  return Array.from(map.entries())
    .map(([method, value]) => ({ method, value, pct: total > 0 ? (value / total) * 100 : 0 }))
    .sort((a, b) => b.value - a.value)
}

export interface FiadoCliente {
  name: string
  remaining: number
  since: Date
}

export interface FiadosResumo {
  total: number
  clients: number
  rows: FiadoCliente[]
}

/** All open fiados (not limited to a period), grouped by customer, largest first. */
export function openFiados(allSales: Movement[]): FiadosResumo {
  const map = new Map<string, FiadoCliente>()
  for (const s of allSales) {
    if (s.type !== 'sale' || s.paymentStatus !== 'pending') continue
    const remaining = Number(s.total) - Number(s.amountPaid || 0)
    if (remaining <= 0) continue
    const name = s.customerName?.trim() || 'Cliente sem nome'
    const created = new Date(s.createdAt)
    const e = map.get(name) || { name, remaining: 0, since: created }
    e.remaining += remaining
    if (created < e.since) e.since = created
    map.set(name, e)
  }
  const rows = Array.from(map.values()).sort((a, b) => b.remaining - a.remaining)
  return { total: rows.reduce((s, r) => s + r.remaining, 0), clients: rows.length, rows }
}

/** Everything the screen shows for a period; the PDF and the CSV are generated from this. */
export interface AnalysisReport {
  periodTitle: string
  compareLabel: string | null
  kpis: { label: string; value: string; delta: string | null }[]
  buckets: { label: string; cur: number; prev: number | null }[]
  top: TopProduct[]
  payments: PaymentShare[]
  fiados: FiadosResumo
  sales: Movement[]
}
