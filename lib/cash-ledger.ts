/**
 * Records of money actually received (sale_payments), used by the cash drawer.
 *
 * Every function here is best-effort: it never throws. A failure is logged and the sale
 * (or fiado payment) that called it still goes through — selling must never break
 * because of the drawer bookkeeping.
 */
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm'
import { db, cashSchemaReady } from '@/lib/db'
import { cashClosures, cashSessions, salePayments } from '@/lib/db/schema'
import { startOfDayBR } from '@/lib/br-time'
import { AUTO_OPENED_BY } from '@/lib/cash-math'
import { autoCloseStaleSession } from '@/lib/cash-autoclose'


/**
 * Esqueceram de abrir o caixa? Na primeira venda (ou recebimento) sem caixa aberto, abre
 * um caixa do dia sozinho, com o fundo de troco igual ao valor contado no último
 * fechamento (o dinheiro que ficou na gaveta). Assim o dia tem registro de caixa.
 * Não mexe num caixa que já está aberto (nem num esquecido de outro dia).
 */
export async function ensureCashSessionOpen(userId: string): Promise<void> {
  try {
    if (!(await cashSchemaReady)) return
    // Caixa esquecido aberto de ontem: fecha sozinho antes de abrir o de hoje
    await autoCloseStaleSession(userId)
    await db.transaction(async (tx) => {
      // Duas vendas ao mesmo tempo não abrem dois caixas
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'cash-open:' + userId}))`)
      const [open] = await tx
        .select({ id: cashSessions.id })
        .from(cashSessions)
        .where(and(eq(cashSessions.userId, userId), eq(cashSessions.status, 'open')))
        .limit(1)
      if (open) return
      const [last] = await tx
        .select({ countedCash: cashClosures.countedCash, expectedCash: cashClosures.expectedCash, closedAt: cashClosures.closedAt })
        .from(cashClosures)
        .where(eq(cashClosures.userId, userId))
        .orderBy(desc(cashClosures.closedAt))
        .limit(1)
      // O caixa de hoje já foi fechado: não reabre sozinho (a conta do dia já foi conferida)
      if (last && last.closedAt.getTime() >= startOfDayBR().getTime()) return
      // Fundo = o que foi contado no último fechamento (ou o que deveria ter, se fechou sozinho)
      const opening =
        last?.countedCash != null ? Number(last.countedCash) : last?.expectedCash != null ? Number(last.expectedCash) : 0
      await tx.insert(cashSessions).values({
        userId,
        openingAmount: (Math.round(opening * 100) / 100).toFixed(2),
        openedByName: AUTO_OPENED_BY,
        status: 'open',
      })
    })
  } catch (err) {
    logFailure('abrir o caixa do dia automaticamente', err)
  }
}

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
