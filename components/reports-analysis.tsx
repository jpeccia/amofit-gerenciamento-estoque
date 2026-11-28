'use client'

import { useMemo, useState } from 'react'
import {
  FileText,
  FileSpreadsheet,
  BarChart3,
  Trophy,
  CreditCard,
  Wallet,
  Package,
  Lightbulb,
  AlertCircle,
  ChevronRight,
  Receipt,
} from 'lucide-react'
import { toast } from 'sonner'
import { formatBRL, type Movement, type Product } from '@/lib/constants'
import {
  PERIOD_OPTIONS,
  resolvePeriod,
  filterByRange,
  computeKpis,
  percentChange,
  buildBuckets,
  topProducts,
  paymentBreakdown,
  type SplitParts,
  openFiados,
  toInputDate,
  type PeriodKey,
  type AnalysisReport,
} from '@/lib/analytics'
import {
  generateAnalysisPDF,
  generateAnalysisCSV,
  generateReportPDF,
  generateProductsInventoryPDF,
  generateFullCSV,
  generateFiadosPDF,
  generateTopProductsPDF,
} from '@/components/report-generator'
import { useRouter } from 'next/navigation'

function fmtPct(p: number): string {
  return `${Math.abs(p).toFixed(1).replace('.', ',')}%`
}

function compactBRL(v: number): string {
  if (v >= 1000) return `${(v / 1000).toFixed(1).replace('.', ',')}k`
  return String(Math.round(v))
}

function shortDate(d: Date): string {
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(d)
}

/**
 * "Relatórios e análise": sales analysis for a chosen period, compared with the previous
 * period, plus a download button that exports exactly what is on screen (PDF or spreadsheet).
 * Below it, the stock health (position of today) and recommendations.
 */
export function ReportsAnalysis({
  products,
  sales,
  returns = [],
  splits = {},
  onOpenFiados,
  onOpenProducts,
}: {
  products: Product[]
  /** All sales (type 'sale'), all time. */
  sales: Movement[]
  /** All returns (type 'return'), all time. */
  returns?: Movement[]
  /** Parts of split payments ("Pix + Dinheiro"), by sale group. */
  splits?: SplitParts
  onOpenFiados?: () => void
  onOpenProducts?: () => void
}) {
  const router = useRouter()
  const now = useMemo(() => new Date(), [])
  const [period, setPeriod] = useState<PeriodKey>('mes')
  const [compare, setCompare] = useState(true)
  const [customFrom, setCustomFrom] = useState(() => toInputDate(new Date(now.getFullYear(), now.getMonth(), 1)))
  const [customTo, setCustomTo] = useState(() => toInputDate(now))

  const costByProduct = useMemo(() => {
    const map = new Map<number, number>()
    for (const p of products) if (p.costPrice) map.set(p.id, Number(p.costPrice))
    return map
  }, [products])

  const spec = useMemo(
    () => resolvePeriod(period, now, { from: customFrom, to: customTo }),
    [period, now, customFrom, customTo]
  )
  const canCompare = spec.prev !== null
  const comparing = compare && canCompare

  const curSales = useMemo(() => filterByRange(sales, spec.range), [sales, spec])
  const prevSales = useMemo(() => (spec.prev ? filterByRange(sales, spec.prev) : []), [sales, spec])
  const kpis = useMemo(() => computeKpis(curSales, costByProduct), [curSales, costByProduct])
  const prevKpis = useMemo(() => computeKpis(prevSales, costByProduct), [prevSales, costByProduct])
  const buckets = useMemo(() => buildBuckets(spec, curSales, prevSales, now), [spec, curSales, prevSales, now])
  const top = useMemo(() => topProducts(curSales, 5), [curSales])
  const payments = useMemo(() => paymentBreakdown(curSales, splits), [curSales, splits])
  const fiados = useMemo(() => openFiados(sales), [sales])

  function delta(cur: number, prev: number): number | null {
    return comparing ? percentChange(cur, prev) : null
  }

  const kpiCards = [
    { label: 'Vendas', value: formatBRL(kpis.valor), d: delta(kpis.valor, prevKpis.valor) },
    { label: 'Nº de vendas', value: String(kpis.vendas), d: delta(kpis.vendas, prevKpis.vendas) },
    { label: 'Ticket médio', value: formatBRL(kpis.ticket), d: delta(kpis.ticket, prevKpis.ticket) },
    { label: 'Lucro bruto', value: formatBRL(kpis.bruto), d: delta(kpis.bruto, prevKpis.bruto) },
  ]

  function buildReport(): AnalysisReport {
    // Hífen comum: o sinal "−" não existe na fonte do PDF
    const deltaText = (d: number | null) => (d === null ? null : `${d >= 0 ? '+' : '-'}${fmtPct(d)}`)
    return {
      periodTitle: spec.title,
      compareLabel: comparing && spec.prev ? spec.prev.label : null,
      kpis: [
        ...kpiCards.map((k) => ({ label: k.label, value: k.value, delta: deltaText(k.d) })),
        { label: 'Peças vendidas', value: `${kpis.pecas} un.`, delta: deltaText(delta(kpis.pecas, prevKpis.pecas)) },
        { label: 'Margem bruta', value: `${kpis.margem.toFixed(1).replace('.', ',')}%`, delta: null },
      ],
      buckets: buckets.map((b) => ({ label: b.label, cur: b.cur, prev: comparing ? b.prev : null })),
      top,
      payments,
      fiados,
      sales: curSales,
    }
  }

  function downloadPDF() {
    generateAnalysisPDF(buildReport())
    toast.success('PDF do período gerado!')
  }

  function downloadCSV() {
    generateAnalysisCSV(buildReport())
    toast.success('Planilha do período gerada!')
  }

  const maxBucket = Math.max(1, ...buckets.map((b) => Math.max(b.cur, comparing ? b.prev : 0)))
  const maxTop = top[0]?.qty || 1

  // ---------- Saúde do estoque (posição de hoje, não depende do período) ----------
  const stock = useMemo(() => {
    const soldQty = new Map<number, number>()
    for (const s of sales) if (s.productId) soldQty.set(s.productId, (soldQty.get(s.productId) || 0) + s.quantity)
    const deadStock = products
      .filter((p) => p.quantity > 0 && !soldQty.has(p.id))
      .sort((a, b) => b.quantity - a.quantity)
    const restock = products
      .filter((p) => p.quantity === 0 && (soldQty.get(p.id) || 0) > 0)
      .map((p) => ({ ...p, soldQty: soldQty.get(p.id) || 0 }))
      .sort((a, b) => b.soldQty - a.soldQty)
    const pieces = products.reduce((s, p) => s + p.quantity, 0)
    const valueSale = products.reduce((s, p) => s + Number(p.price) * p.quantity, 0)
    const valueCost = products.reduce((s, p) => s + (p.costPrice ? Number(p.costPrice) * p.quantity : 0), 0)
    return { deadStock, restock, pieces, valueSale, valueCost }
  }, [products, sales])

  const recommendations = useMemo(() => {
    const list: string[] = []
    if (sales.length === 0) {
      list.push('Registre a primeira venda para começar a gerar análises e recomendações.')
      return list
    }
    const totalSold = sales.reduce((s, m) => s + m.quantity, 0)
    const sellThrough = totalSold + stock.pieces > 0 ? (totalSold / (totalSold + stock.pieces)) * 100 : 0
    if (sellThrough < 25 && stock.valueSale > 1000) {
      list.push(`O giro de estoque está baixo (${sellThrough.toFixed(1)}%). Um bazar de fim de semana ou combos (ex.: Legging + Top com desconto) ajudam a movimentar peças paradas.`)
    } else if (sellThrough >= 40) {
      list.push(`Bom ritmo de vendas: ${sellThrough.toFixed(1)}% do estoque já foi vendido. Mantenha o caixa girando para financiar a próxima grade.`)
    }
    const sizeCount: Record<string, number> = {}
    for (const s of sales) sizeCount[s.size] = (sizeCount[s.size] || 0) + s.quantity
    const topSize = Object.entries(sizeCount).sort((a, b) => b[1] - a[1])[0]
    if (topSize) list.push(`O tamanho ${topSize[0]} é o mais vendido (${topSize[1]} peças). Priorize essa grade na próxima compra.`)
    const returned = returns.reduce((s, r) => s + r.quantity, 0)
    const returnRate = totalSold > 0 ? (returned / totalSold) * 100 : 0
    if (returnRate > 8) list.push(`A taxa de devolução está em ${returnRate.toFixed(1)}%. Veja se algum tamanho ou tecido está com problema de caimento.`)
    if (stock.deadStock.length > 0) {
      const p = stock.deadStock[0]
      list.push(`${stock.deadStock.length} ${stock.deadStock.length === 1 ? 'produto está' : 'produtos estão'} sem nenhuma venda, como "${p.name}" (${p.size}). Vale um cupom ou a arara de destaque.`)
    }
    if (fiados.total > 150) list.push(`Há ${formatBRL(fiados.total)} em fiados com ${fiados.clients} clientes. Uma rodada de cobrança no WhatsApp traz dinheiro para o caixa.`)
    return list
  }, [sales, returns, stock, fiados])

  // Relatórios prontos: um card por tipo, com o que vem dentro e o alcance de cada um
  const reportCards: {
    key: string
    icon: typeof FileText
    tone: string
    title: string
    desc: string
    scope: string
    usesPeriod: boolean
    actions: { label: string; kind: 'pdf' | 'xls' | 'link'; run: () => void }[]
  }[] = [
    {
      key: 'vendas',
      icon: BarChart3,
      tone: 'bg-brand-purple/10 text-brand-purple',
      title: 'Vendas do período',
      desc: 'Números com comparação, vendas ao longo do período, mais vendidos, pagamentos e a lista de vendas.',
      scope: spec.title,
      usesPeriod: true,
      actions: [
        { label: 'PDF', kind: 'pdf', run: downloadPDF },
        { label: 'Planilha', kind: 'xls', run: downloadCSV },
      ],
    },
    {
      key: 'fiados',
      icon: Wallet,
      tone: 'bg-amber-500/10 text-amber-600',
      title: 'Fiados para cobrar',
      desc: 'Quem deve, quanto e desde quando, do maior para o menor valor.',
      scope: `todos em aberto · ${fiados.clients} ${fiados.clients === 1 ? 'cliente' : 'clientes'}`,
      usesPeriod: false,
      actions: [
        {
          label: 'PDF',
          kind: 'pdf',
          run: () => {
            generateFiadosPDF(fiados)
            toast.success('Lista de fiados gerada!')
          },
        },
      ],
    },
    {
      key: 'mais-vendidos',
      icon: Trophy,
      tone: 'bg-primary/10 text-primary',
      title: 'Mais vendidos',
      desc: 'Ranking de produtos por peças vendidas, com a participação e o faturamento de cada um.',
      scope: spec.title,
      usesPeriod: true,
      actions: [
        {
          label: 'PDF',
          kind: 'pdf',
          run: () => {
            generateTopProductsPDF(topProducts(curSales, 200), spec.title)
            toast.success('Ranking de mais vendidos gerado!')
          },
        },
      ],
    },
    {
      key: 'estoque',
      icon: Package,
      tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
      title: 'Estoque / inventário',
      desc: 'Peças por categoria e por tamanho, com valor de venda, custo e a lista para conferência.',
      scope: 'posição de hoje',
      usesPeriod: false,
      actions: [
        {
          label: 'PDF',
          kind: 'pdf',
          run: () => {
            generateProductsInventoryPDF(products)
            toast.success('Inventário gerado!')
          },
        },
      ],
    },
    {
      key: 'caixa',
      icon: Receipt,
      tone: 'bg-primary/10 text-primary',
      title: 'Fechamentos de caixa',
      desc: 'Comprovante de cada fechamento, com a conferência da gaveta e a contagem.',
      scope: 'na página do Caixa',
      usesPeriod: false,
      actions: [{ label: 'Abrir', kind: 'link', run: () => router.push('/caixa?aba=historico') }],
    },
    {
      key: 'geral',
      icon: FileText,
      tone: 'bg-muted text-foreground',
      title: 'Relatório geral completo',
      desc: 'Tudo desde o início: indicadores, fiados, todas as vendas e o estoque.',
      scope: 'todo o tempo',
      usesPeriod: false,
      actions: [
        {
          label: 'PDF',
          kind: 'pdf',
          run: () => {
            generateReportPDF(sales, products, returns)
            toast.success('Relatório geral gerado!')
          },
        },
        {
          label: 'Planilha',
          kind: 'xls',
          run: () => {
            generateFullCSV(sales, products)
            toast.success('Planilha completa gerada!')
          },
        },
      ],
    },
  ]

  const downloadButtons = (
    <div className="flex gap-2">
      <button
        type="button"
        onClick={downloadPDF}
        className="flex h-9 items-center gap-1.5 rounded-xl border border-brand-purple/30 bg-card px-3 text-xs font-bold text-brand-purple shadow-sm transition-colors hover:bg-brand-purple/10 cursor-pointer"
      >
        <FileText className="h-4 w-4" />
        PDF
      </button>
      <button
        type="button"
        onClick={downloadCSV}
        className="flex h-9 items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-card px-3 text-xs font-bold text-emerald-600 shadow-sm transition-colors hover:bg-emerald-500/10 dark:text-emerald-400 cursor-pointer"
      >
        <FileSpreadsheet className="h-4 w-4" />
        Planilha
      </button>
    </div>
  )

  return (
    <section id="relatorios" className="mt-8 scroll-mt-4 border-t border-border/80 pt-6">
      {/* Cabeçalho */}
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-heading text-xl font-extrabold text-brand-purple">Relatórios e análise</h2>
          <p className="text-xs font-medium text-muted-foreground">
            O que aparece aqui é o que vai no arquivo.
          </p>
        </div>
        <div className="hidden lg:block">{downloadButtons}</div>
      </div>

      <div className="flex flex-col gap-3">
        {/* Período */}
        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-sm">
          <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none sm:flex-wrap" role="group" aria-label="Período">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setPeriod(opt.key)}
                aria-pressed={period === opt.key}
                className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  period === opt.key
                    ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {period === 'personalizado' && (
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-muted-foreground">
              <label className="flex items-center gap-1.5">
                De
                <input
                  id="relatorio-de"
                  type="date"
                  value={customFrom}
                  max={customTo}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground"
                />
              </label>
              <label className="flex items-center gap-1.5">
                até
                <input
                  id="relatorio-ate"
                  type="date"
                  value={customTo}
                  min={customFrom}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground"
                />
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">{spec.title}</span>
            {canCompare ? (
              <button
                type="button"
                onClick={() => setCompare((v) => !v)}
                aria-pressed={compare}
                className="flex items-center gap-2 text-xs font-bold text-foreground cursor-pointer"
              >
                <span
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                    compare ? 'bg-emerald-500' : 'bg-border'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-card shadow transition-all ${
                      compare ? 'left-[18px]' : 'left-0.5'
                    }`}
                  />
                </span>
                Comparar com {spec.prev?.label}
              </button>
            ) : (
              <span className="text-xs font-medium text-muted-foreground">
                Todo o tempo não tem período anterior para comparar
              </span>
            )}
          </div>
        </div>

        {/* Relatórios prontos */}
        <div className="rounded-2xl border border-border bg-card p-3.5 shadow-sm">
          <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">Relatórios prontos</span>
            <span className="text-[11px] font-medium text-muted-foreground">
              Os marcados com o período usam o período escolhido acima.
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {reportCards.map((r) => {
              const Icon = r.icon
              return (
                <div key={r.key} className="flex flex-col gap-2 rounded-xl border border-border bg-background p-3">
                  <div className="flex items-start gap-2.5">
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${r.tone}`}>
                      <Icon className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-extrabold">{r.title}</span>
                      <span
                        className={`mt-0.5 inline-block max-w-full truncate rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          r.usesPeriod ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {r.scope}
                      </span>
                    </span>
                  </div>
                  <p className="text-[11.5px] leading-snug text-muted-foreground">{r.desc}</p>
                  <div className="mt-auto flex gap-2">
                    {r.actions.map((a) => (
                      <button
                        key={a.label}
                        type="button"
                        onClick={a.run}
                        className={`flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border text-xs font-bold transition-colors cursor-pointer ${
                          a.kind === 'pdf'
                            ? 'border-brand-purple/30 text-brand-purple hover:bg-brand-purple/10'
                            : a.kind === 'xls'
                              ? 'border-emerald-500/30 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400'
                              : 'border-border text-foreground hover:bg-muted/60'
                        }`}
                      >
                        {a.kind === 'pdf' ? (
                          <FileText className="h-3.5 w-3.5" />
                        ) : a.kind === 'xls' ? (
                          <FileSpreadsheet className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        {a.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Números */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {kpiCards.map((k) => (
            <div key={k.label} className="flex min-w-0 flex-col gap-1 rounded-2xl border border-border bg-card p-3.5 shadow-sm">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">{k.label}</span>
              <span
                className={`whitespace-nowrap font-heading text-lg font-extrabold tabular-nums sm:text-xl ${
                  k.label === 'Lucro bruto' ? 'text-emerald-600 dark:text-emerald-400' : 'text-foreground'
                }`}
              >
                {k.value}
              </span>
              {k.d !== null ? (
                <span className={`text-[11px] font-bold ${k.d >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
                  {k.d >= 0 ? '▲' : '▼'} {fmtPct(k.d)} <span className="font-medium text-muted-foreground">vs {spec.prev?.label}</span>
                </span>
              ) : k.label === 'Lucro bruto' ? (
                <span className="text-[11px] font-medium text-muted-foreground">
                  {kpis.margem.toFixed(1).replace('.', ',')}% de margem
                </span>
              ) : (
                <span className="text-[11px] font-medium text-muted-foreground">
                  {k.label === 'Vendas' ? `${kpis.pecas} peças` : ' '}
                </span>
              )}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1.4fr_1fr]">
          {/* Gráfico */}
          <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
                <BarChart3 className="h-4 w-4 text-brand-purple" />
                Vendas no período
              </span>
              {comparing && (
                <span className="flex gap-3 text-[11px] font-semibold text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <i className="h-2.5 w-2.5 rounded-sm bg-gradient-to-b from-brand-purple to-primary" /> atual
                  </span>
                  <span className="flex items-center gap-1">
                    <i className="h-2.5 w-2.5 rounded-sm bg-muted-foreground/30" /> {spec.prev?.label}
                  </span>
                </span>
              )}
            </div>
            {kpis.vendas === 0 && !(comparing && prevKpis.vendas > 0) ? (
              <p className="py-10 text-center text-sm text-muted-foreground">Nenhuma venda neste período.</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <div
                  className="flex h-36 items-end gap-2"
                  style={{ minWidth: buckets.length > 8 ? `${buckets.length * 34}px` : undefined }}
                >
                  {buckets.map((b) => (
                    <div key={b.label} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
                      <span className="text-[9.5px] font-extrabold tabular-nums text-foreground">
                        {b.cur > 0 ? compactBRL(b.cur) : ''}
                      </span>
                      <div className="flex h-full w-full max-w-11 items-end gap-0.5">
                        {comparing && (
                          <i
                            className="flex-1 rounded-t-[4px] bg-muted-foreground/25"
                            style={{ height: `${(b.prev / maxBucket) * 100}%` }}
                            title={`${spec.prev?.label}: ${formatBRL(b.prev)}`}
                          />
                        )}
                        <i
                          className="flex-1 rounded-t-[4px] bg-gradient-to-b from-brand-purple to-primary"
                          style={{ height: `${(b.cur / maxBucket) * 100}%` }}
                          title={`${b.label}: ${formatBRL(b.cur)}`}
                        />
                      </div>
                      <span className="whitespace-nowrap text-[10px] font-bold text-muted-foreground">{b.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Pagamentos */}
          <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
              <CreditCard className="h-4 w-4 text-brand-purple" />
              Formas de pagamento
            </span>
            <ul className="mt-2 flex flex-col">
              {payments.map((p) => (
                <li key={p.method} className="border-b border-border py-2 last:border-0">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-semibold">{p.method}</span>
                    <span className="font-heading font-extrabold tabular-nums">{formatBRL(p.value)}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                    <i
                      className={`block h-full ${p.method === 'Pix' ? 'bg-primary' : p.method === 'Cartão' ? 'bg-brand-purple' : 'bg-emerald-500'}`}
                      style={{ width: `${p.pct}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {/* Mais vendidos */}
          <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
              <Trophy className="h-4 w-4 text-amber-500" />
              Mais vendidos
            </span>
            {top.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Sem vendas no período.</p>
            ) : (
              <ol className="mt-2 flex flex-col">
                {top.map((t, i) => (
                  <li key={t.name} className="flex items-center gap-2.5 border-b border-border py-2 last:border-0">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent font-heading text-[10.5px] font-extrabold text-brand-purple">
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{t.name}</span>
                      <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-muted">
                        <i className="block h-full bg-primary" style={{ width: `${(t.qty / maxTop) * 100}%` }} />
                      </span>
                    </span>
                    <span className="shrink-0 text-sm font-extrabold tabular-nums">{t.qty} un.</span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          {/* Fiados */}
          <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
                <Wallet className="h-4 w-4 text-amber-500" />
                Fiados em aberto
              </span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold text-muted-foreground">
                todos, não só do período
              </span>
            </div>
            {fiados.rows.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Nenhum fiado em aberto.</p>
            ) : (
              <>
                <ul className="mt-2 flex flex-col">
                  {fiados.rows.slice(0, 5).map((r) => (
                    <li key={r.name} className="flex items-center justify-between gap-2 border-b border-border py-2 text-sm last:border-0">
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">{r.name}</span>
                        <span className="text-[11px] text-muted-foreground">desde {shortDate(r.since)}</span>
                      </span>
                      <span className="shrink-0 font-heading font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                        {formatBRL(r.remaining)}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                    Total: {formatBRL(fiados.total)} · {fiados.clients} {fiados.clients === 1 ? 'cliente' : 'clientes'}
                  </span>
                  {onOpenFiados && (
                    <button
                      type="button"
                      onClick={onOpenFiados}
                      className="flex items-center gap-0.5 text-xs font-bold text-primary hover:underline cursor-pointer"
                    >
                      Cobrar <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Barra de download fixa no celular */}
        <div className="sticky bottom-20 z-20 flex items-center justify-between gap-2 rounded-2xl border border-border bg-card/95 p-3 shadow-lg backdrop-blur lg:hidden">
          <span className="min-w-0 text-[11px] leading-tight text-muted-foreground">
            <b className="block text-xs text-foreground">Baixar este relatório</b>
            <span className="block truncate">{spec.title}{comparing ? ' · com comparação' : ''}</span>
          </span>
          {downloadButtons}
        </div>
      </div>

      {/* Saúde do estoque (posição de hoje) */}
      <div className="mt-6 rounded-2xl border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
            <Package className="h-4 w-4 text-brand-purple" />
            Saúde do estoque
          </span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold text-muted-foreground">posição de hoje</span>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-muted/50 p-2.5">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Peças</span>
            <span className="font-heading text-base font-extrabold tabular-nums">{stock.pieces}</span>
          </div>
          <div className="rounded-xl bg-muted/50 p-2.5">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Em venda</span>
            <span className="whitespace-nowrap font-heading text-base font-extrabold tabular-nums">{formatBRL(stock.valueSale)}</span>
          </div>
          <div className="rounded-xl bg-muted/50 p-2.5">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Custo</span>
            <span className="whitespace-nowrap font-heading text-base font-extrabold tabular-nums">{formatBRL(stock.valueCost)}</span>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div>
            <p className="text-xs font-extrabold text-foreground">
              Sem nenhuma venda: {stock.deadStock.length} {stock.deadStock.length === 1 ? 'produto' : 'produtos'}
            </p>
            <ul className="mt-1">
              {stock.deadStock.slice(0, 3).map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 py-1 text-xs">
                  <span className="truncate">
                    {p.name} <span className="text-muted-foreground">· {p.size}</span>
                  </span>
                  <span className="shrink-0 rounded-full bg-rose-500/10 px-2 py-0.5 text-[10px] font-bold text-rose-600 dark:text-rose-400">
                    {p.quantity} {p.quantity === 1 ? 'peça parada' : 'peças paradas'}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="flex items-center gap-1.5 text-xs font-extrabold text-destructive">
              <AlertCircle className="h-3.5 w-3.5" />
              Repor: esgotados que mais venderam
            </p>
            {stock.restock.length === 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">Nenhum produto vendido está esgotado.</p>
            ) : (
              <ul className="mt-1">
                {stock.restock.slice(0, 3).map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-1 text-xs">
                    <span className="truncate">
                      {p.name} <span className="text-muted-foreground">· {p.size}</span>
                    </span>
                    <span className="shrink-0 text-[11px] font-bold text-muted-foreground">{p.soldQty} vendidas</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        {onOpenProducts && (
          <button
            type="button"
            onClick={onOpenProducts}
            className="mt-2 flex items-center gap-0.5 text-xs font-bold text-primary hover:underline cursor-pointer"
          >
            Ver produtos <ChevronRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Recomendações */}
      <div className="mt-3 rounded-2xl border border-primary/15 bg-gradient-to-r from-brand-purple/5 to-primary/5 p-4">
        <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-brand-purple">
          <Lightbulb className="h-4 w-4" />
          Recomendações para a loja
        </span>
        <ul className="mt-2 space-y-2">
          {recommendations.map((rec, i) => (
            <li key={i} className="flex items-start gap-2.5 text-sm leading-relaxed text-foreground/85">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-purple/10 text-xs font-bold text-brand-purple">
                {i + 1}
              </span>
              <span>{rec}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
