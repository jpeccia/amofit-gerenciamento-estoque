'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  ShoppingBag,
  Undo2,
  Receipt,
  Search,
  Wallet,
  Package,
  TrendingUp,
  DollarSign,
  Eye,
  EyeOff,
  QrCode,
  ChevronRight,
  PiggyBank,
} from 'lucide-react'
import { authClient } from '@/lib/auth-client'
import { StockList } from '@/components/stock-list'
import { RecentMovements } from '@/components/recent-movements'
import { ReportsAnalysis } from '@/components/reports-analysis'
import { ReceivePaymentDialog, type ReceiveTarget } from '@/components/receive-payment-dialog'
import { RecentHistory } from '@/components/recent-history'
import { SaleDialog } from '@/components/sale-dialog'
import { ReturnDialog } from '@/components/return-dialog'
import { SalesHistoryDialog } from '@/components/sales-history-dialog'
import { ProductsListDialog } from '@/components/products-list-dialog'
import { EditProductDialog } from '@/components/edit-product-dialog'
import { EditSaleDialog } from '@/components/edit-sale-dialog'
import { PixConfigDialog } from '@/components/pix-config-dialog'
import { HomeSidebar, HomeBottomNav } from '@/components/home-nav'
import { HomeMetaCard } from '@/components/home-meta-card'
import {
  registerSale,
  registerReturn,
  undoMovement,
  markSaleAsPaid,
  updateSale,
} from '@/app/actions/sales'
import { createProduct, adjustStock, deleteProduct, updateProduct } from '@/app/actions/products'
import { formatBRL, type Movement, type Product, type Summary } from '@/lib/constants'

const BALANCE_KEY = 'amofit_show_balance'
const LOW_STOCK_THRESHOLD = 1

export interface MonthSummary {
  totalSales: number
  netProfit: number
  costOfSold: number
  itemsSold: number
  countSales: number
}

type Period = 'dia' | 'mes' | 'geral'

const PERIOD_OPTIONS: { key: Period; label: string }[] = [
  { key: 'dia', label: 'Hoje' },
  { key: 'mes', label: 'Mês' },
  { key: 'geral', label: 'Geral' },
]

/**
 * Main dashboard — "Balcão + Meta" home. Quick sale on top, monthly goal in
 * focus, day indicators, an attention block (fiados / low stock) and the
 * operational lists. Desktop uses a left sidebar; mobile uses a bottom bar.
 */
export function Dashboard({
  userName,
  products,
  summary,
  monthSummary,
  allTimeSummary,
  movements,
  allSales,
  allReturns = [],
}: {
  userName: string
  products: Product[]
  summary: Summary
  monthSummary: MonthSummary
  allTimeSummary: MonthSummary
  movements: Movement[]
  allSales: Movement[]
  allReturns?: Movement[]
}) {
  const router = useRouter()
  const [saleOpen, setSaleOpen] = useState(false)
  const [returnOpen, setReturnOpen] = useState(false)
  const [salesHistoryOpen, setSalesHistoryOpen] = useState(false)
  const [productsListOpen, setProductsListOpen] = useState(false)
  const [editProduct, setEditProduct] = useState<Product | null>(null)
  const [editOpen, setEditOpen] = useState(false)
  const [editSale, setEditSale] = useState<Movement | null>(null)
  const [editSaleOpen, setEditSaleOpen] = useState(false)
  const [pixConfigOpen, setPixConfigOpen] = useState(false)
  const [showBalance, setShowBalance] = useState(true)
  const [period, setPeriod] = useState<Period>('geral')

  useEffect(() => {
    try {
      const saved = localStorage.getItem(BALANCE_KEY)
      if (saved !== null) setShowBalance(saved === 'true')
    } catch {}
  }, [])

  // Vindo de outra página (ex.: /caixa) com ?abrir=...: abre o que foi pedido e limpa o endereço
  useEffect(() => {
    const target = new URLSearchParams(window.location.search).get('abrir')
    if (!target) return
    if (target === 'vendas' || target === 'fiados') setSalesHistoryOpen(true)
    else if (target === 'estoque') setProductsListOpen(true)
    else if (target === 'vender') setSaleOpen(true)
    else if (target === 'pix') setPixConfigOpen(true)
    else if (target === 'relatorios') {
      setTimeout(() => document.getElementById('relatorios')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300)
    }
    router.replace('/', { scroll: false })
  }, [router])

  function toggleBalance() {
    setShowBalance((prev) => {
      const next = !prev
      try {
        localStorage.setItem(BALANCE_KEY, String(next))
      } catch {}
      return next
    })
  }

  const firstName = userName?.split(' ')[0] ?? ''

  const mask = (v: number) => (showBalance ? formatBRL(v) : '••••••')

  const pendingCount = useMemo(() => {
    const groups = new Set<string>()
    for (const s of allSales) {
      if (s.type === 'sale' && s.paymentStatus === 'pending') {
        groups.add(s.saleGroupId || `single-${s.id}`)
      }
    }
    return groups.size
  }, [allSales])

  // Total a receber considerando TODOS os fiados em aberto (não só os de hoje)
  const pendingTotal = useMemo(() => {
    let sum = 0
    for (const s of allSales) {
      if (s.type === 'sale' && s.paymentStatus === 'pending') {
        sum += Number(s.total) - Number(s.amountPaid || 0)
      }
    }
    return sum
  }, [allSales])

  const lowStock = useMemo(
    // "Acabando" = última peça em estoque (esgotados ficam de fora; aparecem na Reposição do Insights)
    () => products.filter((p) => p.quantity > 0 && p.quantity <= LOW_STOCK_THRESHOLD),
    [products]
  )

  async function handleSignOut() {
    await authClient.signOut()
    router.push('/sign-in')
    router.refresh()
  }

  const handleAddProduct = async (input: {
    name: string
    category: string
    size: string
    quantity: number
    price: number
    costPrice?: number | null
    colors?: string
    sku?: string
  }) => {
    await createProduct(input)
    router.refresh()
  }

  const handleAdjustStock = async (id: number, delta: number) => {
    await adjustStock(id, delta)
    router.refresh()
  }

  const handleDeleteProduct = async (id: number) => {
    await deleteProduct(id)
    router.refresh()
  }

  const handleUpdateProduct = async (
    id: number,
    input: {
      name: string
      category: string
      size: string
      price: number
      costPrice?: number | null
      colors?: string
      sku?: string
    }
  ) => {
    await updateProduct(id, input)
    router.refresh()
  }

  const handleRegisterSale = async (
    items: {
      productId?: number | null
      quantity: number
      color?: string
      name?: string
      category?: string
      size?: string
      price?: number
      sku?: string
    }[],
    paymentMethod: string,
    installments?: number,
    paymentStatus?: string,
    customerName?: string,
    discount?: number
  ) => {
    const response = await registerSale({
      items,
      paymentMethod,
      installments,
      paymentStatus,
      customerName,
      discount,
    })
    if (response && !response.success && response.error) {
      throw new Error(response.error.message)
    }
    router.refresh()
  }

  const handleMarkSaleAsPaid = async (saleId: number, amount?: number, method?: string) => {
    const response = await markSaleAsPaid(saleId, amount, method)
    if (response && !response.success && response.error) {
      throw new Error(response.error.message)
    }
    router.refresh()
  }

  const handleRegisterReturn = async (productId: number, qty: number) => {
    await registerReturn({ productId, quantity: qty })
    router.refresh()
  }

  const handleUndoMovement = async (movementId: number) => {
    const response = await undoMovement(movementId)
    if (response && !response.success && response.error) {
      throw new Error(response.error.message)
    }
    router.refresh()
  }

  const handleUpdateSale = async (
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
  ) => {
    const response = await updateSale(saleId, input)
    if (response && !response.success && response.error) {
      throw new Error(response.error.message)
    }
    router.refresh()
  }

  // "Receber" fiado pela home: abre a janela com valor e forma de pagamento
  const [receiveTarget, setReceiveTarget] = useState<ReceiveTarget | null>(null)

  const navHandlers = {
    active: 'resumo' as const,
    onResumo: () => window.scrollTo({ top: 0, behavior: 'smooth' }),
    onVendas: () => setSalesHistoryOpen(true),
    onEstoque: () => setProductsListOpen(true),
    onFiados: () => setSalesHistoryOpen(true),
    onCaixa: () => router.push('/caixa'),
    onRelatorios: () =>
      document.getElementById('relatorios')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
  }

  // Valores do resumo conforme o período escolhido (Hoje / Mês / Geral)
  const periodSales =
    period === 'dia' ? summary.totalSales : period === 'mes' ? monthSummary.totalSales : allTimeSummary.totalSales
  const periodCount =
    period === 'dia' ? summary.countSales : period === 'mes' ? monthSummary.countSales : allTimeSummary.countSales
  const periodItems =
    period === 'dia' ? summary.itemsSold : period === 'mes' ? monthSummary.itemsSold : allTimeSummary.itemsSold
  const periodData = period === 'dia' ? summary : period === 'mes' ? monthSummary : allTimeSummary
  // Lucro bruto: vendas − custo das peças vendidas.
  const periodGross = periodData.totalSales - periodData.costOfSold
  // Lucro líquido: vendas − custo das peças vendidas − reposição de estoque do período
  // (pode ficar negativo quando se compra mais estoque do que se vende).
  const periodNet = periodData.netProfit
  const salesLabel =
    period === 'dia' ? 'Vendas do dia' : period === 'mes' ? 'Vendas do mês' : 'Vendas (todo o tempo)'

  return (
    <div className="min-h-svh bg-background lg:grid lg:grid-cols-[15rem_1fr]">
      <HomeSidebar h={navHandlers} onPix={() => setPixConfigOpen(true)} onSignOut={handleSignOut} />

      <div className="flex min-w-0 flex-col">
        {/* Top bar (mobile shows logo; both show Pix + eye) */}
        <header className="flex items-center justify-between gap-2 border-b border-border bg-card/60 px-4 py-3 lg:px-8">
          <div className="flex items-center gap-3">
            <img
              src="/logoamofit.jpeg"
              alt="AMÔFIT"
              className="h-14 w-auto object-contain mix-blend-multiply lg:hidden"
            />
            <div className="hidden lg:block">
              <p className="text-sm text-muted-foreground">
                Olá{firstName ? `, ${firstName}` : ''} 👋
              </p>
              <h1 className="font-heading text-xl font-extrabold">Resumo de hoje</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleBalance}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
              aria-label={showBalance ? 'Ocultar valores' : 'Mostrar valores'}
              title={showBalance ? 'Ocultar valores' : 'Mostrar valores'}
            >
              {showBalance ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setPixConfigOpen(true)}
              className="flex h-9 items-center gap-1.5 rounded-xl border border-emerald-500/30 px-3 text-xs font-bold text-emerald-600 shadow-sm transition-colors hover:bg-emerald-500/10 dark:text-emerald-400 cursor-pointer lg:hidden"
              title="Configurar Chave Pix"
            >
              <QrCode className="h-4 w-4" />
              Pix
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 pb-28 pt-5 lg:px-8 lg:pb-12">
          {/* QUICK SALE */}
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => setSaleOpen(true)}
              disabled={products.length === 0}
              className="group flex items-center gap-4 rounded-2xl bg-gradient-to-br from-brand-purple to-primary p-5 text-left text-white shadow-lg shadow-primary/20 transition-all hover:scale-[1.005] active:scale-[0.995] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/15">
                <ShoppingBag className="h-6 w-6" />
              </span>
              <span>
                <span className="block font-heading text-lg font-extrabold leading-tight">
                  Registrar Venda
                </span>
                <span className="block text-sm font-medium text-white/85">
                  Dá baixa no estoque · 1 ou vários itens
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                const el = document.getElementById('estoque-busca') as HTMLInputElement | null
                if (el) {
                  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
                  el.focus({ preventScroll: true })
                } else {
                  setProductsListOpen(true)
                }
              }}
              className="flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-left text-muted-foreground shadow-sm transition-colors hover:border-primary/40"
            >
              <Search className="h-[18px] w-[18px]" />
              <span className="text-sm">Buscar produto no estoque…</span>
            </button>
          </div>

          {/* META DO MÊS */}
          <div className="mt-4">
            <HomeMetaCard monthTotal={monthSummary.totalSales} isVisible={showBalance} />
          </div>

          {/* INDICADORES (Hoje / Mês / Geral) */}
          <section className="mt-4">
            <div className="mb-2 flex items-center justify-between px-0.5">
              <h2 className="font-heading text-sm font-extrabold">Resumo</h2>
              <div className="inline-flex rounded-xl border border-border bg-muted p-0.5">
                {PERIOD_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setPeriod(opt.key)}
                    aria-pressed={period === opt.key}
                    className={`rounded-lg px-3 py-1 text-xs font-bold transition-colors cursor-pointer ${
                      period === opt.key
                        ? 'bg-card text-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-2xl border border-primary/15 bg-primary/5 p-4">
                <div className="flex items-center gap-1.5">
                  <TrendingUp className="h-4 w-4 text-primary" />
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-primary">
                    {salesLabel}
                  </span>
                </div>
                <p className="mt-1 font-heading text-2xl font-extrabold tabular-nums whitespace-nowrap">
                  {mask(periodSales)}
                </p>
                <p className="text-[11px] font-medium text-muted-foreground">
                  {periodCount} vendas · {periodItems} peças
                </p>
              </div>

              <div className="rounded-2xl border border-emerald-500/15 bg-emerald-500/5 p-4">
                <div className="flex items-center gap-1.5">
                  <DollarSign className="h-4 w-4 text-emerald-500" />
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                    Lucro bruto
                  </span>
                </div>
                <p className="mt-1 font-heading text-2xl font-extrabold tabular-nums whitespace-nowrap text-emerald-600 dark:text-emerald-400">
                  {mask(periodGross)}
                </p>
                <p className="text-[11px] font-medium text-muted-foreground">Vendas − custo das peças vendidas</p>
              </div>

              <div className="rounded-2xl border border-brand-purple/15 bg-brand-purple/5 p-4">
                <div className="flex items-center gap-1.5">
                  <PiggyBank className="h-4 w-4 text-brand-purple" />
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-brand-purple">
                    Lucro líquido
                  </span>
                </div>
                <p
                  className={`mt-1 font-heading text-2xl font-extrabold tabular-nums whitespace-nowrap ${
                    periodNet < 0 ? 'text-destructive' : 'text-brand-purple'
                  }`}
                >
                  {mask(periodNet)}
                </p>
                <p className="text-[11px] font-medium text-muted-foreground">
                  Lucro bruto − reposição de estoque
                </p>
              </div>

              <div className="rounded-2xl border border-amber-500/20 bg-amber-500/10 p-4">
                <div className="flex items-center gap-1.5">
                  <Wallet className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                    A receber
                  </span>
                </div>
                <p className="mt-1 font-heading text-2xl font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                  {mask(pendingTotal)}
                </p>
                <p className="text-[11px] font-medium text-muted-foreground">
                  {pendingCount} {pendingCount === 1 ? 'fiado' : 'fiados'} em aberto (total)
                </p>
              </div>
            </div>
          </section>

          {/* PRECISA DE ATENÇÃO */}
          {(pendingCount > 0 || lowStock.length > 0) && (
            <section className="mt-5">
              <h2 className="mb-2 px-0.5 font-heading text-sm font-extrabold">Precisa de atenção</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {pendingCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSalesHistoryOpen(true)}
                    className="flex items-center gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-left transition-colors hover:bg-amber-500/15 cursor-pointer"
                  >
                    <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-amber-500" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-extrabold text-amber-700 dark:text-amber-400">
                        {pendingCount} {pendingCount === 1 ? 'fiado em aberto' : 'fiados em aberto'}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        Cobrar pelo WhatsApp
                      </span>
                    </span>
                    <span className="font-heading text-sm font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                      {mask(pendingTotal)}
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </button>
                )}

                {lowStock.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setProductsListOpen(true)}
                    className="flex items-center gap-3 rounded-2xl border border-destructive/25 bg-destructive/10 p-4 text-left transition-colors hover:bg-destructive/15 cursor-pointer"
                  >
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-destructive" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-extrabold text-destructive">
                        {lowStock.length} {lowStock.length === 1 ? 'produto na última peça' : 'produtos na última peça'}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        Repor estoque antes de esgotar
                      </span>
                    </span>
                    <Package className="h-4 w-4 shrink-0 text-destructive" />
                  </button>
                )}
              </div>
            </section>
          )}

          {/* AÇÕES SECUNDÁRIAS */}
          <section className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <QuickAction icon={<Receipt className="h-5 w-5" />} label="Caixa do dia" sub="Abrir, fechar e conferir" onClick={() => router.push('/caixa')} />
            <QuickAction icon={<Undo2 className="h-5 w-5" />} label="Retorno" sub="Voltou pra arara" onClick={() => setReturnOpen(true)} disabled={products.length === 0} />
            <QuickAction icon={<ShoppingBag className="h-5 w-5" />} label="Ver vendas" sub="Histórico e fiados" onClick={() => setSalesHistoryOpen(true)} />
            <QuickAction icon={<Package className="h-5 w-5" />} label="Ver produtos" sub="Tabela e estoque" onClick={() => setProductsListOpen(true)} />
          </section>

          {/* INSIGHTS (mais para cima, antes das listas operacionais) */}
          <ReportsAnalysis
            products={products}
            sales={allSales}
            returns={allReturns}
            onOpenFiados={() => setSalesHistoryOpen(true)}
            onOpenProducts={() => setProductsListOpen(true)}
          />

          {/* LISTAS */}
          <RecentHistory
            movements={movements}
            onUndoMovement={handleUndoMovement}
            onMarkSaleAsPaid={handleMarkSaleAsPaid}
            onReceive={(m) =>
              setReceiveTarget({
                id: m.id,
                name: m.customerName || m.productName,
                total: Number(m.total),
                amountPaid: Number(m.amountPaid || 0),
                defaultMethod: m.paymentMethod,
              })
            }
          />

          <StockList
            products={products}
            onAdjustStock={handleAdjustStock}
            onDeleteProduct={handleDeleteProduct}
            onAddProduct={handleAddProduct}
            onEditProduct={(p) => {
              setEditProduct(p)
              setEditOpen(true)
            }}
          />

          <RecentMovements movements={movements} />
        </main>
      </div>

      <HomeBottomNav h={navHandlers} />

      <SaleDialog open={saleOpen} onOpenChange={setSaleOpen} products={products} onRegisterSale={handleRegisterSale} />
      <ReturnDialog open={returnOpen} onOpenChange={setReturnOpen} products={products} onRegisterReturn={handleRegisterReturn} />
      <SalesHistoryDialog
        open={salesHistoryOpen}
        onOpenChange={setSalesHistoryOpen}
        movements={allSales}
        products={products}
        onMarkSaleAsPaid={handleMarkSaleAsPaid}
        onUndoMovement={handleUndoMovement}
        onEditSale={(sale) => {
          setEditSale(sale)
          setEditSaleOpen(true)
        }}
      />
      <ProductsListDialog
        open={productsListOpen}
        onOpenChange={setProductsListOpen}
        products={products}
        onAdjustStock={handleAdjustStock}
        onDeleteProduct={handleDeleteProduct}
        onEditProduct={(p) => {
          setEditProduct(p)
          setEditOpen(true)
        }}
      />
      <EditProductDialog open={editOpen} onOpenChange={setEditOpen} product={editProduct} onUpdateProduct={handleUpdateProduct} />
      <EditSaleDialog open={editSaleOpen} onOpenChange={setEditSaleOpen} sale={editSale} products={products} onUpdateSale={handleUpdateSale} />
      <PixConfigDialog open={pixConfigOpen} onOpenChange={setPixConfigOpen} />
      <ReceivePaymentDialog
        target={receiveTarget}
        onOpenChange={(o) => {
          if (!o) setReceiveTarget(null)
        }}
        onConfirm={handleMarkSaleAsPaid}
      />
    </div>
  )
}

function QuickAction({
  icon,
  label,
  sub,
  onClick,
  disabled,
}: {
  icon: React.ReactNode
  label: string
  sub: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3.5 text-left shadow-sm transition-all hover:border-primary/40 hover:bg-muted/40 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-brand-purple">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-extrabold text-brand-purple">{label}</span>
        <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>
      </span>
    </button>
  )
}
