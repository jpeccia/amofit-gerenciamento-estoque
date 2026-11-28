'use client'

import { useState, useMemo } from 'react'
import {
  Lightbulb,
  TrendingUp,
  DollarSign,
  Package2,
  Users,
  ArrowUpRight,
  Percent,
  ShoppingBag,
  AlertCircle,
  Sparkles,
  Ruler,
  RefreshCw,
  BarChart3,
  CreditCard,
  Layers,
  Share2,
  Coins,
  BadgePercent,
  FileText,
  Download,
} from 'lucide-react'
import { formatBRL, formatDateTime, type Movement, type Product } from '@/lib/constants'
import { formatWhatsAppDebtReminder } from '@/lib/pix-config'
import { Button } from '@/components/ui/button'
import { generateReportPDF, generateMonthlyReportPDF } from '@/components/report-generator'
import { toast } from 'sonner'

/**
 * Calculates and displays store insights strictly using real database metrics.
 *
 * @param props Contains the products and movements arrays.
 * @returns The rendered React element.
 */
export function Insights({
  products,
  movements,
  returns,
}: {
  products: Product[]
  movements: Movement[]
  /** Retornos (type='return'). `movements` só traz vendas, então eles vêm à parte. */
  returns?: Movement[]
}) {
  const [activeTab, setActiveTab] = useState<'executivo' | 'geral' | 'campeoes' | 'estoque' | 'fiados'>('executivo')

  const salesOnly = useMemo(() => {
    return movements.filter((m) => m.type === 'sale')
  }, [movements])

  const returnsOnly = useMemo(() => {
    return returns ?? movements.filter((m) => m.type === 'return')
  }, [returns, movements])

  // Uma venda pode ter vários itens (mesmo saleGroupId). Conta vendas, não linhas de item,
  // para bater com a home e o diálogo de caixa.
  const salesCount = useMemo(() => {
    const groups = new Set<string>()
    for (const s of salesOnly) groups.add(s.saleGroupId || `single-${s.id}`)
    return groups.size
  }, [salesOnly])

  // Quantidade vendida por produto (cada produto = modelo + tamanho)
  const soldQtyByProductId = useMemo(() => {
    const map = new Map<number, number>()
    for (const s of salesOnly) {
      if (s.productId) map.set(s.productId, (map.get(s.productId) || 0) + s.quantity)
    }
    return map
  }, [salesOnly])

  const bestSeller = useMemo(() => {
    if (salesOnly.length === 0) return null
    const counts: Record<string, number> = {}
    for (const s of salesOnly) {
      counts[s.productName] = (counts[s.productName] || 0) + s.quantity
    }
    let topProduct = ''
    let topQty = 0
    for (const name of Object.keys(counts)) {
      if (counts[name] > topQty) {
        topQty = counts[name]
        topProduct = name
      }
    }
    return { name: topProduct, quantity: topQty }
  }, [salesOnly])

  const topCategory = useMemo(() => {
    if (salesOnly.length === 0) return null
    const revenues: Record<string, number> = {}
    for (const s of salesOnly) {
      revenues[s.category] = (revenues[s.category] || 0) + Number(s.total)
    }
    let topCat = ''
    let topRev = 0
    for (const cat of Object.keys(revenues)) {
      if (revenues[cat] > topRev) {
        topRev = revenues[cat]
        topCat = cat
      }
    }
    return { category: topCat, revenue: topRev }
  }, [salesOnly])

  const averageTicket = useMemo(() => {
    if (salesCount === 0) return 0
    const totalRev = salesOnly.reduce((sum, s) => sum + Number(s.total), 0)
    return totalRev / salesCount
  }, [salesOnly, salesCount])

  const totalCapital = useMemo(() => {
    return products.reduce((sum, p) => sum + Number(p.price) * p.quantity, 0)
  }, [products])

  const totalStockCost = useMemo(() => {
    return products.reduce(
      (sum, p) => sum + (p.costPrice ? Number(p.costPrice) * p.quantity : 0),
      0
    )
  }, [products])

  const financialProfit = useMemo(() => {
    let evaluatedRevenue = 0
    let evaluatedCost = 0
    let countWithCost = 0

    const productCostMap = new Map<number, number>()
    for (const p of products) {
      if (p.costPrice) {
        productCostMap.set(p.id, Number(p.costPrice))
      }
    }

    for (const s of salesOnly) {
      const rev = Number(s.total)
      let unitC: number | null = null
      if (s.unitCost) {
        unitC = Number(s.unitCost)
      } else if (s.productId && productCostMap.has(s.productId)) {
        unitC = productCostMap.get(s.productId)!
      }

      if (unitC !== null && !Number.isNaN(unitC)) {
        evaluatedRevenue += rev
        evaluatedCost += unitC * s.quantity
        countWithCost++
      }
    }

    const estimatedProfit = evaluatedRevenue - evaluatedCost
    const marginPct = evaluatedRevenue > 0 ? (estimatedProfit / evaluatedRevenue) * 100 : 0

    return {
      evaluatedRevenue,
      evaluatedCost,
      estimatedProfit,
      marginPct,
      countWithCost,
      hasCostData: countWithCost > 0,
    }
  }, [salesOnly, products])

  const pendingDebts = useMemo(() => {
    const pendingSales = salesOnly.filter((s) => s.paymentStatus === 'pending')

    const groups: Record<string, (typeof pendingSales)[0] & { items?: typeof pendingSales }> = {}

    for (const s of pendingSales) {
      const key = s.saleGroupId || `single-${s.id}`
      if (!groups[key]) {
        groups[key] = {
          ...s,
          items: [],
        }
      }
      groups[key].items?.push(s)
    }

    const groupedPendingSales = Object.values(groups).map((group) => {
      const items = group.items || []
      if (items.length <= 1) {
        return group
      }
      const totalVal = items.reduce((sum, item) => sum + Number(item.total), 0)
      const paidVal = items.reduce((sum, item) => sum + Number(item.amountPaid || 0), 0)
      const qty = items.reduce((sum, item) => sum + item.quantity, 0)

      const productNames = items.map((item) => item.productName).join(', ')
      const sizes = Array.from(new Set(items.map((item) => item.size))).join(', ')

      return {
        ...group,
        total: totalVal.toFixed(2),
        amountPaid: paidVal.toFixed(2),
        quantity: qty,
        productName: productNames,
        size: sizes,
      }
    })

    const totalPending = pendingSales.reduce((sum, s) => sum + (Number(s.total) - Number(s.amountPaid || 0)), 0)
    const uniqueCustomers = new Set(pendingSales.map((s) => s.customerName).filter(Boolean))
    return { total: totalPending, customersCount: uniqueCustomers.size, sales: groupedPendingSales }
  }, [salesOnly])

  // Reposição recomendada: produtos esgotados que mais venderam (procura real)
  const lowStockAlerts = useMemo(() => {
    return products
      .filter((p) => p.quantity === 0 && (soldQtyByProductId.get(p.id) || 0) > 0)
      .map((p) => ({ ...p, soldQty: soldQtyByProductId.get(p.id) || 0 }))
      .sort((a, b) => b.soldQty - a.soldQty)
      .slice(0, 5)
  }, [products, soldQtyByProductId])

  const sellThroughRate = useMemo(() => {
    const totalSold = salesOnly.reduce((sum, s) => sum + s.quantity, 0)
    const currentStock = products.reduce((sum, p) => sum + p.quantity, 0)
    const universe = totalSold + currentStock
    if (universe === 0) return 0
    return (totalSold / universe) * 100
  }, [salesOnly, products])

  const returnRate = useMemo(() => {
    const totalSold = salesOnly.reduce((sum, s) => sum + s.quantity, 0)
    const totalReturned = returnsOnly.reduce((sum, r) => sum + r.quantity, 0)
    if (totalSold === 0) return 0
    return (totalReturned / totalSold) * 100
  }, [salesOnly, returnsOnly])

  const topSize = useMemo(() => {
    if (salesOnly.length === 0) return null
    const counts: Record<string, number> = {}
    for (const s of salesOnly) {
      counts[s.size] = (counts[s.size] || 0) + s.quantity
    }
    let topSz = ''
    let topQty = 0
    for (const sz of Object.keys(counts)) {
      if (counts[sz] > topQty) {
        topQty = counts[sz]
        topSz = sz
      }
    }
    return { size: topSz, quantity: topQty }
  }, [salesOnly])

  const paymentPreferences = useMemo(() => {
    if (salesOnly.length === 0) return []
    const counts: Record<string, number> = { Pix: 0, Cartão: 0, Dinheiro: 0 }
    let totalRev = 0
    for (const s of salesOnly) {
      const val = Number(s.total)
      const key = s.paymentMethod
      if (key in counts) {
        counts[key] += val
      } else {
        counts[key] = (counts[key] || 0) + val
      }
      totalRev += val
    }
    if (totalRev === 0) return []
    return Object.keys(counts).map(key => ({
      method: key,
      value: counts[key],
      percentage: (counts[key] / totalRev) * 100
    })).sort((a, b) => b.value - a.value)
  }, [salesOnly])

  // Sem giro: produto (modelo + tamanho) com estoque e nenhuma venda registrada.
  // Ordenado pelas peças paradas (o que mais prende capital primeiro).
  const deadStock = useMemo(() => {
    return products
      .filter((p) => p.quantity > 0 && !soldQtyByProductId.has(p.id))
      .sort((a, b) => b.quantity - a.quantity)
  }, [products, soldQtyByProductId])

  const recommendations = useMemo(() => {
    const list: string[] = []
    if (salesOnly.length === 0) {
      list.push("Sua loja está pronta! Registre a primeira venda para começar a gerar estatísticas e insights de crescimento.")
      return list
    }
    if (sellThroughRate < 25 && totalCapital > 1000) {
      list.push(`O giro de estoque está baixo (${sellThroughRate.toFixed(1)}%). Recomendamos criar um bazar de fim de semana ou ofertas casadas (ex: Compre Legging + Top com desconto) para movimentar peças paradas.`)
    } else if (sellThroughRate >= 40) {
      list.push(`Excelente ritmo de vendas! Seu giro de estoque está em ${sellThroughRate.toFixed(1)}%. Mantenha o fluxo de caixa ativo para financiar a próxima grade de produtos.`)
    }
    if (topSize) {
      list.push(`Demanda por Grade: O tamanho "${topSize.size}" é o mais procurado pela sua clientela. Priorize a compra deste tamanho no próximo ciclo de produção.`)
    }
    if (returnRate > 8) {
      list.push(`Atenção: A taxa de retorno/devolução está em ${returnRate.toFixed(1)}%. Investigue se há algum tamanho específico ou tecido apresentando problemas de caimento.`)
    }
    if (deadStock.length > 0) {
      list.push(`Itens Sem Giro: ${deadStock.length} ${deadStock.length === 1 ? 'produto tem' : 'produtos têm'} estoque e nenhuma venda, como "${deadStock[0].name}" (${deadStock[0].size}). Ofereça um cupom especial ou coloque na arara de destaque da loja.`)
    }
    if (pendingDebts.total > 150) {
      list.push(`Você tem ${formatBRL(pendingDebts.total)} travados em contas a receber. Uma ação de renegociação ou parcelamento no PIX/Cartão traria dinheiro imediato para a marca crescer.`)
    }
    return list
  }, [salesOnly, sellThroughRate, totalCapital, topSize, returnRate, deadStock, pendingDebts])

  const executiveMetrics = useMemo(() => {
    const totalRev = salesOnly.reduce((s, m) => s + Number(m.total), 0)
    const totalRec = salesOnly.reduce((s, m) => s + Number(m.amountPaid || 0), 0)
    const totalPend = totalRev - totalRec
    const totalStockVal = products.reduce((s, p) => s + Number(p.price) * p.quantity, 0)
    const totalStockCostVal = products.reduce(
      (s, p) => s + (p.costPrice ? Number(p.costPrice) * p.quantity : 0),
      0
    )
    const totalStockQty = products.reduce((s, p) => s + p.quantity, 0)
    const avgTicket = salesCount > 0 ? totalRev / salesCount : 0
    const totalPiecesSold = salesOnly.reduce((s, m) => s + m.quantity, 0)

    const pendingSales = salesOnly.filter((s) => s.paymentStatus === 'pending')
    const uniquePendingCount = new Set(pendingSales.map((s) => s.customerName).filter(Boolean)).size

    const deadStockItems = deadStock

    const topMethod = paymentPreferences[0] || null

    return {
      totalRev,
      totalRec,
      totalPend,
      totalStockVal,
      totalStockCostVal,
      totalStockQty,
      avgTicket,
      totalPiecesSold,
      uniquePendingCount,
      deadStockCount: deadStockItems.length,
      topMethod,
      deadStockItems,
    }
  }, [salesOnly, salesCount, products, paymentPreferences, deadStock])

  return (
    <section className="mt-10 border-t border-border/85 pt-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-purple/10 text-brand-purple dark:bg-brand-purple/20">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-heading text-xl font-extrabold text-brand-purple dark:text-purple-400 tracking-tight">
              Insights de Venda & Estoque Real
            </h2>
            <p className="text-xs text-muted-foreground font-medium">Análise de desempenho e sugestões baseadas no banco de dados real</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 self-start sm:self-auto shrink-0">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              generateMonthlyReportPDF(movements)
              toast.success('Relatório do mês gerado!')
            }}
            className="border-brand-purple/30 text-brand-purple hover:bg-brand-purple/10 gap-1.5 h-9 rounded-xl font-bold cursor-pointer"
          >
            <FileText className="h-4 w-4" />
            <span>Relatório do Mês (PDF)</span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              generateReportPDF(movements, products, returnsOnly)
              toast.success('Relatório executivo PDF gerado!')
            }}
            className="border-primary/30 text-primary hover:bg-primary/10 gap-1.5 h-9 rounded-xl font-bold cursor-pointer"
          >
            <FileText className="h-4 w-4" />
            <span>Relatório Geral (PDF)</span>
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1.5 border-b border-border/60 pb-3 mb-6 overflow-x-auto scrollbar-none">
        <button
          onClick={() => setActiveTab('executivo')}
          className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
            activeTab === 'executivo'
              ? 'bg-brand-purple/10 text-brand-purple dark:bg-brand-purple/20 shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <FileText className="h-3.5 w-3.5" />
          <span>📊 Resumo Executivo (PDF)</span>
        </button>
        <button
          onClick={() => setActiveTab('geral')}
          className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'geral'
              ? 'bg-brand-purple/10 text-brand-purple dark:bg-brand-purple/20'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          Geral do Caixa
        </button>
        <button
          onClick={() => setActiveTab('campeoes')}
          className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'campeoes'
              ? 'bg-brand-purple/10 text-brand-purple dark:bg-brand-purple/20'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          🏆 Mais Vendidos
        </button>
        <button
          onClick={() => setActiveTab('estoque')}
          className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'estoque'
              ? 'bg-brand-purple/10 text-brand-purple dark:bg-brand-purple/20'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          📦 Saúde de Estoque
        </button>
        <button
          onClick={() => setActiveTab('fiados')}
          className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'fiados'
              ? 'bg-brand-purple/10 text-brand-purple dark:bg-brand-purple/20'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          💰 Fiados & Caixa
        </button>
      </div>

      {/* Tab Panel: Executivo (Espelhando o Relatório PDF) */}
      {activeTab === 'executivo' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-border bg-card p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-border">
              <div>
                <h3 className="font-heading font-extrabold text-base text-foreground flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-primary/10 text-primary text-xs font-bold">1</span>
                  <span>Visão Geral Executiva (Resumo de Indicadores)</span>
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">Métricas consolidadas de desempenho comercial e estoque (idêntico à Seção 1 do PDF).</p>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  generateReportPDF(movements, products, returnsOnly)
                  toast.success('Relatório executivo PDF gerado!')
                }}
                className="h-8 gap-1.5 rounded-xl border-primary/30 text-xs font-bold text-primary hover:bg-primary/10 shrink-0 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Exportar PDF Completo</span>
              </Button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Total Faturado</span>
                <span className="font-heading text-base font-extrabold text-foreground tabular-nums leading-tight whitespace-nowrap">{formatBRL(executiveMetrics.totalRev)}</span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Recebido no Caixa</span>
                <span className="font-heading text-base font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums leading-tight whitespace-nowrap">{formatBRL(executiveMetrics.totalRec)}</span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Pendente (Fiados)</span>
                <span className="font-heading text-base font-extrabold text-amber-600 dark:text-amber-400 tabular-nums leading-tight whitespace-nowrap">{formatBRL(executiveMetrics.totalPend)}</span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Qtd. de Vendas</span>
                <span className="font-heading text-base font-extrabold text-foreground tabular-nums leading-tight">{salesCount} <span className="text-xs font-semibold text-muted-foreground">vendas</span></span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Peças Vendidas</span>
                <span className="font-heading text-base font-extrabold text-foreground tabular-nums leading-tight">{executiveMetrics.totalPiecesSold} <span className="text-xs font-semibold text-muted-foreground">un.</span></span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Ticket Médio</span>
                <span className="font-heading text-base font-extrabold text-foreground tabular-nums leading-tight whitespace-nowrap">{formatBRL(executiveMetrics.avgTicket)}</span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Estoque (Venda)</span>
                <span className="font-heading text-base font-extrabold text-foreground tabular-nums leading-tight whitespace-nowrap">{formatBRL(executiveMetrics.totalStockVal)}</span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Estoque (Custo)</span>
                <span className="font-heading text-base font-extrabold text-foreground tabular-nums leading-tight whitespace-nowrap">{formatBRL(executiveMetrics.totalStockCostVal)}</span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Peças no Estoque</span>
                <span className="font-heading text-base font-extrabold text-foreground tabular-nums leading-tight">{executiveMetrics.totalStockQty} <span className="text-xs font-semibold text-muted-foreground">peças</span></span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Giro de Estoque</span>
                <span className="font-heading text-base font-extrabold text-primary tabular-nums leading-tight">{sellThroughRate.toFixed(1)}%</span>
              </div>
              <div className="flex flex-col gap-1 p-3 rounded-xl bg-muted/40 border border-border/50 col-span-2">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground leading-tight">Clientes com Fiado Pendente</span>
                <span className="font-heading text-base font-extrabold text-amber-700 dark:text-amber-400 leading-tight">{executiveMetrics.uniquePendingCount} <span className="text-xs font-semibold text-muted-foreground">clientes com saldo aberto</span></span>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-border bg-card p-5 shadow-xs space-y-4">
            <div className="pb-3 border-b border-border">
              <h3 className="font-heading font-extrabold text-base text-foreground flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-primary/10 text-primary text-xs font-bold">2</span>
                <span>Insights Estratégicos & Desempenho de Produtos</span>
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">Destaques analíticos de vendas por produto, categoria, grade e canais (idêntico à Seção 2 do PDF).</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="flex flex-col gap-0.5 p-3 rounded-xl bg-muted/30 border border-border/50">
                <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Produto Campeão de Vendas</span>
                <span className="font-heading text-sm font-extrabold text-primary break-words leading-snug">
                  {bestSeller ? `${bestSeller.name} (${bestSeller.quantity} un. vendidas)` : 'Sem vendas registradas'}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 p-3 rounded-xl bg-muted/30 border border-border/50">
                <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Categoria Líder em Receita</span>
                <span className="font-heading text-sm font-extrabold text-emerald-600 dark:text-emerald-400 break-words leading-snug">
                  {topCategory ? `${topCategory.category} (${formatBRL(topCategory.revenue)} faturados)` : 'Sem vendas registradas'}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 p-3 rounded-xl bg-muted/30 border border-border/50">
                <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Tamanho Mais Procurado</span>
                <span className="font-heading text-sm font-extrabold text-indigo-600 dark:text-indigo-400 break-words leading-snug">
                  {topSize ? `Grade ${topSize.size} (${topSize.quantity} un. vendidas)` : 'Sem vendas registradas'}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 p-3 rounded-xl bg-muted/30 border border-border/50">
                <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Forma de Pagamento Preferida</span>
                <span className="font-heading text-sm font-extrabold text-foreground break-words leading-snug">
                  {executiveMetrics.topMethod
                    ? `${executiveMetrics.topMethod.method} (${formatBRL(executiveMetrics.topMethod.value)} - ${executiveMetrics.topMethod.percentage.toFixed(0)}%)`
                    : 'Sem pagamentos registrados'}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 p-3 rounded-xl bg-muted/30 border border-border/50">
                <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Giro de Estoque (Sell-Through)</span>
                <span className="font-heading text-sm font-extrabold text-primary break-words leading-snug">
                  {sellThroughRate.toFixed(1)}% do estoque comercializado
                </span>
              </div>
              <div className="flex flex-col gap-0.5 p-3 rounded-xl bg-muted/30 border border-border/50">
                <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Taxa de Devolução / Retornos</span>
                <span className="font-heading text-sm font-extrabold text-foreground break-words leading-snug">
                  {returnRate.toFixed(1)}% ({returnsOnly.reduce((s, r) => s + r.quantity, 0)} devoluções)
                </span>
              </div>
              <div className="flex flex-col gap-0.5 p-3 rounded-xl bg-muted/30 border border-border/50 sm:col-span-2">
                <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Itens Sem Giro (Estoque Parado)</span>
                <span className="font-heading text-sm font-extrabold text-amber-600 dark:text-amber-400 break-words leading-snug">
                  {executiveMetrics.deadStockCount > 0
                    ? `${executiveMetrics.deadStockCount} produtos parados sem nenhuma venda`
                    : 'Nenhum item parado'}
                </span>
              </div>
            </div>
          </div>

        </div>
      )}

      {/* Tab Panel: Geral */}
      {activeTab === 'geral' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative overflow-hidden rounded-2xl border border-border/70 bg-card p-5 shadow-sm transition-all duration-300 hover:shadow-md hover:-translate-y-0.5 group">
              <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition-opacity">
                <BarChart3 className="h-16 w-16 text-primary" />
              </div>
              <div className="flex items-center gap-2 text-muted-foreground text-xs font-bold uppercase tracking-wider mb-3">
                <div className="p-1.5 rounded-lg bg-primary/10 text-primary">
                  <RefreshCw className="h-3.5 w-3.5" />
                </div>
                <span>Giro de Estoque</span>
              </div>
              <div>
                <p className="text-lg font-extrabold text-foreground">{sellThroughRate.toFixed(1)}%</p>
                <p className="text-xs text-muted-foreground font-semibold mt-1">
                  Do inventário total vendido
                </p>
              </div>
            </div>

            <div className="relative overflow-hidden rounded-2xl border border-border/70 bg-card p-5 shadow-sm transition-all duration-300 hover:shadow-md hover:-translate-y-0.5 group">
              <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition-opacity">
                <Percent className="h-16 w-16 text-emerald-500" />
              </div>
              <div className="flex items-center gap-2 text-muted-foreground text-xs font-bold uppercase tracking-wider mb-3">
                <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </div>
                <span>Ticket Médio</span>
              </div>
              <div>
                <p className="text-lg font-extrabold text-foreground">{formatBRL(averageTicket)}</p>
                <p className="text-xs text-muted-foreground font-semibold mt-1">
                  Valor médio por venda
                </p>
              </div>
            </div>

            <div className="relative overflow-hidden rounded-2xl border border-border/70 bg-card p-5 shadow-sm transition-all duration-300 hover:shadow-md hover:-translate-y-0.5 group">
              <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition-opacity">
                <Package2 className="h-16 w-16 text-brand-purple" />
              </div>
              <div className="flex items-center gap-2 text-muted-foreground text-xs font-bold uppercase tracking-wider mb-3">
                <div className="p-1.5 rounded-lg bg-brand-purple/10 text-brand-purple">
                  <Package2 className="h-3.5 w-3.5" />
                </div>
                <span>Capital Ativo</span>
              </div>
              <div>
                <p className="text-lg font-extrabold text-foreground">{formatBRL(totalCapital)}</p>
                <p className="text-xs text-muted-foreground font-semibold mt-1">
                  Investimento em estoque
                </p>
              </div>
            </div>

            <div className="relative overflow-hidden rounded-2xl border border-border/70 bg-card p-5 shadow-sm transition-all duration-300 hover:shadow-md hover:-translate-y-0.5 group">
              <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition-opacity">
                <Users className="h-16 w-16 text-amber-500" />
              </div>
              <div className="flex items-center gap-2 text-muted-foreground text-xs font-bold uppercase tracking-wider mb-3">
                <div className="p-1.5 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
                  <Users className="h-3.5 w-3.5" />
                </div>
                <span>Fiados Pendentes</span>
              </div>
              <div>
                <p className="text-lg font-extrabold text-foreground">{formatBRL(pendingDebts.total)}</p>
                <p className="text-xs text-muted-foreground font-semibold mt-1">
                  A receber de {pendingDebts.customersCount} clientes
                </p>
              </div>
            </div>
          </div>

          {/* Financial Profit & Margins Card */}
          <div className="rounded-2xl border border-border/80 bg-card p-5 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4 border-b border-border/60 pb-3">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  <Coins className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-heading text-sm font-bold text-foreground">
                    Desempenho Financeiro & Margem Real
                  </h3>
                  <p className="text-xs text-muted-foreground font-medium">
                    Calculado a partir do Preço de Custo cadastrado nas peças
                  </p>
                </div>
              </div>
              {financialProfit.hasCostData ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-emerald-700 bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 px-2.5 py-1 rounded-full">
                    Margem Média: {financialProfit.marginPct.toFixed(0)}%
                  </span>
                </div>
              ) : null}
            </div>

            {financialProfit.hasCostData ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
                <div className="p-3.5 rounded-xl bg-muted/40 border border-border/50">
                  <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider block mb-1">
                    Faturamento Avaliado
                  </span>
                  <p className="text-base font-extrabold text-foreground">
                    {formatBRL(financialProfit.evaluatedRevenue)}
                  </p>
                  <span className="text-[11px] text-muted-foreground">
                    {financialProfit.countWithCost} itens vendidos com custo
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-muted/40 border border-border/50">
                  <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider block mb-1">
                    Custo das Peças (CMV)
                  </span>
                  <p className="text-base font-extrabold text-muted-foreground">
                    {formatBRL(financialProfit.evaluatedCost)}
                  </p>
                  <span className="text-[11px] text-muted-foreground">
                    Custo de reposição física
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                  <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 uppercase tracking-wider block mb-1">
                    Lucro Bruto Estimado
                  </span>
                  <p className="text-lg font-black text-emerald-600 dark:text-emerald-400">
                    +{formatBRL(financialProfit.estimatedProfit)}
                  </p>
                  <span className="text-[11px] font-medium text-emerald-700/80 dark:text-emerald-300/80">
                    Retorno líquido sobre vendas
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 p-4 rounded-xl bg-muted/30 border border-dashed border-border text-center sm:text-left">
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-foreground">
                    Preços de custo ainda não configurados
                  </p>
                  <p className="text-xs text-muted-foreground max-w-lg">
                    Adicione o <strong>Preço de Custo (R$)</strong> ao editar ou cadastrar produtos no estoque para ver seu lucro bruto e margem real calculados automaticamente aqui.
                  </p>
                </div>
              </div>
            )}

            {totalStockCost > 0 && (
              <div className="mt-4 pt-3 border-t border-border/50 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  Investimento total em custo no estoque físico atual: <strong className="text-foreground">{formatBRL(totalStockCost)}</strong>
                </span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  Potencial de lucro no estoque: +{formatBRL(Math.max(0, totalCapital - totalStockCost))}
                </span>
              </div>
            )}
          </div>

          {/* Payment Preferences */}
          {paymentPreferences.length > 0 ? (
            <div className="rounded-2xl border border-border bg-card p-5">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground mb-4 flex items-center gap-1.5">
                <CreditCard className="h-4 w-4 text-brand-purple" />
                Preferência de Meio de Pagamento (Faturamento)
              </h3>
              <div className="space-y-3.5">
                {paymentPreferences.map((pref) => (
                  <div key={pref.method} className="space-y-1.5">
                    <div className="flex justify-between items-center text-sm font-semibold text-foreground">
                      <span>{pref.method}</span>
                      <span className="text-xs text-muted-foreground">
                        {formatBRL(pref.value)} ({pref.percentage.toFixed(0)}%)
                      </span>
                    </div>
                    <div className="h-2 w-full bg-accent rounded-full overflow-hidden">
                      <div
                        className="h-full bg-brand-purple transition-all duration-500"
                        style={{ width: `${pref.percentage}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-border bg-card p-5 text-center text-sm text-muted-foreground">
              Nenhuma venda registrada para traçar preferências de pagamento.
            </div>
          )}
        </div>
      )}

      {/* Tab Panel: Campeões */}
      {activeTab === 'campeoes' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-border bg-card p-5 relative overflow-hidden group">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground mb-4 flex items-center gap-1.5">
              <ShoppingBag className="h-4 w-4 text-primary" />
              Produto Campeão
            </h3>
            {bestSeller ? (
              <div>
                <p className="text-xl font-black text-foreground">{bestSeller.name}</p>
                <p className="text-sm text-muted-foreground font-semibold mt-2">
                  Volume de vendas: <span className="text-primary font-bold">{bestSeller.quantity} unidades</span>
                </p>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground font-medium py-4">Nenhuma venda registrada ainda.</p>
            )}
          </div>

          <div className="rounded-2xl border border-border bg-card p-5 relative overflow-hidden group">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground mb-4 flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-emerald-500" />
              Categoria Líder em Receita
            </h3>
            {topCategory ? (
              <div>
                <p className="text-xl font-black text-foreground">{topCategory.category}</p>
                <p className="text-sm text-muted-foreground font-semibold mt-2">
                  Faturamento gerado: <span className="text-emerald-500 font-bold">{formatBRL(topCategory.revenue)}</span>
                </p>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground font-medium py-4">Nenhuma venda registrada ainda.</p>
            )}
          </div>
        </div>
      )}

      {/* Tab Panel: Estoque */}
      {activeTab === 'estoque' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-border bg-card p-5">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground mb-3.5 flex items-center gap-1.5">
                <Ruler className="h-4 w-4 text-brand-purple" />
                Tamanho com Maior Saída
              </h3>
              {topSize ? (
                <div>
                  <p className="text-3xl font-black text-brand-purple">{topSize.size}</p>
                  <p className="text-xs text-muted-foreground font-semibold mt-1">
                    Representa {topSize.quantity} vendas individuais.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground font-medium py-3">Sem registros de grade comercializada.</p>
              )}
            </div>

            <div className="rounded-2xl border border-border bg-card p-5">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground mb-3.5 flex items-center gap-1.5">
                <RefreshCw className="h-4 w-4 text-amber-500" />
                Taxa de Retorno (Devoluções)
              </h3>
              <div>
                <p className="text-3xl font-black text-amber-500">{returnRate.toFixed(1)}%</p>
                <p className="text-xs text-muted-foreground font-semibold mt-1">
                  Ideal manter abaixo de 5%.
                </p>
              </div>
            </div>
          </div>

          {deadStock.length > 0 && (
            <div className="rounded-2xl border border-border bg-card p-5">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground mb-3 flex items-center gap-1.5">
                <AlertCircle className="h-4 w-4 text-rose-500" />
                Alerta de Itens Sem Giro (Estoque Parado)
              </h3>
              <p className="text-xs text-muted-foreground font-semibold mb-4">
                {deadStock.length} {deadStock.length === 1 ? 'produto tem' : 'produtos têm'} estoque e nenhuma venda registrada naquele tamanho. Os que mais prendem peças aparecem primeiro.
              </p>
              <div className="divide-y divide-border/60">
                {deadStock.slice(0, 5).map(p => (
                  <div key={p.id} className="py-2.5 flex justify-between items-center gap-3 text-sm font-semibold">
                    <span className="text-foreground truncate min-w-0">
                      {p.name} <span className="text-muted-foreground font-medium">· {p.size}</span>
                    </span>
                    <span className="shrink-0 text-xs text-rose-500 font-bold bg-rose-500/10 px-2 py-0.5 rounded-full">
                      {p.quantity} {p.quantity === 1 ? 'peça parada' : 'peças paradas'}
                    </span>
                  </div>
                ))}
              </div>
              {deadStock.length > 5 && (
                <p className="mt-2 text-xs font-semibold text-muted-foreground">
                  e mais {deadStock.length - 5} {deadStock.length - 5 === 1 ? 'produto' : 'produtos'}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab Panel: Fiados */}
      {activeTab === 'fiados' && (
        <div className="rounded-2xl border border-border bg-card p-5">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground mb-3 flex items-center gap-1.5">
            <Users className="h-4 w-4 text-amber-500" />
            Controle de Fiados & Clientes Pendentes
          </h3>
          <p className="text-xs text-muted-foreground font-semibold mb-4">
            Total acumulado a receber: <span className="text-amber-500 font-bold">{formatBRL(pendingDebts.total)}</span>
          </p>

          {pendingDebts.sales.length > 0 ? (
            <div className="space-y-3">
              {pendingDebts.sales.map((sale) => {
                const due = Number(sale.total) - Number(sale.amountPaid || '0')
                return (
                  <div key={sale.id} className="p-3.5 rounded-xl border border-border/80 bg-accent/30 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 text-sm">
                    <div>
                      <p className="font-extrabold text-foreground">{sale.customerName || 'Cliente sem nome'}</p>
                      <p className="text-xs text-muted-foreground font-semibold mt-0.5">
                        {sale.productName} ({sale.size}) • {sale.quantity} unid.
                      </p>
                      <div className="flex flex-col text-[10px] text-muted-foreground mt-1 gap-0.5">
                        <span>Vendido em: <strong className="text-foreground">{formatDateTime(sale.createdAt)}</strong></span>
                        {sale.paidAt && (
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                            Última amortização: <strong>{formatDateTime(sale.paidAt)}</strong> ({formatBRL(Number(sale.amountPaid || 0))} p/ agora)
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-center gap-2 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-border/50">
                      <div className="text-left sm:text-right">
                        <p className="font-bold text-amber-600 dark:text-amber-400">{formatBRL(due)}</p>
                        <p className="text-[10px] text-muted-foreground font-semibold">restantes</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const itemsDesc = `${sale.quantity}x ${sale.productName} (${sale.size})`
                          const text = formatWhatsAppDebtReminder({
                            customerName: sale.customerName,
                            itemsDescription: itemsDesc,
                            totalAmount: Number(sale.total),
                            amountPaid: Number(sale.amountPaid || '0'),
                            remainingAmount: due,
                          })
                          window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank')
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 py-1 text-xs font-bold text-emerald-600 transition-colors cursor-pointer dark:text-emerald-400 shrink-0"
                        title="Cobrar via WhatsApp"
                      >
                        <Share2 className="h-3.5 w-3.5" />
                        <span>WhatsApp</span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground font-medium py-4">Nenhum fiado pendente no momento.</p>
          )}
        </div>
      )}

      {/* Suggestions */}
      <div className="mt-6 rounded-2xl border border-primary/10 bg-gradient-to-r from-brand-purple/5 to-primary/5 p-5">
        <h3 className="text-xs font-extrabold uppercase tracking-wider text-brand-purple dark:text-purple-300 mb-3 flex items-center gap-1.5">
          <Lightbulb className="h-4 w-4" />
          Recomendações para a loja
        </h3>
        <ul className="space-y-3">
          {recommendations.map((rec, i) => (
            <li key={i} className="text-sm font-semibold text-foreground/80 flex items-start gap-2.5 leading-relaxed">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-purple/10 text-brand-purple text-xs font-bold mt-0.5">
                {i + 1}
              </span>
              <span>{rec}</span>
            </li>
          ))}
        </ul>
      </div>

      {lowStockAlerts.length > 0 && (
        <div className="mt-4 p-4 rounded-2xl bg-destructive/5 border border-destructive/15 flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-destructive">Reposição Recomendada</p>
            <p className="text-xs text-muted-foreground font-medium mt-0.5">
              Esgotados que mais venderam:{' '}
              {lowStockAlerts.map((p) => `${p.name} (${p.size}, ${p.soldQty} vendidas)`).join(', ')}.
            </p>
          </div>
        </div>
      )}
    </section>
  )
}
