'use server'

import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { randomUUID } from 'crypto'
import { and, eq, gte, isNull, sql } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db, exchangeSchemaReady } from '@/lib/db'
import { products, saleExchanges, sales, storeCredits } from '@/lib/db/schema'
import { ensureCashSessionOpen, recordPayment } from '@/lib/cash-ledger'
import { generateCreditCode } from '@/lib/store-credit'

export type ExchangeSettle = 'Pix' | 'Cartão' | 'Dinheiro' | 'Vale-troca' | 'Fiado'

export interface ExchangeInput {
  /** Qualquer linha da venda original. */
  saleId: number
  returned: { saleId: number; quantity: number; condition: 'ok' | 'defeito' }[]
  newItems: { productId: number; quantity: number; color?: string | null }[]
  /** Como acertar a diferença (obrigatório quando há diferença a acertar). */
  settle?: ExchangeSettle | null
  customerName?: string | null
  /** Validade do vale em dias (padrão 90). */
  valeDays?: number
}

export interface ExchangeResult {
  success: boolean
  error?: string
  data?: {
    returnedValue: number
    takenValue: number
    difference: number
    /** Dinheiro que entrou (+) ou saiu (−) do caixa agora. */
    cashDelta: number
    settle: ExchangeSettle | null
    status: 'paid' | 'pending'
    customerName: string | null
    credit: { id: number; code: string; amount: number; expiresAt: string | null; customerName: string } | null
  }
}

const MONEY: ExchangeSettle[] = ['Pix', 'Cartão', 'Dinheiro']
const REFUND: ExchangeSettle[] = ['Vale-troca', 'Pix', 'Dinheiro']

const MESSAGES: Record<string, string> = {
  NOT_FOUND: 'Venda não encontrada.',
  ITEM_NOT_IN_SALE: 'Uma das peças não é desta venda.',
  BAD_QTY: 'Quantidade devolvida maior que a vendida.',
  NOTHING: 'Marque pelo menos uma peça que voltou.',
  PRODUCT_NOT_FOUND: 'Uma peça nova não foi encontrada no estoque.',
  INSUFFICIENT_STOCK: 'Não há estoque suficiente da peça nova.',
  SETTLE_REQUIRED: 'Escolha como acertar a diferença.',
  CUSTOMER_REQUIRED: 'Informe o nome da cliente (vale e fiado ficam no nome dela).',
  CODE: 'Não foi possível gerar o código do vale. Tente de novo.',
}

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

const cents = (v: string | number | null | undefined) => Math.round(Number(v || 0) * 100)
const money = (c: number) => (c / 100).toFixed(2)

/**
 * Troca ou devolução a partir de uma venda: as peças que voltaram saem da venda (e voltam
 * para o estoque, se não tiverem defeito), as novas entram na mesma venda, e a diferença
 * vira pagamento, fiado, dinheiro devolvido ou vale-troca. Só insere e atualiza linhas;
 * nada é apagado de verdade (peça devolvida inteira fica com deletedAt).
 */
export async function registerExchange(input: ExchangeInput): Promise<ExchangeResult> {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) return { success: false, error: 'Sessão expirada. Entre de novo.' }
  const userId = session.user.id
  const userName = session.user.name || null

  if (!(await exchangeSchemaReady)) {
    return { success: false, error: 'A troca ainda não está disponível (banco não preparado). Tente em instantes.' }
  }

  const returned = (input.returned || []).filter((r) => r.quantity > 0)
  if (returned.length === 0) return { success: false, error: MESSAGES.NOTHING }
  for (const r of returned) {
    if (!Number.isInteger(r.quantity) || r.quantity < 1) return { success: false, error: MESSAGES.BAD_QTY }
  }
  const newItems = (input.newItems || []).filter((n) => n.quantity > 0)
  for (const n of newItems) {
    if (!Number.isInteger(n.quantity) || typeof n.productId !== 'number') {
      return { success: false, error: MESSAGES.PRODUCT_NOT_FOUND }
    }
  }
  const valeDays = Math.min(365, Math.max(1, Math.floor(input.valeDays || 90)))

  try {
    const out = await db.transaction(async (tx) => {
      const [anchor] = await tx
        .select()
        .from(sales)
        .where(and(eq(sales.id, input.saleId), eq(sales.userId, userId), eq(sales.type, 'sale'), isNull(sales.deletedAt)))
      if (!anchor) throw new Error('NOT_FOUND')

      let groupId = anchor.saleGroupId
      const rows = groupId
        ? await tx
            .select()
            .from(sales)
            .where(and(eq(sales.userId, userId), eq(sales.saleGroupId, groupId), eq(sales.type, 'sale'), isNull(sales.deletedAt)))
        : [anchor]
      if (!groupId) {
        groupId = randomUUID()
        await tx.update(sales).set({ saleGroupId: groupId }).where(eq(sales.id, anchor.id))
      }

      const wasPending = rows.some((r) => r.paymentStatus === 'pending')
      const oldPaidCents = rows.reduce((s, r) => s + cents(r.amountPaid), 0)
      const customer = (input.customerName?.trim() || anchor.customerName?.trim() || '') || null

      // Linhas que continuam na venda: id → { total em centavos, linha }
      const live = new Map(rows.map((r) => [r.id, { totalCents: cents(r.total), quantity: r.quantity, row: r }]))

      // Junta devoluções repetidas da mesma linha
      const merged = new Map<number, { quantity: number; condition: 'ok' | 'defeito' }[]>()
      for (const r of returned) merged.set(r.saleId, [...(merged.get(r.saleId) || []), { quantity: r.quantity, condition: r.condition }])

      let returnedCents = 0
      const returnedDetail: { name: string; size: string; color: string | null; quantity: number; value: number; condition: string }[] = []
      for (const [saleId, parts] of merged) {
        const cur = live.get(saleId)
        if (!cur) throw new Error('ITEM_NOT_IN_SALE')
        const q = parts.reduce((s, p) => s + p.quantity, 0)
        if (q > cur.quantity) throw new Error('BAD_QTY')
        const valueCents = q === cur.quantity ? cur.totalCents : Math.round((cur.totalCents * q) / cur.quantity)
        returnedCents += valueCents

        if (q === cur.quantity) {
          await tx.update(sales).set({ deletedAt: new Date() }).where(eq(sales.id, saleId))
          live.delete(saleId)
        } else {
          const leftCents = cur.totalCents - valueCents
          await tx
            .update(sales)
            .set({ quantity: cur.quantity - q, total: money(leftCents) })
            .where(eq(sales.id, saleId))
          live.set(saleId, { ...cur, totalCents: leftCents, quantity: cur.quantity - q })
        }

        const row = cur.row
        for (const p of parts) {
          // Peça com defeito não volta para o estoque (e fica sem produto, para "desfazer" não mexer no estoque)
          const ok = p.condition !== 'defeito'
          await tx.insert(sales).values({
            userId,
            productId: ok ? row.productId : null,
            productName: row.productName,
            category: row.category,
            size: row.size,
            quantity: p.quantity,
            unitPrice: (cur.totalCents / cur.quantity / 100).toFixed(2),
            unitCost: row.unitCost,
            total: '0.00',
            paymentMethod: ok ? 'Troca' : 'Defeito',
            color: row.color,
            customerName: customer,
            sku: row.sku,
            type: 'return',
          })
          if (ok && row.productId) {
            await tx
              .update(products)
              .set({ quantity: sql`${products.quantity} + ${p.quantity}` })
              .where(and(eq(products.id, row.productId), eq(products.userId, userId)))
          }
          returnedDetail.push({
            name: row.productName,
            size: row.size,
            color: row.color,
            quantity: p.quantity,
            value: Math.round((valueCents * p.quantity) / q) / 100,
            condition: ok ? 'ok' : 'defeito',
          })
        }
      }

      // Peças novas entram na mesma venda (mesma data e mesmo fechamento de caixa da original)
      let takenCents = 0
      const takenDetail: { name: string; size: string; color: string | null; quantity: number; value: number }[] = []
      for (const item of newItems) {
        const [product] = await tx
          .select()
          .from(products)
          .where(and(eq(products.id, item.productId), eq(products.userId, userId)))
        if (!product) throw new Error('PRODUCT_NOT_FOUND')
        const updated = await tx
          .update(products)
          .set({ quantity: sql`${products.quantity} - ${item.quantity}` })
          .where(and(eq(products.id, product.id), eq(products.userId, userId), gte(products.quantity, item.quantity)))
          .returning()
        if (updated.length === 0) throw new Error('INSUFFICIENT_STOCK')

        const lineCents = cents(product.price) * item.quantity
        takenCents += lineCents
        const [inserted] = await tx
          .insert(sales)
          .values({
            userId,
            productId: product.id,
            productName: product.name,
            category: product.category,
            size: product.size,
            quantity: item.quantity,
            unitPrice: Number(product.price).toFixed(2),
            unitCost: product.costPrice || null,
            total: money(lineCents),
            paymentMethod: anchor.paymentMethod,
            color: item.color || null,
            installments: anchor.installments,
            paymentStatus: anchor.paymentStatus,
            customerName: customer,
            sku: product.sku || null,
            amountPaid: '0.00',
            type: 'sale',
            saleGroupId: groupId,
            createdAt: anchor.createdAt,
            cashClosureId: anchor.cashClosureId,
            cashClosedAt: anchor.cashClosedAt,
          })
          .returning()
        live.set(inserted.id, { totalCents: lineCents, quantity: item.quantity, row: inserted })
        takenDetail.push({ name: product.name, size: product.size, color: item.color || null, quantity: item.quantity, value: lineCents / 100 })
      }

      const diffCents = takenCents - returnedCents
      const newTotalCents = [...live.values()].reduce((s, l) => s + l.totalCents, 0)
      const settle = input.settle || null

      let newPaidCents: number
      let chargeCents = 0 // entra no caixa
      let refundCents = 0 // sai do caixa ou vira vale
      let settleUsed: ExchangeSettle | null = null

      if (!wasPending) {
        if (diffCents > 0) {
          if (!settle || !(MONEY.includes(settle) || settle === 'Fiado')) throw new Error('SETTLE_REQUIRED')
          settleUsed = settle
          if (settle === 'Fiado') {
            if (!customer) throw new Error('CUSTOMER_REQUIRED')
            newPaidCents = oldPaidCents
          } else {
            newPaidCents = newTotalCents
            chargeCents = diffCents
          }
        } else if (diffCents < 0) {
          if (!settle || !REFUND.includes(settle)) throw new Error('SETTLE_REQUIRED')
          settleUsed = settle
          newPaidCents = newTotalCents
          refundCents = -diffCents
        } else {
          newPaidCents = newTotalCents
        }
      } else {
        // Venda fiada: a devolução abate o que ela deve; só o que ela já pagou além do novo total volta
        newPaidCents = Math.min(oldPaidCents, newTotalCents)
        const excess = oldPaidCents - newPaidCents
        if (excess > 0) {
          if (!settle || !REFUND.includes(settle)) throw new Error('SETTLE_REQUIRED')
          settleUsed = settle
          refundCents = excess
        }
      }
      if (settleUsed === 'Vale-troca' && !customer) throw new Error('CUSTOMER_REQUIRED')

      const status: 'paid' | 'pending' = newPaidCents >= newTotalCents ? 'paid' : 'pending'
      const liveList = [...live.entries()]
      const shares = distributeCents(newPaidCents, liveList.map(([, l]) => l.totalCents))
      for (let i = 0; i < liveList.length; i++) {
        const [id, l] = liveList[i]
        await tx
          .update(sales)
          .set({
            amountPaid: money(shares[i]),
            paymentStatus: status,
            paidAt: status === 'paid' ? l.row.paidAt || new Date() : l.row.paidAt,
            customerName: customer,
          })
          .where(eq(sales.id, id))
      }

      // Vale-troca
      let credit: { id: number; code: string; amount: number; expiresAt: string | null; customerName: string } | null = null
      if (refundCents > 0 && settleUsed === 'Vale-troca' && customer) {
        let code = ''
        for (let attempt = 0; attempt < 12 && !code; attempt++) {
          const candidate = generateCreditCode()
          const [taken] = await tx
            .select({ id: storeCredits.id })
            .from(storeCredits)
            .where(and(eq(storeCredits.userId, userId), eq(storeCredits.code, candidate)))
          if (!taken) code = candidate
        }
        if (!code) throw new Error('CODE')
        const expiresAt = new Date(Date.now() + valeDays * 24 * 60 * 60 * 1000)
        const [row] = await tx
          .insert(storeCredits)
          .values({
            userId,
            code,
            customerName: customer,
            amount: money(refundCents),
            balance: money(refundCents),
            expiresAt,
            originSaleGroupId: groupId,
          })
          .returning()
        credit = { id: row.id, code, amount: refundCents / 100, expiresAt: expiresAt.toISOString(), customerName: customer }
      }

      const [exchange] = await tx
        .insert(saleExchanges)
        .values({
          userId,
          originSaleGroupId: groupId,
          customerName: customer,
          returnedValue: money(returnedCents),
          takenValue: money(takenCents),
          difference: money(diffCents),
          settleMethod: settleUsed,
          creditId: credit?.id ?? null,
          detail: JSON.stringify({ returned: returnedDetail, taken: takenDetail, wasPending }),
          createdByName: userName,
        })
        .returning()
      if (credit) await tx.update(storeCredits).set({ exchangeId: exchange.id }).where(eq(storeCredits.id, credit.id))

      const cashDeltaCents =
        chargeCents > 0 ? chargeCents : refundCents > 0 && settleUsed && MONEY.includes(settleUsed) ? -refundCents : 0

      return {
        groupId,
        settleUsed,
        cashDeltaCents,
        data: {
          returnedValue: returnedCents / 100,
          takenValue: takenCents / 100,
          difference: diffCents / 100,
          cashDelta: cashDeltaCents / 100,
          settle: settleUsed,
          status,
          customerName: customer,
          credit,
        },
      }
    })

    // Caixa: diferença paga agora (+) ou dinheiro devolvido (−), na forma escolhida
    if (out.cashDeltaCents !== 0 && out.settleUsed) {
      await ensureCashSessionOpen(userId)
      await recordPayment({
        userId,
        amount: out.cashDeltaCents / 100,
        method: out.settleUsed,
        kind: 'troca',
        saleGroupId: out.groupId,
      })
    }

    revalidatePath('/')
    revalidatePath('/vendas')
    revalidatePath('/produtos')
    return { success: true, data: out.data }
  } catch (err) {
    const code = err instanceof Error ? err.message : ''
    if (!MESSAGES[code]) {
      console.error(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'error',
          service_name: 'exchange-service',
          message: 'Falha ao registrar a troca',
          error: code || String(err),
        })
      )
    }
    return { success: false, error: MESSAGES[code] || 'Não foi possível registrar a troca. Nada foi alterado.' }
  }
}
