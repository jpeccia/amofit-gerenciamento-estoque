/**
 * Records of money actually received (sale_payments), used by the cash drawer.
 *
 * Every function here is best-effort: it never throws. A failure is logged and the sale
 * (or fiado payment) that called it still goes through — selling must never break
 * because of the drawer bookkeeping.
 */
import { and, eq, isNull, or } from 'drizzle-orm'
import { db, cashSchemaReady } from '@/lib/db'
import { salePayments } from '@/lib/db/schema'

function logFailure(action: string, err: unknown) {
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      service_name: 'cash-ledger',
      message: `Falha ao ${action} (a venda segue normalmente)`,
      error: err instanceof Error ? err.message : String(err),
    })
  )
}

export async function recordPayment(input: {
  userId: string
  amount: number
  method: string
  /** 'troca': diferença de uma troca; pode ser negativa (dinheiro devolvido à cliente). */
  kind: 'venda' | 'fiado' | 'ajuste' | 'troca'
  saleId?: number | null
  saleGroupId?: string | null
  createdAt?: Date
}): Promise<void> {
  const amount = Math.round(input.amount * 100) / 100
  if (amount === 0 || Number.isNaN(amount)) return
  if (amount < 0 && input.kind !== 'troca') return
  try {
    await cashSchemaReady
    await db.insert(salePayments).values({
      userId: input.userId,
      amount: amount.toFixed(2),
      method: input.method,
      kind: input.kind,
      saleId: input.saleId ?? null,
      saleGroupId: input.saleGroupId ?? null,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    })
  } catch (err) {
    logFailure('registrar o pagamento recebido', err)
  }
}

/** Voids (soft-deletes) every payment of a sale group (or a single ungrouped sale). */
export async function voidPayments(userId: string, ref: { saleGroupId?: string | null; saleId?: number | null }): Promise<void> {
  const conditions = []
  if (ref.saleGroupId) conditions.push(eq(salePayments.saleGroupId, ref.saleGroupId))
  if (ref.saleId) conditions.push(eq(salePayments.saleId, ref.saleId))
  if (conditions.length === 0) return
  try {
    await cashSchemaReady
    await db
      .update(salePayments)
      .set({ deletedAt: new Date() })
      .where(and(eq(salePayments.userId, userId), isNull(salePayments.deletedAt), or(...conditions)))
  } catch (err) {
    logFailure('anular os pagamentos da venda desfeita', err)
  }
}
