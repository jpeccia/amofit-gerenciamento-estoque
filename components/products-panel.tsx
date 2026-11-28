'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Search, Plus, Minus, Pencil, Trash2, FileText, Share2, Package, ChevronDown, Eye, EyeOff, ScanLine } from 'lucide-react'
import { CATEGORIES, formatBRL, type Movement, type Product } from '@/lib/constants'
import { groupByModel, type ProductModel } from '@/lib/product-models'
import { createProduct, adjustStock, deleteProduct, updateProduct } from '@/app/actions/products'
import { AddProductDialog } from '@/components/add-product-dialog'
import { EditProductDialog } from '@/components/edit-product-dialog'
import { generateProductsInventoryPDF } from '@/components/report-generator'
import { TagScanner } from '@/components/tag-scanner'
import type { BarcodeMap } from '@/app/actions/barcodes'

type Alert = 'todos' | 'acabando' | 'esgotados' | 'semvenda'
const PAGE_SIZE = 12

/**
 * Página de Produtos (conceito "Por modelo"): cada modelo é um card com a grade de
 * tamanhos e − / + em cada tamanho. No banco, cada tamanho continua sendo um produto.
 */
export function ProductsPanel({
  products,
  sales,
  initialAlert = 'todos',
  focusSearch = false,
  barcodes = {},
}: {
  products: Product[]
  /** Vendas (type 'sale') de todo o tempo, para "vendidas" e "sem venda". */
  sales: Movement[]
  initialAlert?: Alert
  focusSearch?: boolean
  /** Códigos de etiqueta já ligados a peças. */
  barcodes?: BarcodeMap
}) {
  const router = useRouter()
  // Ler etiquetas: liga cada etiqueta à peça (e, se quiser, soma +1 no estoque)
  const [scanOpen, setScanOpen] = useState(false)
  const [scanCount, setScanCount] = useState(0)
  const [barcodeMap, setBarcodeMap] = useState<BarcodeMap>(barcodes)
  useEffect(() => setBarcodeMap(barcodes), [barcodes])

  async function onScanned(p: Product, _color: string | null, opts: { stockAdd: boolean }): Promise<boolean> {
    if (opts.stockAdd) {
      try {
        await adjustStock(p.id, 1)
      } catch {
        return false
      }
    }
    setScanCount((n) => n + 1)
    return true
  }
  const searchRef = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('Todos')
  const [alert, setAlert] = useState<Alert>(initialAlert)
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [managing, setManaging] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addInitial, setAddInitial] = useState<React.ComponentProps<typeof AddProductDialog>['initial']>(null)
  const [editing, setEditing] = useState<Product | null>(null)
  // Preços e valores começam escondidos (a tela fica virada para as clientes); o olho mostra
  const [showValues, setShowValues] = useState(false)
  const money = (v: number) => (showValues ? formatBRL(v) : 'R$ ••••')

  useEffect(() => {
    if (focusSearch) searchRef.current?.focus()
  }, [focusSearch])

  useEffect(() => setLimit(PAGE_SIZE), [search, category, alert])

  const soldById = useMemo(() => {
    const map = new Map<number, number>()
    for (const s of sales) if (s.type === 'sale' && s.productId) map.set(s.productId, (map.get(s.productId) || 0) + s.quantity)
    return map
  }, [sales])

  const models = useMemo(() => groupByModel(products, soldById), [products, soldById])

  const kpis = useMemo(() => {
    let pieces = 0
    let value = 0
    let cost = 0
    let out = 0
    let last = 0
    for (const p of products) {
      pieces += p.quantity
      value += Number(p.price) * p.quantity
      cost += (p.costPrice ? Number(p.costPrice) : 0) * p.quantity
      if (p.quantity === 0) out++
      if (p.quantity === 1) last++
    }
    return { pieces, value, cost, out, last }
  }, [products])

  const counts = useMemo(
    () => ({
      todos: models.length,
      acabando: models.filter((m) => m.lastPieceCount > 0).length,
      esgotados: models.filter((m) => m.outCount > 0).length,
      semvenda: models.filter((m) => m.sold === 0 && m.totalQty > 0).length,
    }),
    [models]
  )

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return models.filter((m) => {
      if (category !== 'Todos' && m.category !== category) return false
      if (alert === 'acabando' && m.lastPieceCount === 0) return false
      if (alert === 'esgotados' && m.outCount === 0) return false
      if (alert === 'semvenda' && !(m.sold === 0 && m.totalQty > 0)) return false
      if (!term) return true
      return m.name.toLowerCase().includes(term) || m.refs.some((r) => r.toLowerCase().includes(term))
    })
  }, [models, search, category, alert])

  async function changeStock(p: Product, delta: number) {
    if (delta < 0 && p.quantity === 0) return
    setBusyId(p.id)
    try {
      await adjustStock(p.id, delta)
      router.refresh()
    } catch {
      toast.error('Não foi possível ajustar o estoque.')
    } finally {
      setBusyId(null)
    }
  }

  async function removeSize(p: Product) {
    if (!window.confirm(`Excluir ${p.name} tamanho ${p.size} do cadastro? O histórico de vendas continua salvo.`)) return
    setBusyId(p.id)
    try {
      await deleteProduct(p.id)
      toast.success(`${p.name} ${p.size} excluído`)
      router.refresh()
    } catch {
      toast.error('Não foi possível excluir.')
    } finally {
      setBusyId(null)
    }
  }

  function addSizeTo(m: ProductModel) {
    const base = m.items[0]
    setAddInitial({
      name: m.name,
      category: m.category,
      price: Number(base.price),
      costPrice: base.costPrice ? Number(base.costPrice) : null,
      colors: base.colors || '',
      sku: base.sku || '',
    })
    setAddOpen(true)
  }

  function shareRestock() {
    const items = products.filter((p) => p.quantity <= 1).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
    if (items.length === 0) return toast.info('Nenhum tamanho esgotado ou na última peça.')
    let text = '*Amo Fit - Lista de Reposição* 🛍️\n\n'
    for (const p of items) text += `• *${p.name}* (${p.size}) - ${p.quantity === 0 ? 'esgotado' : 'última peça'}\n`
    navigator.clipboard?.writeText(text).catch(() => {})
    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank')
    toast.success('Lista de reposição copiada!')
  }

  const priceText = (m: ProductModel) =>
    m.minPrice === m.maxPrice ? money(m.minPrice) : `${money(m.minPrice)} a ${money(m.maxPrice)}`

  const alertChips: { key: Alert; label: string }[] = [
    { key: 'todos', label: 'Todos' },
    { key: 'acabando', label: 'Última peça' },
    { key: 'esgotados', label: 'Esgotados' },
    { key: 'semvenda', label: 'Sem venda' },
  ]

  return (
    <div className="flex flex-col gap-4">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Package className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-heading text-xl font-extrabold">Produtos</h1>
            <p className="text-xs text-muted-foreground">Estoque por modelo e tamanho</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setScanCount(0)
              setScanOpen(true)
            }}
            className="flex h-9 items-center gap-1.5 rounded-xl border border-brand-purple/40 bg-accent px-3 text-xs font-bold text-brand-purple cursor-pointer"
          >
            <ScanLine className="h-4 w-4" />
            Ler etiquetas
          </button>
          <button
            type="button"
            onClick={() => setShowValues((v) => !v)}
            aria-pressed={showValues}
            className={`flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold cursor-pointer ${
              showValues ? 'border-border bg-card text-muted-foreground' : 'border-brand-purple/40 bg-accent text-brand-purple'
            }`}
          >
            {showValues ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            {showValues ? 'Ocultar valores' : 'Mostrar valores'}
          </button>
          <button
            type="button"
            onClick={() => {
              generateProductsInventoryPDF(products)
              toast.success('Inventário gerado!')
            }}
            className="flex h-9 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-bold cursor-pointer hover:bg-muted/50"
          >
            <FileText className="h-4 w-4" />
            Inventário (PDF)
          </button>
          <button
            type="button"
            onClick={shareRestock}
            className="flex h-9 items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-card px-3 text-xs font-bold text-emerald-600 cursor-pointer hover:bg-emerald-500/10 dark:text-emerald-400"
          >
            <Share2 className="h-4 w-4" />
            Lista de reposição
          </button>
          <button
            type="button"
            onClick={() => {
              setAddInitial(null)
              setAddOpen(true)
            }}
            className="flex h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-brand-purple to-primary px-3 text-xs font-bold text-white cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Novo produto
          </button>
        </div>
      </div>

      {/* Números do estoque */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <div className="rounded-xl bg-muted p-3">
          <span className="block text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Peças</span>
          <span className="font-heading text-lg font-extrabold tabular-nums">{kpis.pieces}</span>
          <span className="block text-[11px] font-semibold text-muted-foreground">{models.length} modelos</span>
        </div>
        <div className="rounded-xl bg-muted p-3">
          <span className="block text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Valor de venda</span>
          <span className="whitespace-nowrap font-heading text-lg font-extrabold tabular-nums">{money(kpis.value)}</span>
          <span className="block text-[11px] font-semibold text-muted-foreground">custo {money(kpis.cost)}</span>
        </div>
        <button
          type="button"
          onClick={() => setAlert('esgotados')}
          className="rounded-xl bg-destructive/10 p-3 text-left cursor-pointer"
        >
          <span className="block text-[10px] font-extrabold uppercase tracking-wider text-destructive">Esgotados</span>
          <span className="font-heading text-lg font-extrabold tabular-nums text-destructive">{kpis.out}</span>
          <span className="block text-[11px] font-semibold text-muted-foreground">tamanhos zerados</span>
        </button>
        <button
          type="button"
          onClick={() => setAlert('acabando')}
          className="rounded-xl bg-amber-500/10 p-3 text-left cursor-pointer"
        >
          <span className="block text-[10px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">Última peça</span>
          <span className="font-heading text-lg font-extrabold tabular-nums text-amber-700 dark:text-amber-400">{kpis.last}</span>
          <span className="block text-[11px] font-semibold text-muted-foreground">repor em breve</span>
        </button>
      </div>

      {/* Filtros */}
      <div className="flex flex-col gap-2.5">
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={searchRef}
            id="produtos-busca"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar modelo ou referência…"
            className="h-10 w-full rounded-xl border border-input bg-card pl-10 pr-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
          {alertChips.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setAlert(c.key)}
              aria-pressed={alert === c.key}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-bold cursor-pointer ${
                alert === c.key ? 'border-brand-purple bg-brand-purple text-brand-purple-foreground' : 'border-border bg-card text-muted-foreground'
              }`}
            >
              {c.label}
              <span className="ml-1 opacity-75">{counts[c.key]}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
          {['Todos', ...CATEGORIES].map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              aria-pressed={category === c}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-bold cursor-pointer ${
                category === c ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {/* Modelos */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          Nenhum modelo encontrado com esses filtros.
        </div>
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-2">
          {filtered.slice(0, limit).map((m) => {
            const isManaging = managing === m.key
            const margin = m.cost != null && m.minPrice > 0 ? Math.round(((m.minPrice - m.cost) / m.minPrice) * 100) : null
            return (
              <div key={m.key} className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-heading text-sm font-extrabold">{m.name}</p>
                    <p className="text-[11px] font-medium text-muted-foreground">
                      {m.category}
                      {m.refs.length > 0 && ` · ${m.refs.length === 1 ? m.refs[0] : `${m.refs.length} refs`}`}
                      {` · ${priceText(m)}`}
                      {margin !== null && showValues && ` · margem ${margin}%`}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-heading text-sm font-extrabold tabular-nums">{m.totalQty} pç</p>
                    {m.sold === 0 ? (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold text-muted-foreground">Sem venda</span>
                    ) : (
                      <span className="text-[11px] font-semibold text-muted-foreground">{m.sold} vendidas</span>
                    )}
                  </div>
                </div>

                {/* Grade de tamanhos */}
                <div className="grid grid-cols-[repeat(auto-fill,minmax(66px,1fr))] gap-1.5">
                  {m.items.map((p) => {
                    const tone =
                      p.quantity === 0
                        ? 'border-destructive/30 bg-destructive/10'
                        : p.quantity === 1
                          ? 'border-amber-500/30 bg-amber-500/10'
                          : 'border-border bg-background'
                    return (
                      <div key={p.id} className={`flex flex-col items-center gap-1 rounded-xl border p-1.5 ${tone}`}>
                        <button
                          type="button"
                          onClick={() => setEditing(p)}
                          className="text-[11px] font-extrabold text-muted-foreground hover:text-foreground cursor-pointer"
                          title={`Editar ${p.name} ${p.size}`}
                        >
                          {p.size}
                        </button>
                        <span className={`font-heading text-lg font-extrabold leading-none tabular-nums ${p.quantity === 0 ? 'text-destructive' : ''}`}>
                          {p.quantity}
                        </span>
                        <span className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => changeStock(p, -1)}
                            disabled={busyId === p.id || p.quantity === 0}
                            className="flex h-6 w-6 items-center justify-center rounded-md border border-border bg-card cursor-pointer disabled:opacity-40"
                            aria-label={`Diminuir ${p.name} ${p.size}`}
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => changeStock(p, 1)}
                            disabled={busyId === p.id}
                            className="flex h-6 w-6 items-center justify-center rounded-md border border-border bg-card cursor-pointer disabled:opacity-40"
                            aria-label={`Aumentar ${p.name} ${p.size}`}
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </span>
                      </div>
                    )
                  })}
                  <button
                    type="button"
                    onClick={() => addSizeTo(m)}
                    className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-primary/40 p-1.5 text-primary cursor-pointer hover:bg-primary/5"
                  >
                    <Plus className="h-4 w-4" />
                    <span className="text-[10px] font-extrabold">Tamanho</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-muted-foreground">
                    {m.colors.length > 0 ? `Cores: ${m.colors.join(', ')}` : 'Sem cores cadastradas'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setManaging(isManaging ? null : m.key)}
                    aria-expanded={isManaging}
                    className="flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-[11px] font-bold cursor-pointer hover:bg-muted/50"
                  >
                    <Pencil className="h-3 w-3" />
                    Editar
                    <ChevronDown className={`h-3 w-3 transition-transform ${isManaging ? 'rotate-180' : ''}`} />
                  </button>
                </div>

                {isManaging && (
                  <ul className="flex flex-col rounded-xl border border-border">
                    {m.items.map((p) => (
                      <li key={p.id} className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs last:border-0">
                        <span className="w-8 font-extrabold">{p.size}</span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">
                          {money(Number(p.price))}
                          {p.sku ? ` · ${p.sku}` : ''}
                          {p.colors ? ` · ${p.colors}` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditing(p)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted cursor-pointer"
                          aria-label={`Editar ${p.size}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeSize(p)}
                          disabled={busyId === p.id}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-destructive hover:bg-destructive/10 cursor-pointer"
                          aria-label={`Excluir ${p.size}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
      )}

      {filtered.length > limit && (
        <button
          type="button"
          onClick={() => setLimit((l) => l + PAGE_SIZE)}
          className="mx-auto h-10 rounded-xl border border-border bg-card px-5 text-sm font-bold cursor-pointer hover:bg-muted/50"
        >
          Mostrar mais ({filtered.length - limit} modelos)
        </button>
      )}

      <TagScanner
        mode="estoque"
        open={scanOpen}
        onClose={() => {
          setScanOpen(false)
          router.refresh()
        }}
        products={products}
        barcodes={barcodeMap}
        cartCount={scanCount}
        onAdd={onScanned}
        onRemove={async (p, _color, opts) => {
          // "Corrigir": tira o +1 que entrou na peça errada
          if (opts.stockAdd) {
            try {
              await adjustStock(p.id, -1)
            } catch {
              toast.error(`Não consegui tirar 1 de ${p.name} ${p.size}. Ajuste à mão.`)
            }
          }
          setScanCount((n) => Math.max(0, n - 1))
        }}
        onLinked={(code, productId, color) => setBarcodeMap((m) => ({ ...m, [code]: { productId, color } }))}
        onGoPay={() => {
          setScanOpen(false)
          router.refresh()
        }}
      />

      <AddProductDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        initial={addInitial}
        onAddProduct={async (input) => {
          await createProduct(input)
          router.refresh()
        }}
      />
      <EditProductDialog
        open={editing !== null}
        onOpenChange={(o) => {
          if (!o) setEditing(null)
        }}
        product={editing}
        onUpdateProduct={async (id, input) => {
          await updateProduct(id, input)
          router.refresh()
        }}
      />
    </div>
  )
}
