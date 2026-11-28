/**
 * Telefone das clientes (tabela customer_contacts). Não é 'use server': recebe o userId,
 * então só é chamado por outras ações do servidor. Tudo best-effort: nunca trava uma venda.
 */
import { eq, sql } from 'drizzle-orm'
import { db, contactsSchemaReady } from '@/lib/db'
import { customerContacts } from '@/lib/db/schema'
import { normalizeName } from '@/lib/customers'
import { normalizePhoneBR } from '@/lib/phone'

/** Guarda (ou troca) o telefone da cliente. Telefone vazio apaga só o número, não a cliente. */
export async function saveCustomerPhone(userId: string, name: string, phone: string | null): Promise<boolean> {
  const clean = name.replace(/\s+/g, ' ').trim()
  if (!clean) return false
  const normalized = phone && phone.trim() ? normalizePhoneBR(phone) : null
  if (phone && phone.trim() && !normalized) return false
  try {
    if (!(await contactsSchemaReady)) return false
    await db
      .insert(customerContacts)
      .values({ userId, nameKey: normalizeName(clean), name: clean, phone: normalized })
      .onConflictDoUpdate({
        target: [customerContacts.userId, customerContacts.nameKey],
        set: { phone: normalized, name: clean, updatedAt: sql`now()` },
      })
    return true
  } catch (err) {
    console.error('Falha ao salvar o telefone da cliente:', err)
    return false
  }
}

/** nome normalizado → telefone ("5511987654321"). */
export async function getPhoneMap(userId: string): Promise<Record<string, string>> {
  try {
    if (!(await contactsSchemaReady)) return {}
    const rows = await db
      .select({ nameKey: customerContacts.nameKey, phone: customerContacts.phone })
      .from(customerContacts)
      .where(eq(customerContacts.userId, userId))
    const out: Record<string, string> = {}
    for (const r of rows) if (r.phone) out[r.nameKey] = r.phone
    return out
  } catch (err) {
    console.error('Falha ao carregar os telefones:', err)
    return {}
  }
}
