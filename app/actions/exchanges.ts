'use server'

import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { randomUUID } from 'crypto'
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm'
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

/** O que a troca guarda para poder ser desfeita (dentro de sale_exchanges.detail). */
interface UndoSnapshot {
  before: {
    id: number
    quantity: number
    total: string
    amountPaid: string
    paymentStatus: string
    paidAt: string | null
    customerName: string | null
  }[]
  returns: { id: number; productId: number | null; quantity: number }[]
  inserted: { id: number; productId: number; quantity: number }[]
  after: { id: number; totalCents: number; paidCents: number }[]
  cashDeltaCents: number
  settle: ExchangeSettle | null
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

      // "Foto" da venda antes da troca, para poder desfazer depois
      const undoBefore = rows.map((r) => ({
        id: r.id,
        quantity: r.quantity,
        total: r.total,
        amountPaid: r.amountPaid,
        paymentStatus: r.paymentStatus,
        paidAt: r.paidAt ? r.paidAt.toISOString() : null,
        customerName: r.customerName,
      }))
      const undoReturns: { id: number; productId: number | null; quantity: number }[] = []
      const undoInserted: { id: number; productId: number; quantity: number }[] = []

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
          const [ret] = await tx.insert(sales).values({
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
          }).returning({ id: sales.id })
          undoReturns.push({ id: ret.id, productId: ok ? row.productId : null, quantity: p.quantity })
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
        undoInserted.push({ id: inserted.id, productId: product.id, quantity: item.quantity })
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

      const cashDeltaCents =
        chargeCents > 0 ? chargeCents : refundCents > 0 && settleUsed && MONEY.includes(settleUsed) ? -refundCents : 0

      const undo: UndoSnapshot = {
        before: undoBefore,
        returns: undoReturns,
        inserted: undoInserted,
        after: liveList.map(([id, l], i) => ({ id, totalCents: l.totalCents, paidCents: shares[i] })),
        cashDeltaCents,
        settle: settleUsed,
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
          detail: JSON.stringify({ returned: returnedDetail, taken: takenDetail, wasPending, undo }),
          createdByName: userName,
        })
        .returning({ id: saleExchanges.id })
      if (credit) await tx.update(storeCredits).set({ exchangeId: exchange.id }).where(eq(storeCredits.id, credit.id))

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

const UNDO_MESSAGES: Record<string, string> = {
  NOT_FOUND: 'Troca não encontrada.',
  ALREADY: 'Essa troca já foi desfeita.',
  NOT_LAST: 'Só dá para desfazer a última troca desta venda.',
  OLD: 'Essa troca foi feita antes de existir o "desfazer". Ajuste pela edição da venda.',
  CHANGED: 'A venda mudou depois da troca (recebimento ou edição). Desfaça essas mudanças antes.',
  CREDIT_USED: 'O vale-troca dessa troca já foi usado numa compra. Desfaça essa compra antes.',
}

/**
 * Desfaz a última troca de uma venda: a venda volta a ser como era antes, as peças novas
 * voltam para o estoque, as que tinham voltado saem de novo, o vale é cancelado e o
 * dinheiro que entrou ou saiu do caixa é estornado. Só atualiza linhas (nada é apagado).
 */
export async function undoExchange(exchangeId: number): Promise<{ success: boolean; error?: string }> {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) return { success: false, error: 'Sessão expirada. Entre de novo.' }
  const userId = session.user.id
  if (!(await exchangeSchemaReady)) return { success: false, error: 'O desfazer ainda não está disponível. Tente em instantes.' }

  try {
    const out = await db.transaction(async (tx) => {
      const [ex] = await tx
        .select()
        .from(saleExchanges)
        .where(and(eq(saleExchanges.id, exchangeId), eq(saleExchanges.userId, userId)))
        .for('update')
      if (!ex) throw new Error('NOT_FOUND')
      if (ex.undoneAt) throw new Error('ALREADY')

      const [latest] = await tx
        .select({ id: saleExchanges.id })
        .from(saleExchanges)
        .where(and(eq(saleExchanges.userId, userId), eq(saleExchanges.originSaleGroupId, ex.originSaleGroupId), isNull(saleExchanges.undoneAt)))
        .orderBy(desc(saleExchanges.createdAt), desc(saleExchanges.id))
        .limit(1)
      if (!latest || latest.id !== ex.id) throw new Error('NOT_LAST')

      let undo: UndoSnapshot | null = null
      try {
        undo = (JSON.parse(ex.detail) as { undo?: UndoSnapshot }).undo || null
      } catch {
        undo = null
      }
      if (!undo) throw new Error('OLD')

      // A venda precisa estar exatamente como a troca deixou
      for (const a of undo.after) {
        const [row] = await tx.select().from(sales).where(and(eq(sales.id, a.id), eq(sales.userId, userId)))
        if (!row || row.deletedAt || cents(row.total) !== a.totalCents || cents(row.amountPaid) !== a.paidCents) {
          throw new Error('CHANGED')
        }
      }

      // Vale: só cancela se ainda não foi usado
      if (ex.creditId) {
        const [credit] = await tx.select().from(storeCredits).where(eq(storeCredits.id, ex.creditId)).for('update')
        if (credit && !credit.deletedAt) {
          if (cents(credit.balance) < cents(credit.amount) || credit.status !== 'ativo') throw new Error('CREDIT_USED')
          await tx.update(storeCredits).set({ status: 'cancelado', balance: '0.00' }).where(eq(storeCredits.id, credit.id))
        }
      }

      const now = new Date()
      // Peças novas: saem da venda e voltam para o estoque
      for (const n of undo.inserted) {
        await tx.update(sales).set({ deletedAt: now }).where(and(eq(sales.id, n.id), eq(sales.userId, userId)))
        await tx
          .update(products)
          .set({ quantity: sql`${products.quantity} + ${n.quantity}` })
          .where(and(eq(products.id, n.productId), eq(products.userId, userId)))
      }
      // Peças que tinham voltado: saem do estoque de novo (as com defeito não tinham entrado)
      for (const r of undo.returns) {
        await tx.update(sales).set({ deletedAt: now }).where(and(eq(sales.id, r.id), eq(sales.userId, userId)))
        if (r.productId) {
          await tx
            .update(products)
            .set({ quantity: sql`GREATEST(0, ${products.quantity} - ${r.quantity})` })
            .where(and(eq(products.id, r.productId), eq(products.userId, userId)))
        }
      }
      // A venda volta a ser como era
      for (const b of undo.before) {
        await tx
          .update(sales)
          .set({
            quantity: b.quantity,
            total: b.total,
            amountPaid: b.amountPaid,
            paymentStatus: b.paymentStatus,
            paidAt: b.paidAt ? new Date(b.paidAt) : null,
            customerName: b.customerName,
            deletedAt: null,
          })
          .where(and(eq(sales.id, b.id), eq(sales.userId, userId)))
      }

      await tx.update(saleExchanges).set({ undoneAt: now }).where(eq(saleExchanges.id, ex.id))
      return { groupId: ex.originSaleGroupId, cashDeltaCents: undo.cashDeltaCents, settle: undo.settle }
    })

    // Estorna no caixa o que a troca tinha feito entrar ou sair
    if (out.cashDeltaCents !== 0 && out.settle) {
      await recordPayment({ userId, amount: -out.cashDeltaCents / 100, method: out.settle, kind: 'troca', saleGroupId: out.groupId })
    }

    revalidatePath('/')
    revalidatePath('/vendas')
    revalidatePath('/produtos')
    return { success: true }
  } catch (err) {
    const code = err instanceof Error ? err.message : ''
    if (!UNDO_MESSAGES[code]) console.error('Falha ao desfazer a troca:', err)
    return { success: false, error: UNDO_MESSAGES[code] || 'Não foi possível desfazer a troca. Nada foi alterado.' }
  }
}
