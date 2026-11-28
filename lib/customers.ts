/**
 * Clientes a partir do histórico de vendas (o app não tem cadastro de clientes:
 * a cliente "existe" porque o nome dela já apareceu numa venda). Funções puras.
 */

/** "Ána  Souza " → "ana souza" (sem acento, sem espaço sobrando, minúsculas). */
export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export interface CustomerSaleRow {
  id: number
  customerName: string | null
  createdAt: Date | string
  saleGroupId: string | null
  total: string
  amountPaid: string | null
  paymentStatus: string
}

export interface CustomerSummary {
  name: string
  /** Data da compra mais recente (ISO). */
  lastPurchase: string
  purchases: number
  /** Quanto ela deve em fiados em aberto. */
  owes: number
  /** WhatsApp salvo ("5511987654321"), se tiver. */
  phone?: string | null
}

/** Junta as vendas por cliente (ignorando maiúsculas e acentos), mais recentes primeiro. */
export function summarizeCustomers(rows: CustomerSaleRow[]): CustomerSummary[] {
  const map = new Map<string, { name: string; last: number; groups: Set<string>; owes: number }>()
  for (const r of rows) {
    const raw = r.customerName?.replace(/\s+/g, ' ').trim()
    if (!raw) continue
    const key = normalizeName(raw)
    const time = new Date(r.createdAt).getTime()
    const e = map.get(key) || { name: raw, last: 0, groups: new Set<string>(), owes: 0 }
    if (time >= e.last) {
      e.last = time
      e.name = raw // grafia da compra mais recente
    }
    e.groups.add(r.saleGroupId || `single-${r.id}`)
    if (r.paymentStatus === 'pending') e.owes += Math.max(0, Number(r.total) - Number(r.amountPaid || 0))
    map.set(key, e)
  }
  return [...map.values()]
    .map((e) => ({
      name: e.name,
      lastPurchase: new Date(e.last).toISOString(),
      purchases: e.groups.size,
      owes: Math.round(e.owes * 100) / 100,
    }))
    .sort((a, b) => b.lastPurchase.localeCompare(a.lastPurchase))
}

/** Clientes que combinam com o que foi digitado: começo do nome ou de um sobrenome primeiro. */
export function searchCustomers<T extends { name: string }>(list: T[], query: string, limit = 6): T[] {
  const q = normalizeName(query)
  if (!q) return list.slice(0, limit)
  const scored: { c: T; score: number }[] = []
  for (const c of list) {
    const n = normalizeName(c.name)
    if (n.startsWith(q)) scored.push({ c, score: 0 })
    else if (n.split(' ').some((w) => w.startsWith(q))) scored.push({ c, score: 1 })
    else if (n.includes(q)) scored.push({ c, score: 2 })
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((s) => s.c)
}
