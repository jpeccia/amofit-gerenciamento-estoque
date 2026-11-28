'use client'

import { useState, useMemo, useTransition } from 'react'
import {
  TrendingUp,
  ShoppingCart,
  DollarSign,
  RefreshCw,
  Calendar,
  Clock,
  Receipt,
  FileText,
  Search,
  ChevronDown,
  ChevronUp,
  Download,
  AlertTriangle,
  Package,
  Layers,
  Sparkles,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  formatBRL,
  formatDateTime,
  formatShortDateTime,
  type CashClosure,
  type Movement,
  type Summary,
} from '@/lib/constants'
import { generateCashClosurePDF } from '@/components/report-generator'

interface CashRegisterDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  summary: Summary
  todayMovements: Movement[]
  cashClosures: CashClosure[]
  onCloseCashRegister: (notes?: string) => Promise<void>
}

interface GroupedDailySale {
  id: number
  key: string
  customerName: string
  productSummary: string
  quantity: number
  total: number
  paymentMethod: string
  paymentStatus: string
  createdAt: Date
  itemsCount: number
}

/**
 * Pure helper that aggregates individual sale rows by saleGroupId or single sale ID.
 *
 * @param movements Raw collection of sale movements.
 * @returns Grouped sales list.
 */
function groupDailySales(movements: Movement[]): GroupedDailySale[] {
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const openSales = movements.filter(
    (m) =>
      m.type === 'sale' &&
      !m.cashClosedAt &&
      new Date(m.createdAt).getTime() >= todayStart
  )
  const map = new Map<string, Movement[]>()

  for (const sale of openSales) {
    const key = sale.saleGroupId || `single-${sale.id}`
    const existing = map.get(key) ?? []
    existing.push(sale)
    map.set(key, existing)
  }

  const result: GroupedDailySale[] = []
  for (const [key, items] of map.entries()) {
    const primary = items[0]
    const totalVal = items.reduce((sum, item) => sum + Number(item.total), 0)
    const qtyVal = items.reduce((sum, item) => sum + item.quantity, 0)
    const isPending = items.some((item) => item.paymentStatus === 'pending')
    const summaryText = items
      .map((item) => `${item.quantity}x ${item.productName}${item.size ? ` (${item.size})` : ''}`)
      .join(' + ')

    result.push({
      id: primary.id,
      key,
      customerName: primary.customerName || 'Cliente Balcão',
      productSummary: summaryText,
      quantity: qtyVal,
      total: totalVal,
      paymentMethod: primary.paymentMethod,
      paymentStatus: isPending ? 'pending' : 'paid',
      createdAt: new Date(primary.createdAt),
      itemsCount: items.length,
    })
  }

  return result.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
}

/**
 * Parses snapshot JSON from an archived cash register closure.
 *
 * @param snapshot Raw JSON string.
 * @returns Parsed movement items array.
 */
function parseSnapshot(snapshot: string): Movement[] {
  try {
    return JSON.parse(snapshot) as Movement[]
  } catch {
    return []
  }
}

/**
 * Renders an archived cash closure card with detailed breakdown and expandable sales history.
 *
 * @param props Contains closure data and expansion toggle states.
 * @returns The rendered React element.
 */
function ArchivedClosureCard({ closure }: { closure: CashClosure }) {
  const [isExpanded, setIsExpanded] = useState(false)
  const salesItems = useMemo(() => parseSnapshot(closure.salesSnapshot), [closure.salesSnapshot])

  return (
    <div className="rounded-2xl border border-border bg-card p-4 transition-all shadow-xs hover:border-primary/40">
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-border">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Calendar className="h-4 w-4" />
            </span>
            <span className="font-heading font-bold text-foreground text-sm">
              {formatDateTime(closure.closedAt)}
            </span>
            <Badge variant="outline" className="text-[10px] bg-primary/10 text-primary border-primary/20">
              ID #{closure.id}
            </Badge>
          </div>
          <p className="text-[11px] text-muted-foreground mt-1">
            Abertura: {formatShortDateTime(closure.openingDate)} • Fechamento: {formatShortDateTime(closure.closingDate)}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => generateCashClosurePDF(closure)}
            className="h-8 gap-1.5 rounded-xl border-primary/25 text-xs text-primary hover:bg-primary/10 font-bold"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Comprovante PDF</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setIsExpanded(!isExpanded)}
            className="h-8 gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <span>{isExpanded ? 'Ocultar' : 'Vendas'}</span>
            {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 text-xs">
        <div className="rounded-xl bg-primary/5 p-2.5">
          <span className="text-[10px] font-bold uppercase text-primary tracking-wider block">Total Vendas</span>
          <span className="font-heading font-extrabold text-sm text-foreground">
            {formatBRL(Number(closure.totalSales))}
          </span>
          <span className="text-[10px] text-muted-foreground block">{closure.salesCount} vendas • {closure.itemsSold} peças</span>
        </div>

        <div className="rounded-xl bg-amber-500/5 p-2.5">
          <span className="text-[10px] font-bold uppercase text-amber-600 dark:text-amber-400 tracking-wider block">Compras/Custos</span>
          <span className="font-heading font-extrabold text-sm text-amber-700 dark:text-amber-400">
            {formatBRL(Number(closure.totalPurchases))}
          </span>
          <span className="text-[10px] text-muted-foreground block">CMV e reposições</span>
        </div>

        <div className="rounded-xl bg-emerald-500/5 p-2.5">
          <span className="text-[10px] font-bold uppercase text-emerald-600 dark:text-emerald-400 tracking-wider block">Saldo Líquido</span>
          <span className="font-heading font-extrabold text-sm text-emerald-600 dark:text-emerald-400">
            {formatBRL(Number(closure.netBalance))}
          </span>
          <span className="text-[10px] text-muted-foreground block">Lucro do dia</span>
        </div>

        <div className="rounded-xl bg-muted/50 p-2.5">
          <span className="text-[10px] font-bold uppercase text-muted-foreground tracking-wider block">Meios de Pagto</span>
          <div className="text-[10px] text-muted-foreground space-y-0.5 mt-0.5 font-medium">
            <div>Pix: {formatBRL(Number(closure.totalPix))}</div>
            <div>Cartão: {formatBRL(Number(closure.totalCard))}</div>
            <div>Dinheiro: {formatBRL(Number(closure.totalCash))}</div>
          </div>
        </div>
      </div>

      {closure.notes && (
        <div className="mt-2 text-xs text-muted-foreground bg-muted/40 rounded-xl px-3 py-1.5 border border-border/50">
          <span className="font-semibold text-foreground">Obs:</span> {closure.notes}
        </div>
      )}

      {isExpanded && (
        <div className="mt-4 pt-3 border-t border-border">
          <h4 className="font-heading text-xs font-bold text-brand-purple mb-2 flex items-center justify-between">
            <span>Histórico de Vendas Deste Caixa ({salesItems.length})</span>
            <span className="text-[11px] text-muted-foreground font-normal">Snapshot auditado</span>
          </h4>

          {salesItems.length === 0 ? (
            <p className="text-xs text-muted-foreground py-2">Nenhuma venda registrada no snapshot deste fechamento.</p>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {salesItems.map((item, idx) => (
                <div
                  key={`${item.id}-${idx}`}
                  className="flex items-center justify-between gap-2 text-xs p-2 rounded-xl bg-muted/30 border border-border/40"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-foreground truncate">{item.customerName || 'Cliente Balcão'}</span>
                      <span className="text-[10px] text-muted-foreground">({formatShortDateTime(item.createdAt)})</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {item.quantity}x {item.productName} ({item.size}) {item.color ? `• ${item.color}` : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="font-heading font-bold text-foreground block">{formatBRL(Number(item.total))}</span>
                    <Badge variant="outline" className="text-[9px] py-0 px-1.5">
                      {item.paymentMethod}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Main cash register management dialog.
 * Enables tracking open daily totals, reviewing today's sales, safely zeroing/closing
 * the register, and reviewing all past registered closures in an archive tab.
 *
 * @param props Dialog state, metrics summary, movements, closures, and actions.
 * @returns The rendered React element.
 */
export function CashRegisterDialog({
  open,
  onOpenChange,
  summary,
  todayMovements,
  cashClosures,
  onCloseCashRegister,
}: CashRegisterDialogProps) {
  const [activeTab, setActiveTab] = useState<'current' | 'history'>('current')
  const [searchTerm, setSearchTerm] = useState('')
  const [closureNotes, setClosureNotes] = useState('')
  const [isConfirming, setIsConfirming] = useState(false)
  const [isPending, startTransition] = useTransition()

  const openSales = useMemo(() => groupDailySales(todayMovements), [todayMovements])

  const filteredSales = useMemo(() => {
    if (!searchTerm.trim()) return openSales
    const term = searchTerm.toLowerCase()
    return openSales.filter(
      (s) => s.customerName.toLowerCase().includes(term) || s.productSummary.toLowerCase().includes(term)
    )
  }, [openSales, searchTerm])

  const handleExecuteClose = () => {
    startTransition(async () => {
      try {
        await onCloseCashRegister(closureNotes)
        toast.success('Caixa do dia fechado e registrado com sucesso!')
        setIsConfirming(false)
        setClosureNotes('')
        setActiveTab('history')
      } catch (err) {
        toast.error('Erro ao fechar caixa. Verifique sua conexão.')
      }
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="pb-2 border-b border-border">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Receipt className="h-5 w-5" />
              </span>
              <div>
                <DialogTitle className="font-heading text-lg font-bold text-foreground">
                  Controle de Caixa & Fechamento
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground">
                  Gerencie vendas e compras do dia, zere o caixa e consulte o histórico de fechamentos.
                </DialogDescription>
              </div>
            </div>

            <div className="flex items-center gap-1 bg-muted p-1 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('current')
                  setIsConfirming(false)
                }}
                className={`text-xs font-bold px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  activeTab === 'current'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                Caixa de Hoje
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('history')
                  setIsConfirming(false)
                }}
                className={`text-xs font-bold px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'history'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <span>Histórico de Caixas</span>
                {cashClosures.length > 0 && (
                  <Badge variant="secondary" className="h-4 px-1.5 text-[10px] rounded-full">
                    {cashClosures.length}
                  </Badge>
                )}
              </button>
            </div>
          </div>
        </DialogHeader>

        {activeTab === 'current' ? (
          <div className="@container space-y-4 pt-2">
            <div className="grid grid-cols-1 @xl:grid-cols-3 gap-2.5">
              <div className="rounded-2xl bg-primary/5 border border-primary/20 p-4">
                <span className="text-xs font-bold uppercase tracking-wider text-primary block">Vendas do Dia</span>
                <span className="font-heading text-lg sm:text-xl font-extrabold text-foreground block mt-0.5 tabular-nums leading-tight whitespace-nowrap">
                  {formatBRL(summary.totalSales)}
                </span>
                <div className="flex flex-wrap gap-1 mt-2 text-[10px] text-muted-foreground">
                  <span className="bg-primary/10 text-primary px-1.5 py-0.5 rounded-md font-semibold">
                    Pix: {formatBRL(summary.paymentBreakdown.Pix)}
                  </span>
                  <span className="bg-muted px-1.5 py-0.5 rounded-md font-semibold">
                    Cartão: {formatBRL(summary.paymentBreakdown['Cartão'])}
                  </span>
                  <span className="bg-muted px-1.5 py-0.5 rounded-md font-semibold">
                    Dinheiro: {formatBRL(summary.paymentBreakdown.Dinheiro)}
                  </span>
                </div>
              </div>

              <div className="rounded-2xl bg-amber-500/5 border border-amber-500/20 p-4">
                <span className="text-xs font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 block">
                  Compras / Custo
                </span>
                <span className="font-heading text-lg sm:text-xl font-extrabold text-amber-700 dark:text-amber-400 block mt-0.5 tabular-nums leading-tight whitespace-nowrap">
                  {formatBRL(summary.totalPurchases)}
                </span>
                <div className="text-[11px] text-muted-foreground mt-2 space-y-0.5">
                  <div>CMV Vendas: {formatBRL(summary.costOfSold)}</div>
                  <div>Reposições Estoque: {formatBRL(summary.restockPurchases)}</div>
                </div>
              </div>

              <div className="rounded-2xl bg-emerald-500/5 border border-emerald-500/20 p-4">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 block">
                  Saldo Líquido
                </span>
                <span className="font-heading text-lg sm:text-xl font-extrabold text-emerald-600 dark:text-emerald-400 block mt-0.5 tabular-nums leading-tight whitespace-nowrap">
                  {formatBRL(summary.netProfit)}
                </span>
                <div className="text-[11px] text-muted-foreground mt-2">
                  <div>{summary.countSales} vendas registradas</div>
                  <div>{summary.itemsSold} peças vendidas</div>
                </div>
              </div>
            </div>

            {summary.totalPending > 0 && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 px-4 py-2.5 flex items-center justify-between text-xs text-amber-800 dark:text-amber-300">
                <span className="font-semibold">Fiados a Receber de Hoje:</span>
                <span className="font-heading font-extrabold text-sm">{formatBRL(summary.totalPending)}</span>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <h3 className="font-heading text-sm font-bold text-brand-purple flex items-center gap-1.5">
                  <span>Histórico de Vendas Feitas no Dia</span>
                  <Badge variant="outline" className="text-xs">
                    {openSales.length}
                  </Badge>
                </h3>
              </div>

              <div className="relative mb-2">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  placeholder="Filtrar vendas por cliente ou produto..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-9 h-8 text-xs rounded-xl"
                />
              </div>

              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {filteredSales.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    {openSales.length === 0
                      ? 'Nenhuma venda ativa registrada no caixa atual.'
                      : 'Nenhuma venda encontrada para esta busca.'}
                  </div>
                ) : (
                  filteredSales.map((sale) => (
                    <div
                      key={sale.key}
                      className="rounded-xl border border-border bg-card p-3 flex items-center justify-between gap-3 text-xs shadow-2xs hover:border-primary/40 transition-all"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-foreground truncate">{sale.customerName}</span>
                          <span className="text-[10px] text-muted-foreground">
                            às {formatShortDateTime(sale.createdAt)}
                          </span>
                          {sale.paymentStatus === 'pending' && (
                            <Badge variant="outline" className="bg-amber-500/10 text-amber-600 border-amber-500/20 text-[9px] py-0 px-1.5 font-bold">
                              Fiado
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground truncate mt-0.5">{sale.productSummary}</p>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="font-heading font-extrabold text-sm text-foreground block">
                          {formatBRL(sale.total)}
                        </span>
                        <Badge variant="outline" className="text-[9px] py-0 px-1.5 font-semibold">
                          {sale.paymentMethod}
                        </Badge>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-border">
              {isConfirming ? (
                <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-destructive">
                    <AlertTriangle className="h-5 w-5 shrink-0" />
                    <div>
                      <h4 className="font-bold text-sm leading-tight">Confirmar Fechamento e Zeramento do Caixa?</h4>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Isso salvará um registro permanente com o total de vendas ({formatBRL(summary.totalSales)}),
                        compras ({formatBRL(summary.totalPurchases)}) e saldo ({formatBRL(summary.netProfit)}), arquivando
                        as vendas na aba de histórico e iniciando um novo caixa zerado.
                      </p>
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-foreground block mb-1">
                      Observações do Fechamento (opcional):
                    </label>
                    <Input
                      placeholder="Ex: Fechamento normal de sábado, sangria realizada..."
                      value={closureNotes}
                      onChange={(e) => setClosureNotes(e.target.value)}
                      className="text-xs rounded-xl h-9"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setIsConfirming(false)}
                      disabled={isPending}
                      className="rounded-xl"
                    >
                      Voltar
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={handleExecuteClose}
                      disabled={isPending}
                      className="rounded-xl font-bold"
                    >
                      {isPending ? 'Fechando e Registrando...' : 'Confirmar e Zerar Caixa'}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-xs text-muted-foreground">
                    Ao zerar o caixa, o histórico e valores de hoje serão salvos na aba <strong>Histórico de Caixas</strong>.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsConfirming(true)}
                    className="border-destructive/30 text-destructive hover:bg-destructive/10 font-bold gap-2 rounded-xl h-10 px-4"
                  >
                    <RefreshCw className="h-4 w-4" />
                    <span>Zerar Caixa / Iniciar Novo Dia</span>
                  </Button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3 pt-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Todos os fechamentos de caixa registrados anteriormente com seus totais e lista de vendas.
              </p>
              <Badge variant="outline" className="text-xs font-bold text-primary">
                {cashClosures.length} fechamentos
              </Badge>
            </div>

            {cashClosures.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border p-10 text-center">
                <Receipt className="h-8 w-8 text-muted-foreground/50 mx-auto mb-2" />
                <h4 className="font-heading font-bold text-sm text-foreground">Nenhum caixa fechado registrado ainda</h4>
                <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
                  Quando você fechar ou zerar o caixa na aba anterior, um registro completo ficará salvo aqui com todos os totais e histórico de vendas.
                </p>
              </div>
            ) : (
              <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
                {cashClosures.map((closure) => (
                  <ArchivedClosureCard key={closure.id} closure={closure} />
                ))}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
