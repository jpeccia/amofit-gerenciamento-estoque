/**
 * Cash drawer math (pure functions, shared by the server and the screen).
 */

export const BILLS = [200, 100, 50, 20, 10, 5, 2] as const

export function round2(v: number): number {
  return Math.round(v * 100) / 100
}

/**
 * What should be in the drawer:
 * opening (fundo de troco) + cash received (sales paid in cash + fiados received in cash)
 * + money put in − money taken out.
 */
export function expectedCash(input: {
  opening: number
  cashReceived: number
  cashIn: number
  cashOut: number
}): number {
  return round2(input.opening + input.cashReceived + input.cashIn - input.cashOut)
}

/** Total of a bill-by-bill count plus coins. */
export function countTotal(bills: Record<string, number>, coins: number): number {
  let total = 0
  for (const value of BILLS) {
    const qty = Math.max(0, Math.floor(Number(bills[String(value)] || 0)))
    total += value * qty
  }
  return round2(total + (Number.isFinite(coins) && coins > 0 ? coins : 0))
}

/** Counted − expected (negative = falta, positive = sobra). */
export function cashDifference(counted: number, expected: number): number {
  return round2(counted - expected)
}

/** Lê um valor digitado no formato brasileiro ("1.234,56" ou "1234.56"). NaN se inválido. */
export function parseMoneyBR(value: string): number {
  const clean = String(value || '').trim().replace(/\s|R\$/g, '')
  if (!clean) return NaN
  const normalized = clean.includes(',') ? clean.replace(/\./g, '').replace(',', '.') : clean
  const n = Number(normalized)
  return Number.isFinite(n) ? n : NaN
}

/** Nome gravado no caixa que abriu sozinho na 1a venda (a tela do Caixa mostra um aviso). */
export const AUTO_OPENED_BY = 'Automático (1ª venda do dia)'

/** Observação gravada no fechamento automático (caixa esquecido aberto de um dia anterior). */
export const AUTO_CLOSED_NOTE = 'Fechado automaticamente: ninguém fechou o caixa no dia.'

/** O fechamento foi feito sozinho (sem contagem da gaveta)? */
export function isAutoClosed(c: { notes?: string | null }): boolean {
  return !!c.notes && c.notes.startsWith(AUTO_CLOSED_NOTE)
}
