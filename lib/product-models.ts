/**
 * Groups products (one row per size in the database) into models for the Produtos page.
 * Pure functions: no React, no database.
 */
import { SIZES, type Product } from '@/lib/constants'

export interface ProductModel {
  /** Nome normalizado (minúsculas, sem espaços extras). */
  key: string
  name: string
  category: string
  /** Um item por tamanho, na ordem da grade (PP, P, M, G, GG, G1…). */
  items: Product[]
  totalQty: number
  /** Peças vendidas (todos os tamanhos). */
  sold: number
  minPrice: number
  maxPrice: number
  /** Custo do primeiro tamanho que tem custo cadastrado. */
  cost: number | null
  colors: string[]
  refs: string[]
  /** Tamanhos zerados. */
  outCount: number
  /** Tamanhos com só 1 peça. */
  lastPieceCount: number
}

export function modelKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Posição do tamanho na grade (tamanhos fora da lista vão para o fim). */
export function sizeOrder(size: string): number {
  const i = (SIZES as readonly string[]).indexOf(size)
  return i >= 0 ? i : SIZES.length
}

function splitColors(colors: string | null | undefined): string[] {
  return (colors || '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
}

export function groupByModel(products: Product[], soldByProductId: Map<number, number>): ProductModel[] {
  const map = new Map<string, Product[]>()
  for (const p of products) {
    const key = modelKey(p.name)
    map.set(key, [...(map.get(key) || []), p])
  }

  const models: ProductModel[] = []
  for (const [key, list] of map) {
    const items = [...list].sort((a, b) => sizeOrder(a.size) - sizeOrder(b.size) || a.size.localeCompare(b.size))
    const prices = items.map((p) => Number(p.price))
    const colorSet = new Set<string>()
    const refSet = new Set<string>()
    let totalQty = 0
    let sold = 0
    let outCount = 0
    let lastPieceCount = 0
    let cost: number | null = null
    for (const p of items) {
      totalQty += p.quantity
      sold += soldByProductId.get(p.id) || 0
      if (p.quantity === 0) outCount++
      if (p.quantity === 1) lastPieceCount++
      if (cost === null && p.costPrice) cost = Number(p.costPrice)
      for (const c of splitColors(p.colors)) colorSet.add(c)
      if (p.sku && p.sku.trim()) refSet.add(p.sku.trim())
    }
    models.push({
      key,
      name: items[0].name.trim(),
      category: items[0].category,
      items,
      totalQty,
      sold,
      minPrice: Math.min(...prices),
      maxPrice: Math.max(...prices),
      cost,
      colors: [...colorSet],
      refs: [...refSet],
      outCount,
      lastPieceCount,
    })
  }
  return models.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
}
