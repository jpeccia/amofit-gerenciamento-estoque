'use server'

import { headers } from 'next/headers'
import { eq, sql } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db, settingsSchemaReady } from '@/lib/db'
import { storeSettings } from '@/lib/db/schema'
import type { PixKeyType, StorePixConfig } from '@/lib/pix-config'

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) throw new Error('Unauthorized')
  return session.user.id
}

const PIX_TYPES: PixKeyType[] = ['CNPJ', 'CPF', 'Celular', 'E-mail', 'Aleatória']

export interface StoreSettings {
  /** null = ainda não foi salvo no servidor. */
  pix: StorePixConfig | null
  monthlyGoal: number | null
  /** false quando a tabela não está pronta (o app segue com o que está no aparelho). */
  available: boolean
}

function cleanPix(input: Partial<StorePixConfig> | null | undefined): StorePixConfig {
  return {
    key: String(input?.key || '').trim().slice(0, 140),
    type: PIX_TYPES.includes(input?.type as PixKeyType) ? (input!.type as PixKeyType) : 'CNPJ',
    beneficiary: String(input?.beneficiary || 'Amo Fit').trim().slice(0, 80) || 'Amo Fit',
    city: String(input?.city || '').trim().slice(0, 60),
  }
}

async function upsert(userId: string, key: string, value: string) {
  await db
    .insert(storeSettings)
    .values({ userId, key, value })
    .onConflictDoUpdate({ target: [storeSettings.userId, storeSettings.key], set: { value, updatedAt: sql`now()` } })
}

/** Chave Pix e meta do mês salvas no servidor. */
export async function getStoreSettings(): Promise<StoreSettings> {
  try {
    const userId = await getUserId()
    if (!(await settingsSchemaReady)) return { pix: null, monthlyGoal: null, available: false }
    const rows = await db.select().from(storeSettings).where(eq(storeSettings.userId, userId))
    const byKey = new Map(rows.map((r) => [r.key, r.value]))
    let pix: StorePixConfig | null = null
    const rawPix = byKey.get('pix')
    if (rawPix) {
      try {
        pix = cleanPix(JSON.parse(rawPix))
      } catch {
        pix = null
      }
    }
    const rawGoal = byKey.get('monthlyGoal')
    const goal = rawGoal != null ? Number(rawGoal) : null
    return { pix, monthlyGoal: goal != null && Number.isFinite(goal) && goal >= 0 ? goal : null, available: true }
  } catch {
    return { pix: null, monthlyGoal: null, available: false }
  }
}

export async function saveStorePix(config: StorePixConfig): Promise<{ success: boolean }> {
  try {
    const userId = await getUserId()
    if (!(await settingsSchemaReady)) return { success: false }
    await upsert(userId, 'pix', JSON.stringify(cleanPix(config)))
    return { success: true }
  } catch (err) {
    console.error('Falha ao salvar a chave Pix:', err)
    return { success: false }
  }
}

/** Meta do mês em R$ (0 = sem meta). */
export async function saveMonthlyGoal(goal: number): Promise<{ success: boolean }> {
  try {
    const userId = await getUserId()
    if (typeof goal !== 'number' || !Number.isFinite(goal) || goal < 0 || goal > 100_000_000) return { success: false }
    if (!(await settingsSchemaReady)) return { success: false }
    await upsert(userId, 'monthlyGoal', String(Math.round(goal * 100) / 100))
    return { success: true }
  } catch (err) {
    console.error('Falha ao salvar a meta:', err)
    return { success: false }
  }
}

