'use server'

import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { and, desc, eq, gte, isNull } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db, cashSchemaReady } from '@/lib/db'
import { cashClosures, cashMovements, cashSessions, products, salePayments, sales } from '@/lib/db/schema'
import { startOfDayBR } from '@/lib/br-time'
import { computeMetricsFromMovements } from '@/lib/sales-metrics'
import { cashDifference, expectedCash, round2 } from '@/lib/cash-math'
import { autoCloseStaleSession } from '@/lib/cash-autoclose'
import type { CashClosure } from '@/lib/constants'

async function getUser() {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) throw new Error('Unauthorized')
  return { id: session.user.id, name: session.user.name }
}

type ActionResult<T = undefined> = { success: true; data?: T } | { success: false; error: string }

export type CashMovementType = 'colocar' | 'retirar'

export interface CashState {
  /** false quando as tabelas do caixa ainda não estão prontas (o app mostra um aviso). */
  available: boolean
  session: { id: number; openedAt: Date; openingAmount: number; openedByName: string | null } | null
  /** O caixa aberto é de um dia anterior (esqueceram de fechar). */
  stale: boolean
  /** Início do dia considerado (dia da abertura do caixa, ou hoje). */
  dayStart: Date
  /** Valor contado no último fechamento: sugestão de fundo de troco. */
  suggestedOpening: number | null
  /** Dinheiro recebido no dia (vendas pagas + fiados recebidos), por forma de pagamento. */
  received: { pix: number; cartao: number; dinheiro: number; outros: number; total: number }
  receivedCount: { pix: number; cartao: number; dinheiro: number }
  /** Fiados antigos recebidos no dia (já incluídos em `received`). */
  fiadoReceived: { total: number; dinheiro: number; count: number }
  fiadoPayments: { amount: number; method: string; createdAt: Date }[]
  /** Vendas fiadas feitas no dia (ainda a receber). */
  newFiado: { total: number; count: number }
  movements: { id: number; type: CashMovementType; amount: number; reason: string | null; createdAt: Date; createdByName: string | null }[]
  cashIn: number
  cashOut: number
  expectedCash: number
}

const EMPTY_STATE = (dayStart: Date): CashState => ({
  available: false,
  session: null,
  stale: false,
  dayStart,
  suggestedOpening: null,
  received: { pix: 0, cartao: 0, dinheiro: 0, outros: 0, total: 0 },
  receivedCount: { pix: 0, cartao: 0, dinheiro: 0 },
  fiadoReceived: { total: 0, dinheiro: 0, count: 0 },
  fiadoPayments: [],
  newFiado: { total: 0, count: 0 },
  movements: [],
  cashIn: 0,
  cashOut: 0,
  expectedCash: 0,
})

async function findOpenSession(userId: string) {
  const [open] = await db
    .select()
    .from(cashSessions)
    .where(and(eq(cashSessions.userId, userId), eq(cashSessions.status, 'open')))
    .orderBy(desc(cashSessions.openedAt))
    .limit(1)
  return open || null
}

/** Everything the "Caixa" screen needs for the current day. */
export async function getCashState(): Promise<CashState> {
  const today = startOfDayBR()
  try {
    const user = await getUser()
    const ready = await cashSchemaReady
    if (!ready) return EMPTY_STATE(today)

    // Caixa esquecido aberto de um dia anterior: fecha sozinho (23:59 daquele dia)
    await autoCloseStaleSession(user.id)

    const open = await findOpenSession(user.id)
    const lastClosure = await db
      .select({ countedCash: cashClosures.countedCash, expectedCash: cashClosures.expectedCash, closedAt: cashClosures.closedAt })
      .from(cashClosures)
      .where(eq(cashClosures.userId, user.id))
      .orderBy(desc(cashClosures.closedAt))
      .limit(1)
    // O caixa conta desde o início do dia da abertura; se o caixa já foi fechado nesse mesmo
    // dia (e reabriu depois), conta só a partir desse fechamento, para não contar duas vezes
    const baseDay = open ? startOfDayBR(open.openedAt) : today
    const lastClosedAt = lastClosure[0]?.closedAt
    const dayStart = lastClosedAt && lastClosedAt.getTime() > baseDay.getTime() ? lastClosedAt : baseDay

    const [payments, dayFiados, movements] = await Promise.all([
      db
        .select()
        .from(salePayments)
        .where(and(eq(salePayments.userId, user.id), isNull(salePayments.deletedAt), gte(salePayments.createdAt, dayStart))),
      db
        .select()
        .from(sales)
        .where(
          and(
            eq(sales.userId, user.id),
            eq(sales.type, 'sale'),
            eq(sales.paymentStatus, 'pending'),
            isNull(sales.deletedAt),
            isNull(sales.cashClosedAt),
            gte(sales.createdAt, dayStart)
          )
        ),
      open
        ? db.select().from(cashMovements).where(eq(cashMovements.sessionId, open.id)).orderBy(cashMovements.createdAt)
        : Promise.resolve([]),
    ])

    const received = { pix: 0, cartao: 0, dinheiro: 0, outros: 0, total: 0 }
    const receivedCount = { pix: 0, cartao: 0, dinheiro: 0 }
    const fiadoReceived = { total: 0, dinheiro: 0, count: 0 }
    const fiadoPayments: CashState['fiadoPayments'] = []
    for (const p of payments) {
      const v = Number(p.amount)
      received.total += v
      if (p.method === 'Pix') {
        received.pix += v
        receivedCount.pix++
      } else if (p.method === 'Cartão') {
        received.cartao += v
        receivedCount.cartao++
      } else if (p.method === 'Dinheiro') {
        received.dinheiro += v
        receivedCount.dinheiro++
      } else received.outros += v
      if (p.kind === 'fiado') {
        fiadoReceived.total += v
        fiadoReceived.count++
        if (p.method === 'Dinheiro') fiadoReceived.dinheiro += v
        fiadoPayments.push({ amount: v, method: p.method, createdAt: p.createdAt })
      }
    }

    const fiadoGroups = new Set<string>()
    let newFiadoTotal = 0
    for (const s of dayFiados) {
      newFiadoTotal += Number(s.total) - Number(s.amountPaid || 0)
      fiadoGroups.add(s.saleGroupId || `single-${s.id}`)
    }

    const moves = movements.map((m) => ({
      id: m.id,
      type: (m.type === 'retirar' ? 'retirar' : 'colocar') as CashMovementType,
      amount: Number(m.amount),
      reason: m.reason,
      createdAt: m.createdAt,
      createdByName: m.createdByName,
    }))
    const cashIn = round2(moves.filter((m) => m.type === 'colocar').reduce((s, m) => s + m.amount, 0))
    const cashOut = round2(moves.filter((m) => m.type === 'retirar').reduce((s, m) => s + m.amount, 0))
    const opening = open ? Number(open.openingAmount) : 0
    // Sugestão de fundo: o que foi contado (ou o que deveria ter, se o último fechou sozinho)
    const counted = lastClosure[0]?.countedCash ?? lastClosure[0]?.expectedCash

    return {
      available: true,
      session: open
        ? { id: open.id, openedAt: open.openedAt, openingAmount: opening, openedByName: open.openedByName }
        : null,
      stale: !!open && dayStart.getTime() < today.getTime(),
      dayStart,
      suggestedOpening: counted != null ? Number(counted) : null,
      received: {
        pix: round2(received.pix),
        cartao: round2(received.cartao),
        dinheiro: round2(received.dinheiro),
        outros: round2(received.outros),
        total: round2(received.total),
      },
      receivedCount,
      fiadoReceived: { total: round2(fiadoReceived.total), dinheiro: round2(fiadoReceived.dinheiro), count: fiadoReceived.count },
      fiadoPayments,
      newFiado: { total: round2(newFiadoTotal), count: fiadoGroups.size },
      movements: moves,
      cashIn,
      cashOut,
      expectedCash: expectedCash({ opening, cashReceived: received.dinheiro, cashIn, cashOut }),
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        service_name: 'cash-service',
        message: 'Falha ao carregar o estado do caixa',
        error: err instanceof Error ? err.message : String(err),
      })
    )
    return EMPTY_STATE(today)
  }
}

/** "Abrir caixa": registra o fundo de troco do dia. */
export async function openCashSession(openingAmount: number): Promise<ActionResult> {
  try {
    const user = await getUser()
    if (typeof openingAmount !== 'number' || !Number.isFinite(openingAmount) || openingAmount < 0) {
      return { success: false, error: 'INVALID_AMOUNT' }
    }
    if (!(await cashSchemaReady)) return { success: false, error: 'NOT_READY' }
    if (await findOpenSession(user.id)) return { success: false, error: 'ALREADY_OPEN' }
    await db.insert(cashSessions).values({
      userId: user.id,
      openingAmount: round2(openingAmount).toFixed(2),
      openedByName: user.name,
      status: 'open',
    })
    revalidatePath('/')
    return { success: true }
  } catch (err) {
    console.error('openCashSession', err)
    return { success: false, error: err instanceof Error && err.message === 'Unauthorized' ? 'UNAUTHORIZED' : 'SERVER_ERROR' }
  }
}

/** "Retirar dinheiro" / "Colocar dinheiro" da gaveta (sem ser venda). */
export async function addCashMovement(input: {
  type: CashMovementType
  amount: number
  reason?: string
}): Promise<ActionResult> {
  try {
    const user = await getUser()
    if (input.type !== 'colocar' && input.type !== 'retirar') return { success: false, error: 'INVALID_TYPE' }
    if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount <= 0) {
      return { success: false, error: 'INVALID_AMOUNT' }
    }
    if (!(await cashSchemaReady)) return { success: false, error: 'NOT_READY' }
    const open = await findOpenSession(user.id)
    if (!open) return { success: false, error: 'NO_SESSION' }
    await db.insert(cashMovements).values({
      userId: user.id,
      sessionId: open.id,
      type: input.type,
      amount: round2(input.amount).toFixed(2),
      reason: input.reason?.trim().slice(0, 120) || null,
      createdByName: user.name,
    })
    revalidatePath('/')
    return { success: true }
  } catch (err) {
    console.error('addCashMovement', err)
    return { success: false, error: 'SERVER_ERROR' }
  }
}

/**
 * Fecha o caixa aberto: guarda o resumo do dia (vendas, recebimentos por forma, gaveta
 * esperada x contada) e marca como fechadas só as vendas do dia desse caixa.
 */
export async function closeCashSession(input: {
  countedCash: number
  countDetail?: Record<string, number> & { coins?: number }
  checks?: Record<string, boolean>
  notes?: string
}): Promise<ActionResult<CashClosure>> {
  try {
    const user = await getUser()
    if (typeof input.countedCash !== 'number' || !Number.isFinite(input.countedCash) || input.countedCash < 0) {
      return { success: false, error: 'INVALID_AMOUNT' }
    }
    if (!(await cashSchemaReady)) return { success: false, error: 'NOT_READY' }

    const state = await getCashState()
    if (!state.session) return { success: false, error: 'NO_SESSION' }
    const session = state.session
    const now = new Date()

    const result = await db.transaction(async (tx) => {
      const daySales = await tx
        .select()
        .from(sales)
        .where(
          and(
            eq(sales.userId, user.id),
            isNull(sales.deletedAt),
            isNull(sales.cashClosedAt),
            gte(sales.createdAt, state.dayStart)
          )
        )
        .orderBy(desc(sales.createdAt))
      const userProducts = await tx
        .select({ id: products.id, costPrice: products.costPrice })
        .from(products)
        .where(eq(products.userId, user.id))
      const costMap = new Map<number, number>()
      for (const p of userProducts) if (p.costPrice) costMap.set(p.id, Number(p.costPrice))

      const metrics = computeMetricsFromMovements(daySales, costMap)
      const counted = round2(input.countedCash)
      const diff = cashDifference(counted, state.expectedCash)

      const [inserted] = await tx
        .insert(cashClosures)
        .values({
          userId: user.id,
          closedAt: now,
          openingDate: session.openedAt,
          closingDate: now,
          totalSales: metrics.totalSales.toFixed(2),
          totalPurchases: metrics.totalPurchases.toFixed(2),
          netBalance: metrics.netProfit.toFixed(2),
          totalCash: state.received.dinheiro.toFixed(2),
          totalPix: state.received.pix.toFixed(2),
          totalCard: state.received.cartao.toFixed(2),
          totalPending: state.newFiado.total.toFixed(2),
          itemsSold: metrics.itemsSold,
          salesCount: metrics.countSales,
          salesSnapshot: JSON.stringify(daySales.filter((s) => s.type === 'sale')),
          notes: input.notes?.trim() || null,
          sessionId: session.id,
          openingAmount: session.openingAmount.toFixed(2),
          cashIn: state.cashIn.toFixed(2),
          cashOut: state.cashOut.toFixed(2),
          fiadoReceived: state.fiadoReceived.total.toFixed(2),
          expectedCash: state.expectedCash.toFixed(2),
          countedCash: counted.toFixed(2),
          cashDifference: diff.toFixed(2),
          grossProfit: (metrics.totalSales - metrics.costOfSold).toFixed(2),
          countDetail: input.countDetail ? JSON.stringify(input.countDetail) : null,
          checks: input.checks ? JSON.stringify(input.checks) : null,
        })
        .returning()

      if (daySales.length > 0) {
        await tx
          .update(sales)
          .set({ cashClosedAt: now, cashClosureId: inserted.id })
          .where(
            and(
              eq(sales.userId, user.id),
              isNull(sales.deletedAt),
              isNull(sales.cashClosedAt),
              gte(sales.createdAt, state.dayStart)
            )
          )
      }

      await tx
        .update(cashSessions)
        .set({ status: 'closed', closedAt: now, closureId: inserted.id })
        .where(and(eq(cashSessions.id, session.id), eq(cashSessions.userId, user.id)))

      return inserted
    })

    revalidatePath('/')
    return { success: true, data: result as unknown as CashClosure }
  } catch (err) {
    console.error('closeCashSession', err)
    return { success: false, error: 'SERVER_ERROR' }
  }
}
