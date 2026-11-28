/**
 * Fecha sozinho o caixa esquecido aberto de um dia anterior (não é um arquivo 'use server':
 * recebe o userId e por isso não pode ser chamado direto pelo navegador).
 *
 * Roda na primeira vez que o app mexe no caixa no dia seguinte (abrir a tela do Caixa ou
 * registrar uma venda). O fechamento fica com a data/hora de 23:59:59 do último dia que o
 * caixa cobriu, sem contagem da gaveta (ninguém contou), e com o valor que deveria ter.
 * Best-effort: nunca lança erro, para não travar uma venda.
 */
import { and, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm'
import { db, cashSchemaReady } from '@/lib/db'
import { cashClosures, cashMovements, cashSessions, products, salePayments, sales } from '@/lib/db/schema'
import { startOfDayBR } from '@/lib/br-time'
import { computeMetricsFromMovements } from '@/lib/sales-metrics'
import { AUTO_CLOSED_NOTE, expectedCash, round2 } from '@/lib/cash-math'

export async function autoCloseStaleSession(userId: string): Promise<boolean> {
  try {
    if (!(await cashSchemaReady)) return false
    const today = startOfDayBR()
    return await db.transaction(async (tx) => {
      // Mesma trava da abertura automática: abrir e fechar nunca acontecem ao mesmo tempo
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'cash-open:' + userId}))`)
      const [open] = await tx
        .select()
        .from(cashSessions)
        .where(and(eq(cashSessions.userId, userId), eq(cashSessions.status, 'open')))
        .orderBy(desc(cashSessions.openedAt))
        .limit(1)
      if (!open) return false
      const openDay = startOfDayBR(open.openedAt)
      if (openDay.getTime() >= today.getTime()) return false // é o caixa de hoje: segue aberto
      // Se já houve um fechamento no mesmo dia (e o caixa reabriu), conta só depois dele
      const [prev] = await tx
        .select({ closedAt: cashClosures.closedAt })
        .from(cashClosures)
        .where(eq(cashClosures.userId, userId))
        .orderBy(desc(cashClosures.closedAt))
        .limit(1)
      const dayStart = prev && prev.closedAt.getTime() > openDay.getTime() ? prev.closedAt : openDay

      // Cobre do dia da abertura até o fim de ontem (vendas de hoje ficam para o caixa de hoje)
      const dayEnd = today
      const closeAt = new Date(dayEnd.getTime() - 1000) // 23:59:59 de ontem (horário de Brasília)

      const [payments, movements, daySales, userProducts] = await Promise.all([
        tx
          .select()
          .from(salePayments)
          .where(
            and(
              eq(salePayments.userId, userId),
              isNull(salePayments.deletedAt),
              gte(salePayments.createdAt, dayStart),
              lt(salePayments.createdAt, dayEnd)
            )
          ),
        tx.select().from(cashMovements).where(eq(cashMovements.sessionId, open.id)),
        tx
          .select()
          .from(sales)
          .where(
            and(
              eq(sales.userId, userId),
              isNull(sales.deletedAt),
              isNull(sales.cashClosedAt),
              gte(sales.createdAt, dayStart),
              lt(sales.createdAt, dayEnd)
            )
          )
          .orderBy(desc(sales.createdAt)),
        tx.select({ id: products.id, costPrice: products.costPrice }).from(products).where(eq(products.userId, userId)),
      ])

      const received = { pix: 0, cartao: 0, dinheiro: 0 }
      let fiadoReceived = 0
      for (const p of payments) {
        const v = Number(p.amount)
        if (p.method === 'Pix') received.pix += v
        else if (p.method === 'Cartão') received.cartao += v
        else if (p.method === 'Dinheiro') received.dinheiro += v
        if (p.kind === 'fiado') fiadoReceived += v
      }
      const cashIn = round2(movements.filter((m) => m.type === 'colocar').reduce((s, m) => s + Number(m.amount), 0))
      const cashOut = round2(movements.filter((m) => m.type === 'retirar').reduce((s, m) => s + Number(m.amount), 0))
      const opening = Number(open.openingAmount)
      const expected = expectedCash({ opening, cashReceived: received.dinheiro, cashIn, cashOut })

      const costMap = new Map<number, number>()
      for (const p of userProducts) if (p.costPrice) costMap.set(p.id, Number(p.costPrice))
      const metrics = computeMetricsFromMovements(daySales, costMap)
      const newFiado = daySales
        .filter((s) => s.type === 'sale' && s.paymentStatus === 'pending')
        .reduce((t, s) => t + Number(s.total) - Number(s.amountPaid || 0), 0)

      const [inserted] = await tx
        .insert(cashClosures)
        .values({
          userId,
          closedAt: closeAt,
          openingDate: open.openedAt,
          closingDate: closeAt,
          totalSales: metrics.totalSales.toFixed(2),
          totalPurchases: metrics.totalPurchases.toFixed(2),
          netBalance: metrics.netProfit.toFixed(2),
          totalCash: round2(received.dinheiro).toFixed(2),
          totalPix: round2(received.pix).toFixed(2),
          totalCard: round2(received.cartao).toFixed(2),
          totalPending: round2(newFiado).toFixed(2),
          itemsSold: metrics.itemsSold,
          salesCount: metrics.countSales,
          salesSnapshot: JSON.stringify(daySales.filter((s) => s.type === 'sale')),
          notes: AUTO_CLOSED_NOTE,
          sessionId: open.id,
          openingAmount: opening.toFixed(2),
          cashIn: cashIn.toFixed(2),
          cashOut: cashOut.toFixed(2),
          fiadoReceived: round2(fiadoReceived).toFixed(2),
          expectedCash: expected.toFixed(2),
          countedCash: null,
          cashDifference: null,
          grossProfit: (metrics.totalSales - metrics.costOfSold).toFixed(2),
          checks: JSON.stringify({ auto: true }),
        })
        .returning()

      if (daySales.length > 0) {
        await tx
          .update(sales)
          .set({ cashClosedAt: closeAt, cashClosureId: inserted.id })
          .where(
            and(
              eq(sales.userId, userId),
              isNull(sales.deletedAt),
              isNull(sales.cashClosedAt),
              gte(sales.createdAt, dayStart),
              lt(sales.createdAt, dayEnd)
            )
          )
      }
      await tx
        .update(cashSessions)
        .set({ status: 'closed', closedAt: closeAt, closureId: inserted.id })
        .where(eq(cashSessions.id, open.id))
      return true
    })
  } catch (err) {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        service_name: 'cash-autoclose',
        message: 'Falha ao fechar sozinho o caixa esquecido',
        error: err instanceof Error ? err.message : String(err),
      })
    )
    return false
  }
}
