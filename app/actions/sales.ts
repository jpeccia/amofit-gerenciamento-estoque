'use server'

import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { products, sales, cashClosures, storeCredits, storeCreditUses } from '@/lib/db/schema'
import { and, desc, eq, gte, isNull, isNotNull, sql, inArray } from 'drizzle-orm'
import { summarizeCustomers, type CustomerSummary } from '@/lib/customers'
import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { PAYMENT_METHODS, type CashClosure, type Movement, type Summary } from '@/lib/constants'
import { randomUUID } from 'crypto'
import { startOfDayBR, startOfMonthBR } from '@/lib/br-time'
import { computeMetricsFromMovements } from '@/lib/sales-metrics'
import { cashSchemaReady, exchangeSchemaReady } from '@/lib/db'
import { ensureCashSessionOpen, recordPayment, voidPayments } from '@/lib/cash-ledger'
import { restoreCreditUses } from '@/lib/store-credit'

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) throw new Error('Unauthorized')
  return session.user.id
}

/**
 * Splits `totalCents` across items proportionally to `weights` (largest remainder method),
 * so the parts are whole cents and always add up to exactly `totalCents`.
 */
function distributeCents(totalCents: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0)
  if (totalCents <= 0 || sum <= 0) return weights.map(() => 0)
  const raw = weights.map((w) => (totalCents * w) / sum)
  const parts = raw.map((r) => Math.floor(r))
  let rest = totalCents - parts.reduce((s, p) => s + p, 0)
  const order = raw.map((r, i) => ({ i, frac: r - parts[i] })).sort((a, b) => b.frac - a.frac)
  for (const { i } of order) {
    if (rest <= 0) break
    parts[i] += 1
    rest -= 1
  }
  return parts
}

/**
 * Registers a sale of one or more products under a single transaction.
 * Decreases the stock quantity for each product and logs corresponding sale movements.
 *
 * @param input Contain the items list and the payment method used for the sale.
 * @returns A promise resolving to a success indicator or standard API error response.
 */


    export async function registerSale(input: {
  items: {
    productId?: number | null
    quantity: number
    color?: string
    name?: string
    category?: string
    size?: string
    price?: number
    sku?: string
  }[]
  paymentMethod: string
  installments?: number
  paymentStatus?: string
  customerName?: string
  /** Desconto total da venda em R$ (distribuído entre os itens). */
  discount?: number
  /** Parte paga com vale-troca (o resto vai na forma de pagamento escolhida). */
  storeCredit?: { creditId: number; amount: number }
  /**
   * Pagamento dividido (ex.: Pix + Dinheiro). Venda paga: as partes + o vale somam o total.
   * Fiado: as partes são a entrada paga agora; o resto fica devendo.
   */
  payments?: { method: string; amount: number }[]
}): Promise<{
  success: boolean
  error?: {
    error: string
    message: string
    statusCode: number
  }
}> {
  const saleGroupId = randomUUID()
  let userId: string
  try {
    userId = await getUserId()
  } catch (err) {
    const internalLog = {
      type: 'https://errors.amofit.com.br/unauthorized',
      title: 'Unauthorized Access',
      detail: 'Authentication required to register sale',
      instance: '/app/actions/sales/registerSale',
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }
    console.error(
      JSON.stringify({
        level: 'error',
        service_name: 'sales-service',
        message: 'Authentication failure in registerSale',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )
    return {
      success: false,
      error: {
        error: 'Unauthorized',
        message: 'AUTH_003',
        statusCode: 401,
      },
    }
  }

  if (!input.items || input.items.length === 0) {
    return {
      success: false,
      error: {
        error: 'BadRequest',
        message: 'SALES_REGISTER_400',
        statusCode: 400,
      },
    }
  }

  const credit = input.storeCredit
  // Pagamento dividido: cada parte numa forma (Pix, Cartão, Dinheiro)
  const parts = input.payments && input.payments.length > 0 ? input.payments : null
  const partsOk =
    !parts ||
    (parts.length <= 4 &&
      parts.every(
        (p) => PAYMENT_METHODS.includes(p.method as any) && typeof p.amount === 'number' && Number.isFinite(p.amount) && p.amount > 0
      ))
  const isPendingSale = (input.paymentStatus || 'paid') === 'pending'
  // Venda paga dividida guarda "Pix + Dinheiro"; fiado com entrada guarda a forma prevista para o resto
  const storedMethod =
    parts && !isPendingSale ? Array.from(new Set(parts.map((p) => p.method))).join(' + ') : input.paymentMethod
  const methodOk =
    partsOk &&
    (PAYMENT_METHODS.includes(input.paymentMethod as any) ||
      (input.paymentMethod === 'Vale-troca' && !!credit) ||
      (!!parts && !isPendingSale))
  if (!methodOk) {
    return {
      success: false,
      error: {
        error: 'BadRequest',
        message: 'SALES_REGISTER_400',
        statusCode: 400,
      },
    }
  }
  if (credit) {
    const badCredit =
      typeof credit.creditId !== 'number' || typeof credit.amount !== 'number' || !(credit.amount > 0)
    if (badCredit || !(await exchangeSchemaReady)) {
      return { success: false, error: { error: 'BadRequest', message: 'SALES_REGISTER_CREDIT', statusCode: 400 } }
    }
  }

  if (
    input.discount !== undefined &&
    (typeof input.discount !== 'number' || Number.isNaN(input.discount) || input.discount < 0)
  ) {
    return {
      success: false,
      error: {
        error: 'BadRequest',
        message: 'SALES_REGISTER_400',
        statusCode: 400,
      },
    }
  }

  for (const item of input.items) {
    if (item.productId !== null && item.productId !== undefined && item.productId > 0) {
      if (typeof item.productId !== 'number') {
        return {
          success: false,
          error: {
            error: 'BadRequest',
            message: 'SALES_REGISTER_400',
            statusCode: 400,
          },
        }
      }
    } else {
      // Validate custom item details
      if (typeof item.name !== 'string' || !item.name.trim()) {
        return {
          success: false,
          error: {
            error: 'BadRequest',
            message: 'SALES_REGISTER_400',
            statusCode: 400,
          },
        }
      }
      if (typeof item.price !== 'number' || item.price <= 0) {
        return {
          success: false,
          error: {
            error: 'BadRequest',
            message: 'SALES_REGISTER_400',
            statusCode: 400,
          },
        }
      }
    }

    if (
      typeof item.quantity !== 'number' ||
      item.quantity < 1 ||
      !Number.isInteger(item.quantity)
    ) {
      return {
        success: false,
        error: {
          error: 'BadRequest',
          message: 'SALES_REGISTER_400',
          statusCode: 400,
        },
      }
    }
  }

  try {
    // Dinheiro recebido na hora, por forma de pagamento (para o caixa)
    let ledger: { method: string; amount: number }[] = []
    await db.transaction(async (tx) => {
      const lines: {
        item: (typeof input.items)[number]
        isCustom: boolean
        qty: number
        productName: string
        category: string
        size: string
        unitPrice: number
        sku: string | null
        unitCost: string | null
      }[] = []

      for (const item of input.items) {
        const qty = item.quantity
        const isCustom = item.productId === null || item.productId === undefined || item.productId <= 0

        let productName = item.name || ''
        let category = item.category || 'Outros'
        let size = item.size || 'M'
        let unitPrice = item.price || 0
        let sku = item.sku || null
        let unitCost: string | null = null

        if (!isCustom) {
          const [product] = await tx
            .select()
            .from(products)
            .where(
              and(eq(products.id, item.productId!), eq(products.userId, userId))
            )

          if (!product) {
            throw new Error('PRODUCT_NOT_FOUND')
          }

          productName = product.name
          category = product.category
          size = product.size
          unitPrice = Number(product.price)
          sku = product.sku || null
          unitCost = product.costPrice || null

          const updated = await tx
            .update(products)
            .set({ quantity: sql`${products.quantity} - ${qty}` })
            .where(
              and(
                eq(products.id, product.id),
                eq(products.userId, userId),
                gte(products.quantity, qty)
              )
            )
            .returning()

          if (updated.length === 0) {
            throw new Error('INSUFFICIENT_STOCK')
          }
        }

        lines.push({ item, isCustom, qty, productName, category, size, unitPrice, sku, unitCost })
      }

      // Desconto: distribuído entre os itens na proporção do valor de cada um, em centavos,
      // para a soma dos totais bater exatamente com (subtotal − desconto).
      const lineCents = lines.map((l) => Math.round(l.unitPrice * 100) * l.qty)
      const subtotalCents = lineCents.reduce((s, c) => s + c, 0)
      const discountCents = Math.min(subtotalCents, Math.round((input.discount || 0) * 100))
      const discountShares = distributeCents(discountCents, lineCents)
      const totalCents = subtotalCents - discountCents
      const netLineCents = lineCents.map((c, i) => c - discountShares[i])

      // Vale-troca: baixa o saldo do vale dentro da mesma transação da venda
      let creditCents = 0
      if (credit) {
        creditCents = Math.round(credit.amount * 100)
        if (creditCents > totalCents) throw new Error('CREDIT_EXCEEDS_TOTAL')
        const [row] = await tx
          .select()
          .from(storeCredits)
          .where(and(eq(storeCredits.id, credit.creditId), eq(storeCredits.userId, userId), isNull(storeCredits.deletedAt)))
          .for('update')
        if (!row || row.status !== 'ativo') throw new Error('CREDIT_NOT_FOUND')
        const balanceCents = Math.round(Number(row.balance) * 100)
        if (balanceCents < creditCents) throw new Error('CREDIT_LOW_BALANCE')
        const left = balanceCents - creditCents
        await tx
          .update(storeCredits)
          .set({ balance: (left / 100).toFixed(2), status: left === 0 ? 'usado' : 'ativo' })
          .where(eq(storeCredits.id, row.id))
        await tx.insert(storeCreditUses).values({
          userId,
          creditId: row.id,
          saleGroupId,
          amount: (creditCents / 100).toFixed(2),
        })
        if (input.paymentMethod === 'Vale-troca' && creditCents < totalCents && (input.paymentStatus || 'paid') === 'paid') {
          throw new Error('CREDIT_NOT_ENOUGH')
        }
      }

      // Partes do pagamento dividido (em centavos)
      const partCents = parts ? parts.map((p) => ({ method: p.method, cents: Math.round(p.amount * 100) })) : null
      const moneyCents = partCents ? partCents.reduce((s, p) => s + p.cents, 0) : 0
      if (partCents) {
        if (!isPendingSale && creditCents + moneyCents !== totalCents) throw new Error('PAYMENTS_MISMATCH')
        if (isPendingSale && creditCents + moneyCents > totalCents) throw new Error('PAYMENTS_MISMATCH')
      }

      // Fiado pago inteiro (com vale e/ou entrada) vira venda paga
      const initialStatus = isPendingSale && creditCents + moneyCents >= totalCents ? 'paid' : input.paymentStatus || 'paid'
      const paidCents = initialStatus === 'paid' ? totalCents : creditCents + moneyCents
      const paidShares = distributeCents(paidCents, netLineCents)
      // Para o caixa entra só o que foi pago em dinheiro/Pix/cartão (o vale não é dinheiro novo)
      if (partCents) {
        ledger = partCents.map((p) => ({ method: p.method, amount: p.cents / 100 }))
      } else if (initialStatus === 'paid' && totalCents - creditCents > 0) {
        ledger = [{ method: input.paymentMethod, amount: (totalCents - creditCents) / 100 }]
      }

      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]
        const lineTotal = netLineCents[i] / 100
        const chargedUnitPrice = lineTotal / l.qty
        const amountPaid = paidShares[i] / 100

        await tx.insert(sales).values({
          userId,
          productId: l.isCustom ? null : l.item.productId,
          productName: l.productName,
          category: l.category,
          size: l.size,
          quantity: l.qty,
          unitPrice: chargedUnitPrice.toFixed(2),
          unitCost: l.unitCost,
          total: lineTotal.toFixed(2),
          paymentMethod: storedMethod,
          color: l.item.color || null,
          installments: input.installments || 1,
          paymentStatus: initialStatus,
          customerName: input.customerName || null,
          sku: l.sku,
          amountPaid: amountPaid.toFixed(2),
          paidAt: amountPaid > 0 ? new Date() : null,
          type: 'sale',
          saleGroupId,
        })
      }
    })

    // Esqueceram de abrir o caixa? A primeira venda do dia abre sozinha
    await ensureCashSessionOpen(userId)
    // Dinheiro recebido na hora, para o caixa (nunca impede a venda se falhar)
    for (const part of ledger) {
      await recordPayment({ userId, amount: part.amount, method: part.method, kind: 'venda', saleGroupId })
    }

    revalidatePath('/')
    return { success: true }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : ''
    if (errorMsg.startsWith('CREDIT_') || errorMsg === 'PAYMENTS_MISMATCH') {
      return { success: false, error: { error: 'Conflict', message: errorMsg, statusCode: 409 } }
    }
    const isNotFound = errorMsg === 'PRODUCT_NOT_FOUND'
    const isInsufficient = errorMsg === 'INSUFFICIENT_STOCK'

    const errorStatus = isNotFound
      ? 'NotFound'
      : isInsufficient
      ? 'Conflict'
      : 'InternalServerError'
    const errorCode = isNotFound
      ? 'SALES_REGISTER_404'
      : isInsufficient
      ? 'SALES_REGISTER_409'
      : 'SALES_REGISTER_500'
    const statusCode = isNotFound ? 404 : isInsufficient ? 409 : 500

    const internalLog = {
      type: `https://errors.amofit.com.br/${errorStatus.toLowerCase()}`,
      title: 'Sales Registration Error',
      detail: `Failed to register sale: ${errorMsg}`,
      instance: '/app/actions/sales/registerSale',
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }

    console.error(
      JSON.stringify({
        level: 'error',
        service_name: 'sales-service',
        message: 'Database transaction failed in registerSale',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )

    return {
      success: false,
      error: {
        error: errorStatus,
        message: errorCode,
        statusCode,
      },
    }
  }
}

export async function registerReturn(input: {
  productId: number
  quantity: number
}) {
  const userId = await getUserId()
  const qty = Math.max(1, Math.floor(input.quantity))

  if (typeof input.productId !== 'number' || input.productId <= 0) {
    throw new Error('Produto inválido')
  }
  if (
    typeof input.quantity !== 'number' ||
    input.quantity < 1 ||
    !Number.isInteger(input.quantity)
  ) {
    throw new Error('Quantidade inválida')
  }

  await db.transaction(async (tx) => {
    const [product] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, input.productId), eq(products.userId, userId)))

    if (!product) {
      throw new Error('Produto não encontrado')
    }

    await tx
      .update(products)
      .set({ quantity: sql`${products.quantity} + ${qty}` })
      .where(and(eq(products.id, product.id), eq(products.userId, userId)))

    await tx.insert(sales).values({
      userId,
      productId: product.id,
      productName: product.name,
      category: product.category,
      size: product.size,
      quantity: qty,
      unitPrice: Number(product.price).toFixed(2),
      unitCost: product.costPrice || null,
      total: '0.00',
      paymentMethod: '—',
      type: 'return',
    })
  })

  revalidatePath('/')
}

// computeMetricsFromMovements vive em lib/sales-metrics.ts (usado também pelo caixa)

/**
 * Retrieves the daily summary metrics for currently unclosed transactions of the authenticated user.
 *
 * @returns A promise resolving to the summary metrics object.
 */
export async function getTodaySummary(): Promise<Summary> {
  try {
    const userId = await getUserId()
    // Início do dia no fuso de São Paulo (o servidor roda em UTC)
    const todayStart = startOfDayBR()

    const [todayMovements, userProducts] = await Promise.all([
      db
        .select({
          id: sales.id,
          productId: sales.productId,
          type: sales.type,
          total: sales.total,
          quantity: sales.quantity,
          unitCost: sales.unitCost,
          paymentMethod: sales.paymentMethod,
          paymentStatus: sales.paymentStatus,
          amountPaid: sales.amountPaid,
          saleGroupId: sales.saleGroupId,
        })
        .from(sales)
        .where(
          and(
            eq(sales.userId, userId),
            isNull(sales.deletedAt),
            isNull(sales.cashClosedAt),
            gte(sales.createdAt, todayStart)
          )
        ),
      db
        .select({
          id: products.id,
          costPrice: products.costPrice,
        })
        .from(products)
        .where(eq(products.userId, userId)),
    ])

    const costMap = new Map<number, number>()
    for (const p of userProducts) {
      if (p.costPrice) {
        costMap.set(p.id, Number(p.costPrice))
      }
    }

    return computeMetricsFromMovements(todayMovements, costMap)
  } catch (err) {
    const internalLog = {
      type: 'https://errors.amofit.com.br/database-connection-error',
      title: 'Database connection failed',
      detail: 'Falling back to empty summary data during query failure',
      instance: '/app/actions/sales/getTodaySummary',
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }
    console.error(
      JSON.stringify({
        level: 'warn',
        service_name: 'sales-service',
        message: 'Returning empty summary because database query failed',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )
    return {
      totalSales: 0,
      totalPurchases: 0,
      netProfit: 0,
      countSales: 0,
      countReturns: 0,
      itemsSold: 0,
      totalPending: 0,
      paymentBreakdown: {
        Pix: 0,
        'Cartão': 0,
        Dinheiro: 0,
      },
      costOfSold: 0,
      restockPurchases: 0,
    }
  }
}

/**
 * Retrieves the sales summary for the current calendar month.
 * Unlike getTodaySummary, it is based on createdAt and ignores cash closures,
 * so closing the daily register never resets these month-to-date totals.
 *
 * @returns A promise resolving to the month's total sales, net profit, items sold and sales count.
 */
export type PeriodSummary = {
  totalSales: number
  netProfit: number
  costOfSold: number
  itemsSold: number
  countSales: number
}

const EMPTY_PERIOD_SUMMARY: PeriodSummary = {
  totalSales: 0,
  netProfit: 0,
  costOfSold: 0,
  itemsSold: 0,
  countSales: 0,
}

/**
 * Summarizes every non-deleted movement created since `since` (or all time when null).
 * Based on createdAt only, so cash closures never reset it.
 */
async function summarizeSince(since: Date | null, label: string): Promise<PeriodSummary> {
  try {
    const userId = await getUserId()
    const conditions = [eq(sales.userId, userId), isNull(sales.deletedAt)]
    if (since) conditions.push(gte(sales.createdAt, since))

    const [movements, userProducts] = await Promise.all([
      db
        .select({
          id: sales.id,
          productId: sales.productId,
          type: sales.type,
          total: sales.total,
          quantity: sales.quantity,
          unitCost: sales.unitCost,
          paymentMethod: sales.paymentMethod,
          paymentStatus: sales.paymentStatus,
          amountPaid: sales.amountPaid,
          saleGroupId: sales.saleGroupId,
        })
        .from(sales)
        .where(and(...conditions)),
      db
        .select({ id: products.id, costPrice: products.costPrice })
        .from(products)
        .where(eq(products.userId, userId)),
    ])

    const costMap = new Map<number, number>()
    for (const p of userProducts) {
      if (p.costPrice) costMap.set(p.id, Number(p.costPrice))
    }

    const m = computeMetricsFromMovements(movements, costMap)
    return {
      totalSales: m.totalSales,
      netProfit: m.netProfit,
      costOfSold: m.costOfSold,
      itemsSold: m.itemsSold,
      countSales: m.countSales,
    }
  } catch {
    const traceId = Math.random().toString(36).substring(2, 15)
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        service_name: 'sales-service',
        message: `Returning empty ${label} summary because database query failed`,
        trace_id: traceId,
      })
    )
    return EMPTY_PERIOD_SUMMARY
  }
}

/**
 * Sales summary for the current calendar month (never reset by cash closures).
 */
export async function getMonthSummary(): Promise<PeriodSummary> {
  // Início do mês no fuso de São Paulo (o servidor roda em UTC)
  return summarizeSince(startOfMonthBR(), 'month')
}

/**
 * Sales summary for all time (every sale ever registered, never reset).
 */
export async function getAllTimeSummary(): Promise<PeriodSummary> {
  return summarizeSince(null, 'all-time')
}

export async function getRecentMovements(limit = 8) {
  try {
    const userId = await getUserId()
    return await db
      .select()
      .from(sales)
      .where(and(eq(sales.userId, userId), isNull(sales.deletedAt)))
      .orderBy(desc(sales.createdAt))
      .limit(limit)
  } catch (err) {
    const internalLog = {
      type: 'https://errors.amofit.com.br/database-connection-error',
      title: 'Database connection failed',
      detail: 'Falling back to empty movements list during query failure',
      instance: '/app/actions/sales/getRecentMovements',
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }
    console.error(
      JSON.stringify({
        level: 'warn',
        service_name: 'sales-service',
        message: 'Returning empty movements list because database query failed',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )
    return []
  }
}

/** Clientes que já compraram (pelo nome nas vendas), para a busca de cliente na venda. */
export async function getCustomers(): Promise<CustomerSummary[]> {
  try {
    const userId = await getUserId()
    const rows = await db
      .select({
        id: sales.id,
        customerName: sales.customerName,
        createdAt: sales.createdAt,
        saleGroupId: sales.saleGroupId,
        total: sales.total,
        amountPaid: sales.amountPaid,
        paymentStatus: sales.paymentStatus,
      })
      .from(sales)
      .where(and(eq(sales.userId, userId), eq(sales.type, 'sale'), isNull(sales.deletedAt), isNotNull(sales.customerName)))
    return summarizeCustomers(rows)
  } catch (err) {
    console.error('Falha ao carregar as clientes:', err)
    return []
  }
}

/**
 * Retrieves all sales (type='sale') for the authenticated user, excluding soft-deleted records.
 * Used for the full sales history dialog.
 *
 * @returns A promise resolving to an array of all sale movements.
 */
export async function getAllSales() {
  try {
    const userId = await getUserId()
    return await db
      .select()
      .from(sales)
      .where(
        and(
          eq(sales.userId, userId),
          eq(sales.type, 'sale'),
          isNull(sales.deletedAt)
        )
      )
      .orderBy(desc(sales.createdAt))
  } catch (err) {
    const internalLog = {
      type: 'https://errors.amofit.com.br/database-connection-error',
      title: 'Database connection failed',
      detail: 'Falling back to empty sales list during query failure',
      instance: '/app/actions/sales/getAllSales',
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }
    console.error(
      JSON.stringify({
        level: 'warn',
        service_name: 'sales-service',
        message: 'Returning empty sales list because database query failed',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )
    return []
  }
}

/**
 * Retrieves all returns (type='return') for the authenticated user, excluding soft-deleted
 * records. Used by Insights and reports to compute the return rate.
 */
export async function getAllReturns() {
  try {
    const userId = await getUserId()
    return await db
      .select()
      .from(sales)
      .where(and(eq(sales.userId, userId), eq(sales.type, 'return'), isNull(sales.deletedAt)))
      .orderBy(desc(sales.createdAt))
  } catch {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        service_name: 'sales-service',
        message: 'Returning empty returns list because database query failed',
      })
    )
    return []
  }
}

/**
 * Undoes a movement (sale or return) by restoring the products stock quantity
 * and deleting the corresponding record from the sales table.
 *
 * @param movementId The ID of the movement to be undone.
 * @returns A promise resolving to an object indicating success or failure.
 */
export async function undoMovement(movementId: number): Promise<{
  success: boolean
  error?: {
    error: string
    message: string
    statusCode: number
  }
}> {
  let userId: string
  try {
    userId = await getUserId()
  } catch (err) {
    const internalLog = {
      type: 'https://errors.amofit.com.br/unauthorized',
      title: 'Unauthorized Access',
      detail: 'Authentication required to undo movement',
      instance: `/app/actions/sales/undoMovement?id=${movementId}`,
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }
    console.error(
      JSON.stringify({
        level: 'error',
        service_name: 'sales-service',
        message: 'Authentication failure in undoMovement',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )
    return {
      success: false,
      error: {
        error: 'Unauthorized',
        message: 'AUTH_001',
        statusCode: 401,
      },
    }
  }

  try {
    const result = await db.transaction(async (tx) => {
      const [movement] = await tx
        .select()
        .from(sales)
        .where(and(eq(sales.id, movementId), eq(sales.userId, userId), isNull(sales.deletedAt)))

      if (!movement) {
        throw new Error('MOVEMENT_NOT_FOUND')
      }
      // Devolução que faz parte de uma troca: desfazer só ela deixaria venda e estoque desencontrados
      if (movement.type === 'return' && (movement.paymentMethod === 'Troca' || movement.paymentMethod === 'Defeito')) {
        throw new Error('EXCHANGE_RETURN')
      }

      const movementsToUndo = (movement.type === 'sale' && movement.saleGroupId)
        ? await tx
            .select()
            .from(sales)
            .where(and(eq(sales.saleGroupId, movement.saleGroupId), eq(sales.userId, userId), isNull(sales.deletedAt)))
        : [movement]

      for (const mov of movementsToUndo) {
        if (mov.productId) {
          const [product] = await tx
            .select()
            .from(products)
            .where(
              and(eq(products.id, mov.productId), eq(products.userId, userId))
            )

          if (product) {
            const qtyDiff = mov.quantity
            const newQty =
              mov.type === 'sale'
                ? product.quantity + qtyDiff
                : Math.max(0, product.quantity - qtyDiff)

            await tx
              .update(products)
              .set({ quantity: newQty })
              .where(eq(products.id, product.id))
          }
        }

        await tx
          .update(sales)
          .set({ deletedAt: new Date() })
          .where(eq(sales.id, mov.id))
      }
      return {
        success: true,
        undoneSale: movement.type === 'sale' ? { saleGroupId: movement.saleGroupId, saleId: movement.id } : null,
      }
    })

    // Venda desfeita: o dinheiro dela sai da conta do caixa
    if (result.undoneSale) {
      await voidPayments(userId, {
        saleGroupId: result.undoneSale.saleGroupId,
        saleId: result.undoneSale.saleGroupId ? null : result.undoneSale.saleId,
      })
      // Vale usado nessa venda volta a ter saldo
      await restoreCreditUses(userId, result.undoneSale.saleGroupId)
    }

    revalidatePath('/')
    return { success: true }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : ''
    if (errorMsg === 'EXCHANGE_RETURN') {
      return { success: false, error: { error: 'Conflict', message: 'SALES_UNDO_TROCA', statusCode: 409 } }
    }
    const isNotFound = errorMsg === 'MOVEMENT_NOT_FOUND'

    const internalLog = {
      type: isNotFound
        ? 'https://errors.amofit.com.br/movement-not-found'
        : 'https://errors.amofit.com.br/database-error',
      title: isNotFound ? 'Movement Not Found' : 'Database Transaction Error',
      detail: isNotFound
        ? `Movement with ID ${movementId} not found or access denied`
        : `Failed to execute undo transaction for movement ID ${movementId}`,
      instance: `/app/actions/sales/undoMovement?id=${movementId}`,
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }

    console.error(
      JSON.stringify({
        level: 'error',
        service_name: 'sales-service',
        message: isNotFound
          ? 'Movement not found for undo'
          : 'Database transaction failed in undoMovement',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )

    return {
      success: false,
      error: {
        error: isNotFound ? 'NotFound' : 'InternalServerError',
        message: isNotFound ? 'SALES_UNDO_404' : 'SALES_UNDO_500',
        statusCode: isNotFound ? 404 : 500,
      },
    }
  }
}

/**
 * Retrieves all sales from the current unclosed cash register session for the authenticated user.
 *
 * @returns A promise resolving to an array of today's open sales.
 */
export async function getTodaySales(): Promise<Movement[]> {
  try {
    const userId = await getUserId()
    return await db
      .select()
      .from(sales)
      .where(
        and(
          eq(sales.userId, userId),
          eq(sales.type, 'sale'),
          isNull(sales.deletedAt),
          isNull(sales.cashClosedAt)
        )
      )
      .orderBy(desc(sales.createdAt))
  } catch (err) {
    const traceId = Math.random().toString(36).substring(2, 15)
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        service_name: 'sales-service',
        message: 'Returning empty daily sales because database query failed',
        trace_id: traceId,
      })
    )
    return []
  }
}

/**
 * Retrieves all registered cash register closures for the authenticated user ordered newest first.
 *
 * @returns A promise resolving to an array of cash closure records.
 */
export async function getCashClosures(): Promise<CashClosure[]> {
  try {
    // As colunas novas do fechamento são criadas quando o app sobe: espera ficarem prontas
    await cashSchemaReady
    const userId = await getUserId()
    const records = await db
      .select()
      .from(cashClosures)
      .where(eq(cashClosures.userId, userId))
      .orderBy(desc(cashClosures.closedAt))

    return records.map((r) => ({
      ...r,
      totalSales: r.totalSales,
      totalPurchases: r.totalPurchases,
      netBalance: r.netBalance,
      totalCash: r.totalCash,
      totalPix: r.totalPix,
      totalCard: r.totalCard,
      totalPending: r.totalPending,
    }))
  } catch (err) {
    const traceId = Math.random().toString(36).substring(2, 15)
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        service_name: 'sales-service',
        message: 'Returning empty cash closures list because database query failed',
        trace_id: traceId,
      })
    )
    return []
  }
}

/**
 * Closes the active daily cash register session, recording an immutable ledger snapshot
 * and stamping all active sales as closed.
 *
 * @param notes Optional notes or observations for this cash register closure.
 * @returns A promise resolving to success indicator and the newly created cash closure.
 */
export async function closeCashRegister(notes?: string): Promise<{
  success: boolean
  data?: CashClosure
  error?: {
    error: string
    message: string
    statusCode: number
  }
}> {
  let userId: string
  try {
    userId = await getUserId()
  } catch (err) {
    const traceId = Math.random().toString(36).substring(2, 15)
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        service_name: 'sales-service',
        message: 'Authentication failure in closeCashRegister',
        trace_id: traceId,
      })
    )
    return {
      success: false,
      error: {
        error: 'Unauthorized',
        message: 'AUTH_002',
        statusCode: 401,
      },
    }
  }

  try {
    const now = new Date()

    const result = await db.transaction(async (tx) => {
      const [unclosedSales, userProducts] = await Promise.all([
        tx
          .select()
          .from(sales)
          .where(
            and(
              eq(sales.userId, userId),
              isNull(sales.deletedAt),
              isNull(sales.cashClosedAt)
            )
          )
          .orderBy(desc(sales.createdAt)),
        tx
          .select({
            id: products.id,
            costPrice: products.costPrice,
          })
          .from(products)
          .where(eq(products.userId, userId)),
      ])

      const costMap = new Map<number, number>()
      for (const p of userProducts) {
        if (p.costPrice) {
          costMap.set(p.id, Number(p.costPrice))
        }
      }

      const metrics = computeMetricsFromMovements(unclosedSales, costMap)
      const salesOnly = unclosedSales.filter((m) => m.type === 'sale')
      const openingDate = unclosedSales.length > 0
        ? new Date(unclosedSales[unclosedSales.length - 1].createdAt)
        : now

      const [inserted] = await tx
        .insert(cashClosures)
        .values({
          userId,
          closedAt: now,
          openingDate,
          closingDate: now,
          totalSales: metrics.totalSales.toFixed(2),
          totalPurchases: metrics.totalPurchases.toFixed(2),
          netBalance: metrics.netProfit.toFixed(2),
          totalCash: metrics.paymentBreakdown.Dinheiro.toFixed(2),
          totalPix: metrics.paymentBreakdown.Pix.toFixed(2),
          totalCard: metrics.paymentBreakdown['Cartão'].toFixed(2),
          totalPending: metrics.totalPending.toFixed(2),
          itemsSold: metrics.itemsSold,
          salesCount: metrics.countSales,
          salesSnapshot: JSON.stringify(salesOnly),
          notes: notes?.trim() || null,
        })
        .returning()

      if (unclosedSales.length > 0) {
        await tx
          .update(sales)
          .set({
            cashClosedAt: now,
            cashClosureId: inserted.id,
          })
          .where(
            and(
              eq(sales.userId, userId),
              isNull(sales.deletedAt),
              isNull(sales.cashClosedAt)
            )
          )
      }

      return inserted
    })

    const traceId = Math.random().toString(36).substring(2, 15)
    console.log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'info',
        service_name: 'sales-service',
        message: 'Daily cash register closed and registered successfully',
        trace_id: traceId,
        closure_id: result.id,
        sales_count: result.salesCount,
      })
    )

    revalidatePath('/')
    return { success: true, data: result }
  } catch (err) {
    const traceId = Math.random().toString(36).substring(2, 15)
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        service_name: 'sales-service',
        message: 'Failed to close daily cash register in transaction',
        trace_id: traceId,
        error: err instanceof Error ? err.message : String(err),
      })
    )

    return {
      success: false,
      error: {
        error: 'InternalServerError',
        message: 'CASH_CLOSE_500',
        statusCode: 500,
      },
    }
  }
}

/**
 * Resets the daily cash register by recording a closure snapshot and resetting metrics.
 * Preserves backwards compatibility for existing invocation points.
 *
 * @returns A promise resolving to an object indicating success or failure.
 */
export async function clearTodaySales(): Promise<{
  success: boolean
  error?: {
    error: string
    message: string
    statusCode: number
  }
}> {
  return await closeCashRegister('Fechamento de caixa diário')
}

/**
 * Updates the payment status of a sale to 'paid'.
 *
 * @param saleId The database ID of the sale to mark as paid.
 * @returns A promise resolving to a success indicator or standard API error response.
 */
export async function markSaleAsPaid(saleId: number, amount?: number, method?: string): Promise<{
  success: boolean
  error?: {
    error: string
    message: string
    statusCode: number
  }
}> {
  let userId: string
  try {
    userId = await getUserId()
  } catch (err) {
    const internalLog = {
      type: 'https://errors.amofit.com.br/unauthorized',
      title: 'Unauthorized Access',
      detail: 'Authentication required to update payment status',
      instance: `/app/actions/sales/markSaleAsPaid?id=${saleId}`,
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }
    console.error(
      JSON.stringify({
        level: 'error',
        service_name: 'sales-service',
        message: 'Authentication failure in markSaleAsPaid',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )
    return {
      success: false,
      error: {
        error: 'Unauthorized',
        message: 'AUTH_004',
        statusCode: 401,
      },
    }
  }

  try {
    // Fetch current sale to calculate partial amortization
    const [sale] = await db
      .select()
      .from(sales)
      .where(and(eq(sales.id, saleId), eq(sales.userId, userId), isNull(sales.deletedAt)))

    if (!sale) {
      return {
        success: false,
        error: {
          error: 'NotFound',
          message: 'SALES_UPDATE_404',
          statusCode: 404,
        },
      }
    }

    // Quanto entrou de fato agora (para o caixa, com a forma de pagamento do recebimento)
    let receivedNow = 0

    if (sale.saleGroupId) {
      const groupSales = await db
        .select()
        .from(sales)
        .where(and(eq(sales.saleGroupId, sale.saleGroupId), eq(sales.userId, userId)))
        .orderBy(sales.id)

      const groupTotal = groupSales.reduce((sum, s) => sum + Number(s.total), 0)
      const groupCurrentPaid = groupSales.reduce((sum, s) => sum + Number(s.amountPaid || '0'), 0)

      if (amount !== undefined && amount > 0) {
        let newCumulativePaid = groupCurrentPaid + amount
        newCumulativePaid = Math.min(newCumulativePaid, groupTotal)
        receivedNow = newCumulativePaid - groupCurrentPaid

        await db.transaction(async (tx) => {
          for (const item of groupSales) {
            const itemTotal = Number(item.total)
            let itemPaid = 0
            if (newCumulativePaid >= itemTotal) {
              itemPaid = itemTotal
              newCumulativePaid -= itemTotal
            } else {
              itemPaid = newCumulativePaid
              newCumulativePaid = 0
            }
            const itemStatus = itemPaid >= itemTotal ? 'paid' : 'pending'
            await tx
              .update(sales)
              .set({
                paymentStatus: itemStatus,
                amountPaid: itemPaid.toFixed(2),
                paidAt: itemPaid > 0 ? new Date() : item.paidAt,
              })
              .where(eq(sales.id, item.id))
          }
        })
      } else {
        receivedNow = groupTotal - groupCurrentPaid
        await db.transaction(async (tx) => {
          for (const item of groupSales) {
            await tx
              .update(sales)
              .set({
                paymentStatus: 'paid',
                amountPaid: Number(item.total).toFixed(2),
                paidAt: new Date(),
              })
              .where(eq(sales.id, item.id))
          }
        })
      }
    } else {
      let newAmountPaid: number
      let newStatus = 'paid'
      const previousPaid = Number(sale.amountPaid || '0')

      if (amount !== undefined && amount > 0) {
        newAmountPaid = Number(sale.amountPaid || '0') + amount
        const totalVal = Number(sale.total)
        if (newAmountPaid < totalVal) {
          newStatus = 'pending'
        } else {
          newAmountPaid = totalVal // Cap at total
          newStatus = 'paid'
        }
      } else {
        newAmountPaid = Number(sale.total)
        newStatus = 'paid'
      }

      const updated = await db
        .update(sales)
        .set({
          paymentStatus: newStatus,
          amountPaid: newAmountPaid.toFixed(2),
          paidAt: newAmountPaid > 0 ? new Date() : null,
        })
        .where(and(eq(sales.id, saleId), eq(sales.userId, userId)))
        .returning()

      if (updated.length === 0) {
        return {
          success: false,
          error: {
            error: 'NotFound',
            message: 'SALES_UPDATE_404',
            statusCode: 404,
          },
        }
      }
      receivedNow = newAmountPaid - previousPaid
    }

    // Fiado recebido: entra no caixa com a forma de pagamento informada
    if (receivedNow > 0.001) {
      await ensureCashSessionOpen(userId)
      await recordPayment({
        userId,
        amount: receivedNow,
        method: method && PAYMENT_METHODS.includes(method as any) ? method : sale.paymentMethod,
        kind: 'fiado',
        saleGroupId: sale.saleGroupId,
        saleId: sale.saleGroupId ? null : sale.id,
      })
    }

    revalidatePath('/')
    return { success: true }
  } catch (err) {
    const internalLog = {
      type: 'https://errors.amofit.com.br/database-error',
      title: 'Database Update Error',
      detail: `Failed to update sale status for ID ${saleId}`,
      instance: `/app/actions/sales/markSaleAsPaid?id=${saleId}`,
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }
    console.error(
      JSON.stringify({
        level: 'error',
        service_name: 'sales-service',
        message: 'Database update failed in markSaleAsPaid',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )
    return {
      success: false,
      error: {
        error: 'InternalServerError',
        message: 'SALES_UPDATE_500',
        statusCode: 500,
      },
    }
  }
}

/**
 * Updates an existing sale's fields (quantity, customer, price, payment details)
 * and adjusts the product stock accordingly.
 *
 * @param saleId The database ID of the sale to update.
 * @param input The updated fields.
 * @returns A promise resolving to a success indicator or standard API error response.
 */
export async function updateSale(
  saleId: number,
  input: {
    customerName?: string | null
    paymentMethod: string
    paymentStatus: string
    installments?: number
    amountPaid?: number
    items: {
      id: number
      quantity: number
      unitPrice: number
      color?: string | null
    }[]
    removedIds?: number[]
    newItems?: {
      productId?: number | null
      quantity: number
      unitPrice: number
      color?: string | null
      name?: string
      category?: string
      size?: string
      sku?: string
    }[]
  }
): Promise<{
  success: boolean
  error?: {
    error: string
    message: string
    statusCode: number
  }
}> {
  let userId: string
  try {
    userId = await getUserId()
  } catch (err) {
    const internalLog = {
      type: 'https://errors.amofit.com.br/unauthorized',
      title: 'Unauthorized Access',
      detail: 'Authentication required to update sale',
      instance: `/app/actions/sales/updateSale?id=${saleId}`,
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }
    console.error(
      JSON.stringify({
        level: 'error',
        service_name: 'sales-service',
        message: 'Authentication failure in updateSale',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )
    return {
      success: false,
      error: {
        error: 'Unauthorized',
        message: 'AUTH_005',
        statusCode: 401,
      },
    }
  }

  const newItems = input.newItems ?? []
  const removedIds = input.removedIds ?? []

  // A sale must keep at least one item (kept existing + newly added).
  if (!Array.isArray(input.items) || input.items.length + newItems.length === 0) {
    return {
      success: false,
      error: {
        error: 'BadRequest',
        message: 'SALES_UPDATE_400',
        statusCode: 400,
      },
    }
  }

  const invalid = (q: unknown, p: unknown) =>
    typeof q !== 'number' || q < 1 || !Number.isInteger(q) || typeof p !== 'number' || p < 0

  for (const item of input.items) {
    if (invalid(item.quantity, item.unitPrice)) {
      return {
        success: false,
        error: { error: 'BadRequest', message: 'SALES_UPDATE_400', statusCode: 400 },
      }
    }
  }

  for (const item of newItems) {
    const isCustom = item.productId == null || item.productId <= 0
    if (invalid(item.quantity, item.unitPrice) || (isCustom && (!item.name || !item.name.trim()))) {
      return {
        success: false,
        error: { error: 'BadRequest', message: 'SALES_UPDATE_400', statusCode: 400 },
      }
    }
  }

  // Forma fora da lista (ex.: "Pix + Dinheiro" ou "Vale-troca") só vale se for a que a venda já tem
  const standardMethod = PAYMENT_METHODS.includes(input.paymentMethod as any)
  if (!standardMethod && (typeof input.paymentMethod !== 'string' || !input.paymentMethod.trim())) {
    return {
      success: false,
      error: {
        error: 'BadRequest',
        message: 'SALES_UPDATE_400',
        statusCode: 400,
      },
    }
  }

  try {
    const result = await db.transaction(async (tx) => {
      const [sale] = await tx
        .select()
        .from(sales)
        .where(and(eq(sales.id, saleId), eq(sales.userId, userId), isNull(sales.deletedAt)))

      if (!sale) {
        throw new Error('SALE_NOT_FOUND')
      }
      if (!standardMethod && input.paymentMethod !== sale.paymentMethod) {
        throw new Error('SALE_NOT_FOUND')
      }

      if (sale.type !== 'sale') {
        throw new Error('NOT_A_SALE')
      }

      // Fetch active (non-deleted) rows in the group (or just this one if single)
      const groupSales = (
        sale.saleGroupId
          ? await tx
              .select()
              .from(sales)
              .where(and(eq(sales.saleGroupId, sale.saleGroupId), eq(sales.userId, userId)))
              .orderBy(sales.id)
          : [sale]
      ).filter((r) => !r.deletedAt)

      // When adding items to a sale that wasn't grouped yet, create a group id
      // and stamp it on the kept rows so the new items join the same sale.
      let groupId = sale.saleGroupId
      if (!groupId && newItems.length > 0) {
        groupId = randomUUID()
      }

      const removedSet = new Set(removedIds)
      const inputItemsMap = new Map(input.items.map((item) => [item.id, item]))

      // 1) Removals: restore stock and soft-delete the row.
      for (const dbItem of groupSales) {
        if (!removedSet.has(dbItem.id)) continue
        if (dbItem.productId) {
          await tx
            .update(products)
            .set({ quantity: sql`${products.quantity} + ${dbItem.quantity}` })
            .where(and(eq(products.id, dbItem.productId), eq(products.userId, userId)))
        }
        await tx.update(sales).set({ deletedAt: new Date() }).where(eq(sales.id, dbItem.id))
      }

      // 2) Kept existing rows: reconcile stock for quantity changes, update fields.
      for (const dbItem of groupSales) {
        if (removedSet.has(dbItem.id)) continue
        const inputItem = inputItemsMap.get(dbItem.id)
        const newQty = inputItem ? inputItem.quantity : dbItem.quantity
        const newUnitPrice = inputItem ? inputItem.unitPrice : Number(dbItem.unitPrice)
        const newColor = inputItem ? inputItem.color : dbItem.color

        if (dbItem.productId) {
          const [product] = await tx
            .select()
            .from(products)
            .where(and(eq(products.id, dbItem.productId), eq(products.userId, userId)))

          if (product) {
            const qtyDiff = newQty - dbItem.quantity
            if (qtyDiff !== 0) {
              const updatedProductQty = product.quantity - qtyDiff
              if (updatedProductQty < 0) {
                throw new Error('INSUFFICIENT_STOCK')
              }
              await tx
                .update(products)
                .set({ quantity: updatedProductQty })
                .where(eq(products.id, product.id))
            }
          }
        }

        await tx
          .update(sales)
          .set({
            customerName: input.customerName || null,
            paymentMethod: input.paymentMethod,
            installments: input.installments || 1,
            quantity: newQty,
            unitPrice: newUnitPrice.toFixed(2),
            total: (newUnitPrice * newQty).toFixed(2),
            color: newColor || null,
            ...(groupId && !dbItem.saleGroupId ? { saleGroupId: groupId } : {}),
          })
          .where(eq(sales.id, dbItem.id))
      }

      // 3) New items: validate stock for catalog products and insert into the group.
      for (const ni of newItems) {
        const isCustom = ni.productId == null || ni.productId <= 0
        let productName = ni.name || ''
        let category = ni.category || 'Outros'
        let size = ni.size || 'M'
        const unitPrice = ni.unitPrice
        let sku = ni.sku || null
        let unitCost: string | null = null

        if (!isCustom) {
          const [product] = await tx
            .select()
            .from(products)
            .where(and(eq(products.id, ni.productId!), eq(products.userId, userId)))

          if (!product) {
            throw new Error('PRODUCT_NOT_FOUND')
          }
          productName = product.name
          category = product.category
          size = product.size
          sku = product.sku || null
          unitCost = product.costPrice || null

          const updated = await tx
            .update(products)
            .set({ quantity: sql`${products.quantity} - ${ni.quantity}` })
            .where(
              and(
                eq(products.id, product.id),
                eq(products.userId, userId),
                gte(products.quantity, ni.quantity)
              )
            )
            .returning()
          if (updated.length === 0) {
            throw new Error('INSUFFICIENT_STOCK')
          }
        }

        await tx.insert(sales).values({
          userId,
          productId: isCustom ? null : ni.productId,
          productName,
          category,
          size,
          quantity: ni.quantity,
          unitPrice: unitPrice.toFixed(2),
          unitCost,
          total: (unitPrice * ni.quantity).toFixed(2),
          paymentMethod: input.paymentMethod,
          color: ni.color || null,
          installments: input.installments || 1,
          customerName: input.customerName || null,
          sku,
          type: 'sale',
          saleGroupId: groupId ?? null,
          paymentStatus: 'pending',
          amountPaid: '0.00',
          createdAt: sale.createdAt,
        })
      }

      // 4) Re-read active rows and distribute the paid amount across them.
      const finalRows = groupId
        ? await tx
            .select()
            .from(sales)
            .where(and(eq(sales.saleGroupId, groupId), eq(sales.userId, userId), isNull(sales.deletedAt)))
            .orderBy(sales.id)
        : await tx
            .select()
            .from(sales)
            .where(and(eq(sales.id, saleId), eq(sales.userId, userId), isNull(sales.deletedAt)))
            .orderBy(sales.id)

      if (finalRows.length === 0) {
        throw new Error('EMPTY_SALE')
      }

      const groupTotal = finalRows.reduce((sum, r) => sum + Number(r.total), 0)
      let newGroupPaid = 0
      const initialStatus = input.paymentStatus || 'paid'
      if (initialStatus === 'paid') {
        newGroupPaid = groupTotal
      } else if (input.amountPaid !== undefined) {
        newGroupPaid = Math.min(groupTotal, Math.max(0, input.amountPaid))
      }

      let remainingPaid = newGroupPaid
      for (const r of finalRows) {
        const itemTotal = Number(r.total)
        let itemPaid = 0
        if (remainingPaid >= itemTotal) {
          itemPaid = itemTotal
          remainingPaid -= itemTotal
        } else {
          itemPaid = remainingPaid
          remainingPaid = 0
        }
        const itemStatus = itemPaid >= itemTotal ? 'paid' : 'pending'
        await tx
          .update(sales)
          .set({
            paymentStatus: itemStatus,
            amountPaid: itemPaid.toFixed(2),
            paidAt: itemPaid > 0 ? new Date() : r.paidAt,
          })
          .where(eq(sales.id, r.id))
      }

      const oldPaid = groupSales.reduce((sum, r) => sum + Number(r.amountPaid || 0), 0)
      return {
        success: true,
        ledger: {
          oldPaid,
          newPaid: newGroupPaid,
          oldMethod: sale.paymentMethod,
          groupId: groupId ?? null,
          oldGroupId: sale.saleGroupId,
          saleId: sale.id,
          saleCreatedAt: sale.createdAt,
        },
      }
    })

    // Caixa: só mexe nos pagamentos se o valor pago ou a forma de pagamento mudaram
    const l = result.ledger
    const methodChanged = l.oldMethod !== input.paymentMethod
    const paidDelta = Math.round((l.newPaid - l.oldPaid) * 100) / 100
    if (!methodChanged && paidDelta > 0) {
      // Recebeu mais agora (ex.: marcou como pago pela edição)
      await recordPayment({ userId, amount: paidDelta, method: input.paymentMethod, kind: 'fiado', saleGroupId: l.groupId, saleId: l.groupId ? null : l.saleId })
    } else if (methodChanged || paidDelta < 0) {
      // Correção: refaz o registro da venda com o valor e a forma atuais
      await voidPayments(userId, { saleGroupId: l.oldGroupId || l.groupId, saleId: l.saleId })
      await recordPayment({
        userId,
        amount: l.newPaid,
        method: input.paymentMethod,
        kind: 'ajuste',
        saleGroupId: l.groupId,
        saleId: l.groupId ? null : l.saleId,
        createdAt: l.saleCreatedAt,
      })
    }

    revalidatePath('/')
    return { success: true }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : ''
    const isNotFound = errorMsg === 'SALE_NOT_FOUND' || errorMsg === 'PRODUCT_NOT_FOUND'
    const isInsufficient = errorMsg === 'INSUFFICIENT_STOCK'
    const isEmpty = errorMsg === 'EMPTY_SALE'

    const errorStatus = isNotFound
      ? 'NotFound'
      : isInsufficient
      ? 'Conflict'
      : isEmpty
      ? 'BadRequest'
      : 'InternalServerError'
    const errorCode = isNotFound
      ? 'SALES_UPDATE_404'
      : isInsufficient
      ? 'SALES_UPDATE_409'
      : isEmpty
      ? 'SALES_UPDATE_400'
      : 'SALES_UPDATE_500'
    const statusCode = isNotFound ? 404 : isInsufficient ? 409 : isEmpty ? 400 : 500

    const internalLog = {
      type: `https://errors.amofit.com.br/${errorStatus.toLowerCase()}`,
      title: 'Sales Update Error',
      detail: `Failed to update sale: ${errorMsg}`,
      instance: `/app/actions/sales/updateSale?id=${saleId}`,
      trace_id: Math.random().toString(36).substring(2, 15),
      stack_trace: err instanceof Error ? err.stack : undefined,
    }

    console.error(
      JSON.stringify({
        level: 'error',
        service_name: 'sales-service',
        message: 'Database transaction failed in updateSale',
        trace_id: internalLog.trace_id,
        error_details: internalLog,
      })
    )

    return {
      success: false,
      error: {
        error: errorStatus,
        message: errorCode,
        statusCode,
      },
    }
  }
}


