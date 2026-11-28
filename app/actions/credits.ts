'use server'

import { headers } from 'next/headers'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db, exchangeSchemaReady } from '@/lib/db'
import { saleExchanges, storeCredits } from '@/lib/db/schema'

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) throw new Error('Unauthorized')
  return session.user.id
}

export interface StoreCredit {
  id: number
  code: string
  customerName: string
  amount: number
  balance: number
  expiresAt: Date | null
  status: string
  createdAt: Date
}

export interface ExchangeRecord {
  id: number
  originSaleGroupId: string
  createdAt: Date
  returnedValue: number
  takenValue: number
  difference: number
  settleMethod: string | null
}

/** Every vale-troca of the shop (newest first). Empty when the tables are not ready. */
export async function getStoreCredits(): Promise<StoreCredit[]> {
  try {
    const userId = await getUserId()
    if (!(await exchangeSchemaReady)) return []
    const rows = await db
      .select()
      .from(storeCredits)
      .where(and(eq(storeCredits.userId, userId), isNull(storeCredits.deletedAt)))
      .orderBy(desc(storeCredits.createdAt))
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      customerName: r.customerName,
      amount: Number(r.amount),
      balance: Number(r.balance),
      expiresAt: r.expiresAt,
      status: r.status,
      createdAt: r.createdAt,
    }))
  } catch (err) {
    console.error('Falha ao carregar os vales:', err)
    return []
  }
}

/** Trocas registradas (para marcar a venda como "trocada"). */
export async function getExchanges(): Promise<ExchangeRecord[]> {
  try {
    const userId = await getUserId()
    if (!(await exchangeSchemaReady)) return []
    const rows = await db
      .select()
      .from(saleExchanges)
      .where(and(eq(saleExchanges.userId, userId), isNull(saleExchanges.undoneAt)))
      .orderBy(desc(saleExchanges.createdAt))
    return rows.map((r) => ({
      id: r.id,
      originSaleGroupId: r.originSaleGroupId,
      createdAt: r.createdAt,
      returnedValue: Number(r.returnedValue),
      takenValue: Number(r.takenValue),
      difference: Number(r.difference),
      settleMethod: r.settleMethod,
    }))
  } catch (err) {
    console.error('Falha ao carregar as trocas:', err)
    return []
  }
}
