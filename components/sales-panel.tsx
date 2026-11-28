'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  Search,
  ShoppingBag,
  FileText,
  Download,
  Plus,
  Receipt,
  Pencil,
  RotateCcw,
  Share2,
  Wallet,
  ChevronDown,
  X,
} from 'lucide-react'
import { formatBRL, type Movement, type Product } from '@/lib/constants'
import { PERIOD_OPTIONS, resolvePeriod, filterByRange, openFiados, type PeriodKey } from '@/lib/analytics'
import { formatWhatsAppDebtReminder } from '@/lib/pix-config'
import { markSaleAsPaid, undoMovement, updateSale } from '@/app/actions/sales'
import { undoExchange } from '@/app/actions/exchanges'
import { generateFullCSV, generateReportPDF, generateFiadosPDF } from '@/components/report-generator'
import { ReceivePaymentDialog, type ReceiveTarget } from '@/components/receive-payment-dialog'
import { ReceiptShareDialog } from '@/components/receipt-share-dialog'
import { creditFileName, downloadBlob, generateCreditPDF, type ReceiptData } from '@/components/receipt-generator'
import { EditSaleDialog, type EditSaleMovement } from '@/components/edit-sale-dialog'
import { APP_ROUTES } from '@/components/app-shell'
import type { ExchangeRecord, StoreCredit } from '@/app/actions/credits'
import { Eye, EyeOff, Phone, Repeat, Ticket } from 'lucide-react'
import { normalizeName } from '@/lib/customers'
import { formatPhoneBR, whatsappUrl } from '@/lib/phone'
import { setCustomerPhone } from '@/app/actions/customers'

const TZ = 'America/Sao_Paulo'
const PAGE_SIZE = 30
const METHODS = ['Pix', 'Cartão', 'Dinheiro'] as const

type Tab = 'vendas' | 'fiados' | 'vales'
type Status = 'todas' | 'pagas' | 'fiado'

/** Uma venda (pode ter vários itens, um por linha no banco). */
interface SaleGroup {
  key: string
  /** Id da primeira linha: é o que as ações do servidor recebem. */
  id: number
  rows: Movement[]
  createdAt: Date
  customerName: string | null
  total: number
  paid: number
  remaining: number
  qty: number
  method: string
  installments: number
  pending: boolean
  description: string
}

const fmtDay = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'long', day: '2-digit', month: 'long' })
const fmtTime = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
const fmtDate = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' })
const fmtDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })

function groupSales(movements: Movement[]): SaleGroup[] {
  const map = new Map<string, Movement[]>()
  for (const m of movements) {
    if (m.type !== 'sale') continue
    const key = m.saleGroupId || `single-${m.id}`
    map.set(key, [...(map.get(key) || []), m])
  }
  const groups: SaleGroup[] = []
  for (const [key, rows] of map) {
    const first = rows[0]
    const total = rows.reduce((s, r) => s + Number(r.total), 0)
    const paid = rows.reduce((s, r) => s + Number(r.amountPaid || 0), 0)
    const pending = rows.some((r) => r.paymentStatus === 'pending')
    groups.push({
      key,
      id: first.id,
      rows,
      createdAt: new Date(first.createdAt),
      customerName: first.customerName?.trim() || null,
      total,
      paid,
      remaining: pending ? Math.max(0, total - paid) : 0,
      qty: rows.reduce((s, r) => s + r.quantity, 0),
      method: first.paymentMethod,
      installments: first.installments || 1,
      pending,
      description: rows.map((r) => `${r.quantity}x ${r.productName} (${r.size})`).join(' + '),
    })
  }
  return groups.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
}

/** Venda no formato que a janela de edição espera (linha + itens). */
function toEditable(g: SaleGroup): EditSaleMovement {
  return { ...g.rows[0], items: g.rows }
}

function debtText(customerName: string | null, description: string, total: number, paid: number, remaining: number) {
  return formatWhatsAppDebtReminder({
    customerName,
    itemsDescription: description,
    totalAmount: total,
    amountPaid: paid,
    remainingAmount: remaining,
  })
}

/**
 * Página de Vendas: lista com filtros e resumo no topo, painel com o detalhe da venda
 * escolhida (ao lado no PC, aberto no próprio card no celular) e a aba "Fiados por cliente".
 */
export function SalesPanel({
  sales,
  products,
  credits = [],
  exchanges = [],
  phones = {},
  initialTab = 'vendas',
}: {
  sales: Movement[]
  products: Product[]
  credits?: StoreCredit[]
  exchanges?: ExchangeRecord[]
  /** WhatsApp das clientes: nome normalizado → número. */
  phones?: Record<string, string>
  initialTab?: Tab
}) {
  const router = useRouter()
  const phoneOf = (name: string | null | undefined) => (name ? phones[normalizeName(name)] || null : null)
  // Editar o WhatsApp de uma cliente (nos cards de Fiados e Vales)
  const [phoneEdit, setPhoneEdit] = useState<{ name: string; value: string } | null>(null)
  const [savingPhone, setSavingPhone] = useState(false)

  async function savePhone() {
    if (!phoneEdit) return
    setSavingPhone(true)
    try {
      const res = await setCustomerPhone(phoneEdit.name, phoneEdit.value)
      if (!res.success) {
        toast.error(res.error || 'Não foi possível salvar o telefone.')
        return
      }
      toast.success(phoneEdit.value.trim() ? 'WhatsApp salvo.' : 'WhatsApp removido.')
      setPhoneEdit(null)
      router.refresh()
    } finally {
      setSavingPhone(false)
    }
  }

  /** Mostra o WhatsApp da cliente e deixa pôr ou trocar o número (opcional). */
  function phoneLine(name: string) {
    if (name === 'Cliente sem nome') return null
    const current = phoneOf(name)
    if (phoneEdit && phoneEdit.name === name) {
      return (
        <div className="flex items-center gap-2">
          <input
            value={phoneEdit.value}
            onChange={(e) => setPhoneEdit({ name, value: e.target.value })}
            inputMode="tel"
            placeholder="(11) 98765-4321"
            aria-label={`WhatsApp de ${name}`}
            autoFocus
            className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm"
          />
          <button
            type="button"
            onClick={savePhone}
            disabled={savingPhone}
            className="h-9 rounded-lg bg-brand-purple px-3 text-xs font-bold text-brand-purple-foreground cursor-pointer disabled:opacity-50"
          >
            {savingPhone ? 'Salvando…' : 'Salvar'}
          </button>
          <button
            type="button"
            onClick={() => setPhoneEdit(null)}
            className="h-9 rounded-lg border border-border px-2.5 text-xs font-bold cursor-pointer"
          >
            Cancelar
          </button>
        </div>
      )
    }
    return (
      <button
        type="button"
        onClick={() => setPhoneEdit({ name, value: current ? formatPhoneBR(current) : '' })}
        className="flex items-center gap-1.5 self-start text-[11px] font-bold text-muted-foreground hover:text-foreground cursor-pointer"
      >
        <Phone className="h-3.5 w-3.5" />
        {current ? formatPhoneBR(current) : '+ WhatsApp (opcional)'}
      </button>
    )
  }
  const [tab, setTab] = useState<Tab>(initialTab)
  const [period, setPeriod] = useState<PeriodKey>('mes')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<Status>('todas')
  const [method, setMethod] = useState<string>('todos')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null)
  const [confirmUndoExchange, setConfirmUndoExchange] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [openClient, setOpenClient] = useState<string | null>(null)
  // As datas do período usam o relógio do aparelho; espera montar para não divergir do servidor (UTC)
  const [now, setNow] = useState<Date | null>(null)

  const [receiveTarget, setReceiveTarget] = useState<ReceiveTarget | null>(null)
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null)
  const [editSale, setEditSale] = useState<EditSaleMovement | null>(null)
  // Valores começam escondidos: a tela fica virada para as clientes no balcão
  const [showValues, setShowValues] = useState(false)
  const money = (v: number) => (showValues ? formatBRL(v) : 'R$ ••••')

  useEffect(() => setNow(new Date()), [])
  useEffect(() => setTab(initialTab), [initialTab])
  useEffect(() => setLimit(PAGE_SIZE), [period, search, status, method])

  const allGroups = useMemo(() => groupSales(sales), [sales])

  const periodOptions = PERIOD_OPTIONS.filter((p) => p.key !== 'personalizado')
  const spec = useMemo(() => (now ? resolvePeriod(period, now) : null), [period, now])

  // Período + busca + forma de pagamento (os contadores de status usam esta base)
  const base = useMemo(() => {
    if (!spec) return []
    const inRange = spec.range ? filterByRange(allGroups, spec.range) : allGroups
    const term = search.trim().toLowerCase()
    return inRange.filter((g) => {
      if (method !== 'todos' && g.method !== method) return false
      if (!term) return true
      return (
        (g.customerName || '').toLowerCase().includes(term) ||
        g.rows.some((r) => r.productName.toLowerCase().includes(term) || (r.sku || '').toLowerCase().includes(term))
      )
    })
  }, [allGroups, spec, search, method])

  const statusCounts = useMemo(
    () => ({
      todas: base.length,
      pagas: base.filter((g) => !g.pending).length,
      fiado: base.filter((g) => g.pending).length,
    }),
    [base]
  )

  const filtered = useMemo(
    () => base.filter((g) => (status === 'pagas' ? !g.pending : status === 'fiado' ? g.pending : true)),
    [base, status]
  )

  const totals = useMemo(() => {
    const value = filtered.reduce((s, g) => s + g.total, 0)
    return {
      value,
      count: filtered.length,
      ticket: filtered.length > 0 ? value / filtered.length : 0,
      remaining: filtered.reduce((s, g) => s + g.remaining, 0),
      pendingCount: filtered.filter((g) => g.pending).length,
      pieces: filtered.reduce((s, g) => s + g.qty, 0),
    }
  }, [filtered])

  const selected = useMemo(() => allGroups.find((g) => g.key === selectedKey) || null, [allGroups, selectedKey])

  // Venda desfeita some da lista: fecha o detalhe
  useEffect(() => {
    if (selectedKey && !selected) setSelectedKey(null)
  }, [selectedKey, selected])

  // Fiados por cliente (todos os fiados em aberto, sem filtro de período)
  const fiadosSummary = useMemo(() => openFiados(sales), [sales])
  const fiadoClients = useMemo(() => {
    const map = new Map<string, SaleGroup[]>()
    for (const g of allGroups) {
      if (!g.pending || g.remaining <= 0) continue
      const name = g.customerName || 'Cliente sem nome'
      map.set(name, [...(map.get(name) || []), g])
    }
    return [...map.entries()]
      .map(([name, groups]) => ({
        name,
        groups: [...groups].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
        remaining: groups.reduce((s, g) => s + g.remaining, 0),
        total: groups.reduce((s, g) => s + g.total, 0),
        paid: groups.reduce((s, g) => s + g.paid, 0),
        since: groups.reduce((d, g) => (g.createdAt < d ? g.createdAt : d), groups[0].createdAt),
      }))
      .sort((a, b) => b.remaining - a.remaining)
  }, [allGroups])

  // Trocas por venda (para marcar "teve troca") e vales em aberto
  const exchangesByGroup = useMemo(() => {
    const map = new Map<string, ExchangeRecord[]>()
    for (const e of exchanges) map.set(e.originSaleGroupId, [...(map.get(e.originSaleGroupId) || []), e])
    return map
  }, [exchanges])
  const openCredits = useMemo(() => credits.filter((c) => c.status === 'ativo' && c.balance > 0), [credits])
  const openCreditsTotal = openCredits.reduce((s, c) => s + c.balance, 0)

  function shareCredit(c: StoreCredit) {
    const name = c.customerName.trim().split(' ')[0]
    const text =
      `Olá, ${name}! 💜\n\nSeu *vale-troca* da *Amo Fit*:\n` +
      `• Saldo: *${formatBRL(c.balance)}*\n• Código: *${c.code}*\n` +
      (c.expiresAt ? `• Válido até: ${fmtDate.format(new Date(c.expiresAt))}\n` : '') +
      `\nÉ só falar o código ou o seu nome na próxima compra.`
    window.open(whatsappUrl(phoneOf(c.customerName), text), '_blank')
  }

  // ---- Ações -------------------------------------------------------------

  function openReceive(g: SaleGroup) {
    setReceiveTarget({
      id: g.id,
      name: g.customerName || g.rows[0].productName,
      total: g.total,
      amountPaid: g.paid,
      defaultMethod: g.method,
    })
  }

  function openReceipt(g: SaleGroup) {
    setReceiptData({
      date: g.createdAt,
      customerName: g.customerName || undefined,
      items: g.rows.map((r) => ({
        name: r.productName,
        size: r.size,
        color: r.color || undefined,
        qty: r.quantity,
        unitPrice: Number(r.unitPrice),
        lineTotal: Number(r.total),
      })),
      subtotal: g.total,
      discount: 0,
      total: g.total,
      paymentMethod: g.method,
      installments: g.installments,
      pending: g.pending,
      amountPaid: g.paid,
    })
  }

  function charge(g: SaleGroup) {
    const text = debtText(g.customerName, g.description, g.total, g.paid, g.remaining)
    window.open(whatsappUrl(phoneOf(g.customerName), text), '_blank')
  }

  function chargeClient(c: (typeof fiadoClients)[number]) {
    const description = c.groups.map((g) => g.description).join(' + ')
    const text = debtText(c.name === 'Cliente sem nome' ? null : c.name, description, c.total, c.paid, c.remaining)
    window.open(whatsappUrl(phoneOf(c.name), text), '_blank')
  }

  async function handleReceive(id: number, amount: number, payMethod: string) {
    const res = await markSaleAsPaid(id, amount, payMethod)
    if (res && !res.success && res.error) throw new Error(res.error.message)
    router.refresh()
  }

  async function handleUndo(g: SaleGroup) {
    setBusy(true)
    try {
      const res = await undoMovement(g.id)
      if (res && !res.success && res.error) throw new Error(res.error.message)
      toast.success('Venda desfeita. As peças voltaram para o estoque.')
      setConfirmUndo(null)
      setSelectedKey(null)
      router.refresh()
    } catch {
      toast.error('Não foi possível desfazer a venda.')
    } finally {
      setBusy(false)
    }
  }

  async function handleUndoExchange(exchangeId: number) {
    setBusy(true)
    try {
      const res = await undoExchange(exchangeId)
      if (!res.success) {
        toast.error(res.error || 'Não foi possível desfazer a troca.')
        return
      }
      toast.success('Troca desfeita. A venda voltou a ser como era.')
      setConfirmUndoExchange(null)
      router.refresh()
    } catch {
      toast.error('Não foi possível desfazer a troca.')
    } finally {
      setBusy(false)
    }
  }

  async function handleUpdateSale(saleId: number, input: Parameters<typeof updateSale>[1]) {
    const res = await updateSale(saleId, input)
    if (res && !res.success && res.error) throw new Error(res.error.message)
    router.refresh()
  }

  // ---- Peças da tela ------------------------------------------------------

  function renderDetail(g: SaleGroup, inline = false) {
    const undoing = confirmUndo === g.key
    return (
      <div className={`flex flex-col gap-3 ${inline ? 'border-t border-border pt-3' : ''}`}>
        {!inline && (
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-heading text-base font-extrabold">{g.customerName || 'Venda no balcão'}</p>
              <p className="text-[11px] font-medium text-muted-foreground">
                {fmtDate.format(g.createdAt)} às {fmtTime.format(g.createdAt)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedKey(null)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted cursor-pointer"
              aria-label="Fechar detalhe"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
          {g.rows.map((r) => (
            <li key={r.id} className="flex items-center gap-2 px-3 py-2 text-xs">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold">
                  {r.quantity}x {r.productName}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  Tam. {r.size}
                  {r.color ? ` · ${r.color}` : ''}
                  {r.sku ? ` · ${r.sku}` : ''}
                </span>
              </span>
              <span className="shrink-0 whitespace-nowrap font-bold tabular-nums">{money(Number(r.total))}</span>
            </li>
          ))}
        </ul>

        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Total</dt>
          <dd className="text-right font-extrabold tabular-nums">{money(g.total)}</dd>
          <dt className="text-muted-foreground">Pagamento</dt>
          <dd className="text-right font-bold">
            {g.method}
            {g.installments > 1 ? ` (${g.installments}x)` : ''}
          </dd>
          {g.pending && (
            <>
              <dt className="text-muted-foreground">Já recebido</dt>
              <dd className="text-right font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{money(g.paid)}</dd>
              <dt className="font-bold text-amber-700 dark:text-amber-400">Falta receber</dt>
              <dd className="text-right font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                {money(g.remaining)}
              </dd>
            </>
          )}
        </dl>

        {g.pending && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => openReceive(g)}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-amber-500 text-sm font-extrabold text-white cursor-pointer hover:bg-amber-600"
            >
              <Wallet className="h-4 w-4" />
              Receber
            </button>
            <button
              type="button"
              onClick={() => charge(g)}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 text-sm font-bold text-emerald-600 cursor-pointer hover:bg-emerald-500/10 dark:text-emerald-400"
            >
              <Share2 className="h-4 w-4" />
              Cobrar
            </button>
          </div>
        )}

        {(exchangesByGroup.get(g.key) || []).length > 0 && (
          <div className="flex flex-col gap-2 rounded-lg bg-accent px-2.5 py-2">
            <p className="flex items-center gap-1.5 text-[11px] font-bold text-brand-purple">
              <Repeat className="h-3.5 w-3.5" />
              Teve troca em {(exchangesByGroup.get(g.key) || []).map((e) => fmtDate.format(new Date(e.createdAt))).join(', ')}
            </p>
            {confirmUndoExchange === g.key ? (
              <div className="flex flex-col gap-1.5">
                <p className="text-[11px] font-semibold text-foreground/80">
                  Desfazer a última troca? A venda volta a ser como era, o estoque e o caixa são acertados e o vale (se houve) é cancelado.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmUndoExchange(null)}
                    className="h-8 flex-1 rounded-lg border border-border bg-card text-xs font-bold cursor-pointer"
                  >
                    Manter
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleUndoExchange((exchangesByGroup.get(g.key) || [])[0].id)}
                    className="h-8 flex-1 rounded-lg bg-destructive text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                  >
                    {busy ? 'Desfazendo…' : 'Sim, desfazer a troca'}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmUndoExchange(g.key)}
                className="self-start text-[11px] font-bold text-destructive hover:underline cursor-pointer"
              >
                Desfazer a última troca
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => router.push(`/vendas/troca/${g.id}`)}
          className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-brand-purple/40 bg-accent text-sm font-extrabold text-brand-purple cursor-pointer hover:bg-accent/70"
        >
          <Repeat className="h-4 w-4" />
          Trocar ou devolver
        </button>

        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => openReceipt(g)}
            className="flex h-9 items-center justify-center gap-1 rounded-xl border border-border text-xs font-bold cursor-pointer hover:bg-muted/50"
          >
            <Receipt className="h-3.5 w-3.5" />
            Comprovante
          </button>
          <button
            type="button"
            onClick={() => setEditSale(toEditable(g))}
            className="flex h-9 items-center justify-center gap-1 rounded-xl border border-border text-xs font-bold cursor-pointer hover:bg-muted/50"
          >
            <Pencil className="h-3.5 w-3.5" />
            Editar
          </button>
          <button
            type="button"
            onClick={() => setConfirmUndo(undoing ? null : g.key)}
            className="flex h-9 items-center justify-center gap-1 rounded-xl border border-destructive/30 text-xs font-bold text-destructive cursor-pointer hover:bg-destructive/10"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Desfazer
          </button>
        </div>

        {undoing && (
          <div className="flex flex-col gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3">
            <p className="text-xs font-semibold text-destructive">
              Desfazer esta venda? As peças voltam para o estoque e o valor sai do caixa.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmUndo(null)}
                className="h-8 flex-1 rounded-lg border border-border bg-card text-xs font-bold cursor-pointer"
              >
                Manter
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleUndo(g)}
                className="h-8 flex-1 rounded-lg bg-destructive text-xs font-bold text-white cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Desfazendo…' : 'Sim, desfazer'}
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  const chip = (active: boolean, tone: 'purple' | 'primary' = 'purple') =>
    `shrink-0 rounded-full border px-3 py-1.5 text-xs font-bold cursor-pointer whitespace-nowrap ${
      active
        ? tone === 'purple'
          ? 'border-brand-purple bg-brand-purple text-brand-purple-foreground'
          : 'border-primary bg-primary text-primary-foreground'
        : 'border-border bg-card text-muted-foreground hover:text-foreground'
    }`

  // Separadores por dia na lista
  const visible = filtered.slice(0, limit)
  let lastDay = ''

  return (
    <div className="flex flex-col gap-4">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <ShoppingBag className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-heading text-xl font-extrabold">Vendas</h1>
            <p className="text-xs text-muted-foreground">Histórico, detalhe e fiados</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              try {
                generateReportPDF(sales, products)
                toast.success('PDF de vendas gerado!')
              } catch {
                toast.error('Erro ao gerar o PDF.')
              }
            }}
            className="flex h-9 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-bold cursor-pointer hover:bg-muted/50"
          >
            <FileText className="h-4 w-4" />
            PDF
          </button>
          <button
            type="button"
            onClick={() => {
              try {
                generateFullCSV(sales, products)
                toast.success('Planilha gerada!')
              } catch {
                toast.error('Erro ao gerar a planilha.')
              }
            }}
            className="flex h-9 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-bold cursor-pointer hover:bg-muted/50"
          >
            <Download className="h-4 w-4" />
            Planilha
          </button>
          <button
            type="button"
            onClick={() => router.push(APP_ROUTES.vender)}
            className="flex h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-brand-purple to-primary px-3 text-xs font-bold text-white cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Nova venda
          </button>
        </div>
      </div>

      {/* Abas + olho (mostrar/ocultar valores) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="inline-flex max-w-full overflow-x-auto rounded-xl border border-border bg-muted p-0.5 scrollbar-none">
        {(
          [
            { key: 'vendas', label: 'Todas as vendas' },
            { key: 'fiados', label: `Fiados por cliente${fiadoClients.length ? ` (${fiadoClients.length})` : ''}` },
            { key: 'vales', label: `Vales${openCredits.length ? ` (${openCredits.length})` : ''}` },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            aria-pressed={tab === t.key}
            className={`shrink-0 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-bold cursor-pointer ${
              tab === t.key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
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
      </div>

      {tab === 'vendas' ? (
        <>
          {/* Filtros */}
          <div className="flex flex-col gap-2.5">
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
              {periodOptions.map((p) => (
                <button key={p.key} type="button" onClick={() => setPeriod(p.key)} aria-pressed={period === p.key} className={chip(period === p.key, 'primary')}>
                  {p.label}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar cliente, produto ou referência…"
                className="h-10 w-full rounded-xl border border-input bg-card pl-10 pr-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
              {(
                [
                  { key: 'todas', label: 'Todas' },
                  { key: 'pagas', label: 'Pagas' },
                  { key: 'fiado', label: 'Fiado' },
                ] as const
              ).map((s) => (
                <button key={s.key} type="button" onClick={() => setStatus(s.key)} aria-pressed={status === s.key} className={chip(status === s.key)}>
                  {s.label}
                  <span className="ml-1 opacity-75">{statusCounts[s.key]}</span>
                </button>
              ))}
              <span className="mx-1 w-px shrink-0 bg-border" />
              {['todos', ...METHODS].map((m) => (
                <button key={m} type="button" onClick={() => setMethod(m)} aria-pressed={method === m} className={chip(method === m)}>
                  {m === 'todos' ? 'Toda forma' : m}
                </button>
              ))}
            </div>
          </div>

          {/* Resumo do que está filtrado */}
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <div className="rounded-xl bg-primary/5 p-3">
              <span className="block text-[10px] font-extrabold uppercase tracking-wider text-primary">Vendido</span>
              <span className="whitespace-nowrap font-heading text-lg font-extrabold tabular-nums">{money(totals.value)}</span>
              <span className="block truncate text-[11px] font-semibold text-muted-foreground">{spec?.title ?? '…'}</span>
            </div>
            <div className="rounded-xl bg-muted p-3">
              <span className="block text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Vendas</span>
              <span className="font-heading text-lg font-extrabold tabular-nums">{totals.count}</span>
              <span className="block text-[11px] font-semibold text-muted-foreground">ticket {money(totals.ticket)}</span>
            </div>
            <button type="button" onClick={() => setStatus('fiado')} className="rounded-xl bg-amber-500/10 p-3 text-left cursor-pointer">
              <span className="block text-[10px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">A receber</span>
              <span className="whitespace-nowrap font-heading text-lg font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                {money(totals.remaining)}
              </span>
              <span className="block text-[11px] font-semibold text-muted-foreground">
                {totals.pendingCount} {totals.pendingCount === 1 ? 'fiado' : 'fiados'}
              </span>
            </button>
            <div className="rounded-xl bg-muted p-3">
              <span className="block text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Peças</span>
              <span className="font-heading text-lg font-extrabold tabular-nums">{totals.pieces}</span>
              <span className="block text-[11px] font-semibold text-muted-foreground">vendidas</span>
            </div>
          </div>

          {/* Lista + detalhe */}
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex min-w-0 flex-col gap-2">
              {!now ? (
                <div className="rounded-2xl border border-border p-8 text-center text-sm text-muted-foreground">Carregando vendas…</div>
              ) : filtered.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                  Nenhuma venda com esses filtros.
                </div>
              ) : (
                visible.map((g) => {
                  const dayKey = fmtDayKey.format(g.createdAt)
                  const showDay = dayKey !== lastDay
                  lastDay = dayKey
                  const isSelected = selectedKey === g.key
                  return (
                    <div key={g.key} className="flex flex-col gap-2">
                      {showDay && (
                        <p className="mt-2 px-1 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground first:mt-0">
                          {fmtDay.format(g.createdAt)}
                        </p>
                      )}
                      <div
                        className={`rounded-2xl border bg-card shadow-sm transition-colors ${
                          isSelected ? 'border-primary ring-1 ring-primary/30' : 'border-border'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedKey(isSelected ? null : g.key)
                            setConfirmUndo(null)
                          }}
                          aria-expanded={isSelected}
                          className="flex w-full items-center gap-3 p-3.5 text-left cursor-pointer"
                        >
                          <span className="w-11 shrink-0 text-xs font-bold tabular-nums text-muted-foreground">
                            {fmtTime.format(g.createdAt)}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-extrabold">{g.customerName || 'Venda no balcão'}</span>
                            <span className="block truncate text-[11px] text-muted-foreground">{g.description}</span>
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="block whitespace-nowrap font-heading text-sm font-extrabold tabular-nums">{money(g.total)}</span>
                            {g.pending ? (
                              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-extrabold text-amber-700 dark:text-amber-400">
                                Fiado · falta {money(g.remaining)}
                              </span>
                            ) : (
                              <span className="text-[11px] font-semibold text-muted-foreground">{g.method}</span>
                            )}
                          </span>
                          <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform lg:hidden ${isSelected ? 'rotate-180' : ''}`} />
                        </button>
                        {isSelected && (
                          <div className="px-3.5 pb-3.5 lg:hidden">
                            {renderDetail(g, true)}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
              {filtered.length > limit && (
                <button
                  type="button"
                  onClick={() => setLimit((l) => l + PAGE_SIZE)}
                  className="mx-auto mt-1 h-10 rounded-xl border border-border bg-card px-5 text-sm font-bold cursor-pointer hover:bg-muted/50"
                >
                  Mostrar mais ({filtered.length - limit})
                </button>
              )}
            </div>

            {/* Detalhe ao lado (PC) */}
            <aside className="sticky top-5 hidden rounded-2xl border border-border bg-card p-4 shadow-sm lg:block">
              {selected ? (
                renderDetail(selected)
              ) : (
                <div className="flex flex-col items-center gap-2 py-10 text-center">
                  <Receipt className="h-8 w-8 text-muted-foreground/50" />
                  <p className="text-sm font-bold">Escolha uma venda</p>
                  <p className="text-xs text-muted-foreground">Os itens, o pagamento e as ações aparecem aqui.</p>
                </div>
              )}
            </aside>
          </div>
        </>
      ) : tab === 'vales' ? (
        /* Vales-troca */
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand-purple/20 bg-accent p-4">
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-brand-purple">A loja deve em vales</p>
              <p className="whitespace-nowrap font-heading text-2xl font-extrabold tabular-nums text-brand-purple">{money(openCreditsTotal)}</p>
              <p className="text-[11px] font-semibold text-muted-foreground">
                {openCredits.length} {openCredits.length === 1 ? 'vale em aberto' : 'vales em aberto'} · vales nascem das trocas
              </p>
            </div>
          </div>
          {credits.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              Nenhum vale ainda. Na troca, escolha &quot;Vale-troca&quot; quando a loja devolver valor.
            </div>
          ) : (
            <div className="grid items-start gap-3 lg:grid-cols-2">
              {credits.map((c) => {
                const open = c.status === 'ativo' && c.balance > 0
                const expired = c.expiresAt ? new Date(c.expiresAt).getTime() < Date.now() : false
                return (
                  <div key={c.id} className={`flex flex-col gap-3 rounded-2xl border bg-card p-3.5 shadow-sm ${open ? 'border-border' : 'border-border opacity-60'}`}>
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-brand-purple">
                        <Ticket className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-extrabold">{c.customerName}</span>
                        <span className={`block truncate text-[11px] ${open && expired ? 'font-bold text-destructive' : 'text-muted-foreground'}`}>
                          {c.code} ·{' '}
                          {!open
                            ? 'usado'
                            : expired
                              ? `vencido em ${c.expiresAt ? fmtDate.format(new Date(c.expiresAt)) : ''}`
                              : `vale até ${c.expiresAt ? fmtDate.format(new Date(c.expiresAt)) : '—'}`}
                          {c.balance < c.amount && open ? ` · de ${money(c.amount)}` : ''}
                        </span>
                      </span>
                      <span className="shrink-0 whitespace-nowrap font-heading text-sm font-extrabold tabular-nums text-brand-purple">
                        {money(open ? c.balance : c.amount)}
                      </span>
                    </div>
                    {open && phoneLine(c.customerName)}
                    {open && (
                      <div className="grid grid-cols-3 gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const blob = await generateCreditPDF({
                                code: c.code,
                                customerName: c.customerName,
                                balance: c.balance,
                                amount: c.amount,
                                expiresAt: c.expiresAt,
                                createdAt: c.createdAt,
                              })
                              downloadBlob(blob, creditFileName(c.code))
                            } catch {
                              toast.error('Não foi possível gerar o PDF do vale.')
                            }
                          }}
                          className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border text-xs font-bold cursor-pointer hover:bg-muted/50"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => shareCredit(c)}
                          className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 text-xs font-bold text-emerald-600 cursor-pointer hover:bg-emerald-500/10 dark:text-emerald-400"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                          Enviar
                        </button>
                        <button
                          type="button"
                          onClick={() => router.push(`${APP_ROUTES.vender}?vale=${c.id}`)}
                          className="h-9 rounded-xl bg-brand-purple text-xs font-extrabold text-brand-purple-foreground cursor-pointer"
                        >
                          Usar numa venda
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        /* Fiados por cliente */
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4">
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">Em aberto</p>
              <p className="whitespace-nowrap font-heading text-2xl font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                {money(fiadosSummary.total)}
              </p>
              <p className="text-[11px] font-semibold text-muted-foreground">
                {fiadoClients.length} {fiadoClients.length === 1 ? 'cliente' : 'clientes'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                generateFiadosPDF(fiadosSummary)
                toast.success('Lista de cobrança gerada!')
              }}
              className="flex h-9 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-bold cursor-pointer hover:bg-muted/50"
            >
              <FileText className="h-4 w-4" />
              Lista de cobrança (PDF)
            </button>
          </div>

          {fiadoClients.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              Nenhum fiado em aberto. 🎉
            </div>
          ) : (
            <div className="grid items-start gap-3 lg:grid-cols-2">
              {fiadoClients.map((c) => {
                const isOpen = openClient === c.name
                return (
                  <div key={c.name} className="rounded-2xl border border-border bg-card shadow-sm">
                    <div className="flex items-center gap-3 p-3.5">
                      <button
                        type="button"
                        onClick={() => setOpenClient(isOpen ? null : c.name)}
                        aria-expanded={isOpen}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer"
                      >
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-heading text-sm font-extrabold text-amber-700 dark:text-amber-400">
                          {c.name.charAt(0).toUpperCase()}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-extrabold">{c.name}</span>
                          <span className="block truncate text-[11px] text-muted-foreground">
                            {c.groups.length} {c.groups.length === 1 ? 'compra' : 'compras'} · desde {fmtDate.format(c.since)}
                          </span>
                        </span>
                        <span className="shrink-0 whitespace-nowrap font-heading text-sm font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                          {money(c.remaining)}
                        </span>
                        <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                      </button>
                    </div>
                    <div className="-mt-1 flex px-3.5 pb-2">{phoneLine(c.name)}</div>
                    <div className="flex gap-2 px-3.5 pb-3.5">
                      <button
                        type="button"
                        onClick={() => chargeClient(c)}
                        className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 text-xs font-bold text-emerald-600 cursor-pointer hover:bg-emerald-500/10 dark:text-emerald-400"
                      >
                        <Share2 className="h-3.5 w-3.5" />
                        Cobrar no WhatsApp
                      </button>
                      {c.groups.length === 1 && (
                        <button
                          type="button"
                          onClick={() => openReceive(c.groups[0])}
                          className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-500 text-xs font-extrabold text-white cursor-pointer hover:bg-amber-600"
                        >
                          <Wallet className="h-3.5 w-3.5" />
                          Receber
                        </button>
                      )}
                    </div>
                    {isOpen && (
                      <ul className="flex flex-col divide-y divide-border border-t border-border">
                        {c.groups.map((g) => (
                          <li key={g.key} className="flex items-center gap-3 px-3.5 py-2.5">
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-bold">{g.description}</span>
                              <span className="block text-[11px] text-muted-foreground">
                                {fmtDate.format(g.createdAt)} · total {money(g.total)}
                                {g.paid > 0 ? ` · pago ${money(g.paid)}` : ''}
                              </span>
                            </span>
                            <span className="shrink-0 whitespace-nowrap text-xs font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                              {money(g.remaining)}
                            </span>
                            <button
                              type="button"
                              onClick={() => openReceive(g)}
                              className="h-8 shrink-0 rounded-lg bg-amber-500 px-2.5 text-xs font-extrabold text-white cursor-pointer hover:bg-amber-600"
                            >
                              Receber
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
        </div>
      )}

      <ReceivePaymentDialog
        target={receiveTarget}
        onOpenChange={(o) => {
          if (!o) setReceiveTarget(null)
        }}
        onConfirm={handleReceive}
      />
      <ReceiptShareDialog
        data={receiptData}
        phone={phoneOf(receiptData?.customerName)}
        onOpenChange={(o) => {
          if (!o) setReceiptData(null)
        }}
      />
      <EditSaleDialog
        open={editSale !== null}
        onOpenChange={(o) => {
          if (!o) setEditSale(null)
        }}
        sale={editSale}
        products={products}
        onUpdateSale={handleUpdateSale}
      />
    </div>
  )
}
