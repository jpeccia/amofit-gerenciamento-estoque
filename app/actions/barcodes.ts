'use server'

import { headers } from 'next/headers'
import { and, eq, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { auth } from '@/lib/auth'
import { db, barcodesSchemaReady } from '@/lib/db'
import { productBarcodes, products, sales } from '@/lib/db/schema'
import { CATEGORIES, SIZES } from '@/lib/constants'

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) throw new Error('Unauthorized')
  return session.user.id
}

export type BarcodeMap = Record<string, { productId: number; color: string | null }>

const cleanCode = (code: string) => String(code || '').trim().replace(/\s+/g, '').slice(0, 64)

/** Códigos já conhecidos: código → peça e cor. */
export async function getBarcodeMap(): Promise<BarcodeMap> {
  try {
    const userId = await getUserId()
    if (!(await barcodesSchemaReady)) return {}
    const rows = await db
      .select({ code: productBarcodes.code, productId: productBarcodes.productId, color: productBarcodes.color })
      .from(productBarcodes)
      .where(eq(productBarcodes.userId, userId))
    const out: BarcodeMap = {}
    for (const r of rows) out[r.code] = { productId: r.productId, color: r.color }
    return out
  } catch {
    return {}
  }
}

/** Liga (ou troca) um código de barras a uma peça/cor. */
export async function linkBarcode(code: string, productId: number, color: string | null): Promise<{ success: boolean }> {
  try {
    const userId = await getUserId()
    const c = cleanCode(code)
    if (!c || typeof productId !== 'number') return { success: false }
    if (!(await barcodesSchemaReady)) return { success: false }
    const [p] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, productId), eq(products.userId, userId)))
    if (!p) return { success: false }
    const colorVal = color && color.trim() ? color.trim().slice(0, 60) : null
    await db
      .insert(productBarcodes)
      .values({ userId, code: c, productId, color: colorVal })
      .onConflictDoUpdate({
        target: [productBarcodes.userId, productBarcodes.code],
        set: { productId, color: colorVal, createdAt: sql`now()` },
      })
    return { success: true }
  } catch (err) {
    console.error('Falha ao ligar o código de barras:', err)
    return { success: false }
  }
}

/**
 * Peça nova lida na etiqueta: cadastra (com 1 em estoque, para poder vender agora) e já
 * liga o código. Devolve o id para entrar na cesta.
 */
export async function createProductFromTag(input: {
  code: string
  name: string
  sku: string
  size: string
  color: string
  price: number
  category: string
}): Promise<{ success: boolean; productId?: number; error?: string }> {
  try {
    const userId = await getUserId()
    const name = String(input.name || '').trim().slice(0, 100)
    if (!name) return { success: false, error: 'Informe o nome da peça.' }
    if (!SIZES.includes(input.size as (typeof SIZES)[number])) return { success: false, error: 'Tamanho inválido.' }
    if (!(typeof input.price === 'number' && input.price > 0)) return { success: false, error: 'Informe o preço.' }
    const category = CATEGORIES.includes(input.category as (typeof CATEGORIES)[number]) ? input.category : CATEGORIES[0]
    const [p] = await db
      .insert(products)
      .values({
        userId,
        name,
        category,
        size: input.size,
        quantity: 1,
        price: input.price.toFixed(2),
        colors: input.color?.trim() || null,
        sku: input.sku?.trim() || null,
      })
      .returning({ id: products.id, name: products.name, category: products.category, size: products.size, price: products.price, sku: products.sku })
    // Entrada de estoque registrada, como no cadastro normal
    await db.insert(sales).values({
      userId,
      productId: p.id,
      productName: p.name,
      category: p.category,
      size: p.size,
      quantity: 1,
      unitPrice: p.price,
      total: '0.00',
      paymentMethod: '—',
      type: 'restock',
      sku: p.sku || null,
    })
    if (input.code) await linkBarcode(input.code, p.id, input.color || null)
    revalidatePath('/')
    revalidatePath('/produtos')
    return { success: true, productId: p.id }
  } catch (err) {
    console.error('Falha ao cadastrar a peça da etiqueta:', err)
    return { success: false, error: 'Não foi possível cadastrar a peça.' }
  }
}
