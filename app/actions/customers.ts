'use server'

import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { auth } from '@/lib/auth'
import { getPhoneMap, saveCustomerPhone } from '@/lib/customer-contacts'
import { normalizePhoneBR } from '@/lib/phone'

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) throw new Error('Unauthorized')
  return session.user.id
}

/** Telefones das clientes: nome normalizado → número. */
export async function getCustomerPhones(): Promise<Record<string, string>> {
  try {
    return await getPhoneMap(await getUserId())
  } catch {
    return {}
  }
}

/** Salva o telefone (WhatsApp) da cliente. Vazio tira o número. */
export async function setCustomerPhone(name: string, phone: string): Promise<{ success: boolean; error?: string }> {
  try {
    const userId = await getUserId()
    if (typeof name !== 'string' || !name.trim()) return { success: false, error: 'Informe o nome da cliente.' }
    if (typeof phone !== 'string') return { success: false, error: 'Telefone inválido.' }
    if (phone.trim() && !normalizePhoneBR(phone)) return { success: false, error: 'Telefone inválido. Use DDD + número, ex.: (11) 98765-4321.' }
    const ok = await saveCustomerPhone(userId, name, phone.trim() || null)
    if (!ok) return { success: false, error: 'Não foi possível salvar o telefone agora.' }
    revalidatePath('/vendas')
    revalidatePath('/vender')
    return { success: true }
  } catch {
    return { success: false, error: 'Sessão expirada. Entre de novo.' }
  }
}
