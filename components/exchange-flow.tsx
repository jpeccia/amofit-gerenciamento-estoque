'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Check, CheckCircle2, Clock, Minus, Plus, Repeat, Search, Share2, Ticket, Trash2 } from 'lucide-react'
import { formatBRL, type Movement, type Product } from '@/lib/constants'
import { groupByModel, modelKey } from '@/lib/product-models'
import { registerExchange, type ExchangeResult, type ExchangeSettle } from '@/app/actions/exchanges'
import { APP_ROUTES } from '@/components/app-shell'
import { normalizeName } from '@/lib/customers'
import { creditFileName, creditMessage, downloadBlob, generateCreditPDF, shareReceipt } from '@/components/receipt-generator'

const TZ = 'America/Sao_Paulo'
const fmtDate = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' })
const EXCHANGE_DAYS = 30

type Step = 'pecas' | 'acao' | 'tamanho' | 'outra' | 'resumo' | 'pronto'
type Acao = 'tamanho' | 'outra' | 'devolver'

interface Pick {
  qty: number
  condition: 'ok' | 'defeito'
}

const cents = (v: string | number | null | undefined) => Math.round(Number(v || 0) * 100)

function Header({ title, sub, onBack }: { title: string; sub?: string; onBack?: () => void }) {
  return (
    <div className="flex items-center gap-2.5">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-border text-muted-foreground cursor-pointer"
          aria-label="Voltar"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
      )}
      <div>
        <h1 className="font-heading text-xl font-extrabold">{title}</h1>
        {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
      </div>
    </div>
  )
}

/**
 * Troca ou devolução a partir de uma venda (conceito "Pela venda" + vale-troca):
 * o que voltou → o que ela quer → resumo com a diferença → pronto (e o vale, se houver).
 */
export function ExchangeFlow({
  saleRows,
  products,
  phones = {},
}: {
  saleRows: Movement[]
  products: Product[]
  /** WhatsApp das clientes: nome normalizado → número. */
  phones?: Record<string, string>
}) {
  const router = useRouter()
  const first = saleRows[0]
  const createdAt = new Date(first.createdAt)
  const days = Math.floor((Date.now() - createdAt.getTime()) / 86400000)
  const pending = saleRows.some((r) => r.paymentStatus === 'pending')

  const [step, setStep] = useState<Step>('pecas')
  const [acao, setAcao] = useState<Acao>('tamanho')
  const [picks, setPicks] = useState<Record<number, Pick>>(() =>
    saleRows.length === 1 ? { [first.id]: { qty: 1, condition: 'ok' } } : {}
  )
  // Outro tamanho: linha devolvida → produto (tamanho) escolhido
  const [sizeSwap, setSizeSwap] = useState<Record<number, number>>({})
  // Outra peça: produto → quantidade
  const [taken, setTaken] = useState<Record<number, number>>({})
  const [search, setSearch] = useState('')
  const [settle, setSettle] = useState<ExchangeSettle | null>(null)
  const [customer, setCustomer] = useState(first.customerName || '')
  const [valeDays, setValeDays] = useState(90)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ExchangeResult['data'] | null>(null)
  // PDF do vale já pronto antes do toque (o celular exige o arquivo na hora de compartilhar)
  const [valeBlob, setValeBlob] = useState<Blob | null>(null)
  useEffect(() => {
    const c = result?.credit
    if (!c) return
    generateCreditPDF({ code: c.code, customerName: c.customerName, balance: c.amount, expiresAt: c.expiresAt, createdAt: new Date() })
      .then(setValeBlob)
      .catch(() => {})
  }, [result])

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const picked = saleRows.filter((r) => picks[r.id])

  // Valor de cada peça que voltou, como o servidor calcula (proporcional ao total da linha)
  const returnedLines = picked.map((r) => {
    const p = picks[r.id]
    const rowCents = cents(r.total)
    const value = p.qty === r.quantity ? rowCents : Math.round((rowCents * p.qty) / r.quantity)
    return { row: r, qty: p.qty, condition: p.condition, valueCents: value }
  })
  const returnedCents = returnedLines.reduce((s, l) => s + l.valueCents, 0)

  const newItems = useMemo(() => {
    if (acao === 'devolver') return []
    if (acao === 'tamanho') {
      return returnedLines
        .filter((l) => sizeSwap[l.row.id])
        .map((l) => ({ productId: sizeSwap[l.row.id], quantity: l.qty, color: l.row.color }))
    }
    return Object.entries(taken)
      .filter(([, q]) => q > 0)
      .map(([id, q]) => ({ productId: Number(id), quantity: q, color: null as string | null }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acao, taken, sizeSwap, picks])

  const takenCents = newItems.reduce((s, n) => s + cents(byId.get(n.productId)?.price) * n.quantity, 0)
  const diffCents = takenCents - returnedCents
  const oldPaidCents = saleRows.reduce((s, r) => s + cents(r.amountPaid), 0)
  const oldTotalCents = saleRows.reduce((s, r) => s + cents(r.total), 0)
  const newTotalCents = oldTotalCents - returnedCents + takenCents

  // Opções de acerto, iguais às regras do servidor
  let settleOptions: ExchangeSettle[] = []
  let balanceLabel = ''
  let balanceCents = 0
  let tone: 'teal' | 'amber' | 'green' = 'green'
  if (!pending) {
    if (diffCents > 0) {
      settleOptions = ['Pix', 'Cartão', 'Dinheiro', 'Fiado']
      balanceLabel = 'Cliente paga'
      balanceCents = diffCents
      tone = 'teal'
    } else if (diffCents < 0) {
      settleOptions = ['Vale-troca', 'Pix', 'Dinheiro']
      balanceLabel = 'Loja devolve'
      balanceCents = -diffCents
      tone = 'amber'
    } else {
      balanceLabel = 'Troca sem diferença'
    }
  } else {
    const newPaid = Math.min(oldPaidCents, newTotalCents)
    const excess = oldPaidCents - newPaid
    if (excess > 0) {
      settleOptions = ['Vale-troca', 'Pix', 'Dinheiro']
      balanceLabel = 'Loja devolve'
      balanceCents = excess
      tone = 'amber'
    } else {
      balanceLabel = 'Fiado: ela passa a dever'
      balanceCents = Math.max(0, newTotalCents - newPaid)
      tone = 'teal'
    }
  }
  const effectiveSettle = settleOptions.length === 0 ? null : settle && settleOptions.includes(settle) ? settle : settleOptions[0]
  const needsName = effectiveSettle === 'Vale-troca' || effectiveSettle === 'Fiado'

  const models = useMemo(() => groupByModel(products, new Map()), [products])
  const modelOf = (name: string) => models.find((m) => m.key === modelKey(name))

  function setPick(id: number, value: Pick | null) {
    setPicks((prev) => {
      const next = { ...prev }
      if (value) next[id] = value
      else delete next[id]
      return next
    })
  }

  async function confirm() {
    if (needsName && !customer.trim()) return toast.error('Informe o nome da cliente.')
    setBusy(true)
    try {
      const res = await registerExchange({
        saleId: first.id,
        returned: returnedLines.map((l) => ({ saleId: l.row.id, quantity: l.qty, condition: l.condition })),
        newItems,
        settle: effectiveSettle,
        customerName: customer.trim() || null,
        valeDays,
      })
      if (!res.success || !res.data) {
        toast.error(res.error || 'Não foi possível registrar a troca.')
        return
      }
      setResult(res.data)
      setStep('pronto')
      router.refresh()
    } catch {
      toast.error('Não foi possível registrar a troca.')
    } finally {
      setBusy(false)
    }
  }

  const voucher = result?.credit
    ? {
        code: result.credit.code,
        customerName: result.credit.customerName,
        balance: result.credit.amount,
        expiresAt: result.credit.expiresAt,
        createdAt: new Date(),
      }
    : null

  /** Envia o vale em PDF (no celular abre o compartilhar com o arquivo; senão baixa e abre o WhatsApp). */
  async function shareVale() {
    if (!voucher) return
    try {
      const blob = valeBlob || (await generateCreditPDF(voucher))
      const r = await shareReceipt(blob, creditFileName(voucher.code), creditMessage(voucher), phones[normalizeName(voucher.customerName)] || null)
      if (r === 'fallback') toast.info('PDF do vale baixado. Anexe na conversa do WhatsApp que abriu.')
    } catch {
      toast.error('Não foi possível enviar o vale.')
    }
  }

  async function downloadVale() {
    if (!voucher) return
    try {
      const blob = valeBlob || (await generateCreditPDF(voucher))
      downloadBlob(blob, creditFileName(voucher.code))
    } catch {
      toast.error('Não foi possível gerar o PDF do vale.')
    }
  }

  const toneClass =
    tone === 'teal'
      ? 'bg-primary/10 text-cyan-800 dark:text-primary'
      : tone === 'amber'
        ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
        : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'

  const continueBar = (label: string, onClick: () => void, disabled = false) => (
    <div
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-4 pt-3 backdrop-blur lg:static lg:border-0 lg:bg-transparent lg:p-0"
      style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom, 0px))' }}
    >
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className="h-14 w-full rounded-xl bg-brand-purple text-base font-extrabold text-brand-purple-foreground cursor-pointer disabled:opacity-40 lg:max-w-sm"
      >
        {label}
      </button>
    </div>
  )

  const saleTitle = `${first.customerName || 'Venda no balcão'} · ${fmtDate.format(createdAt)}`

  // ---- 1 · O que voltou -------------------------------------------------------
  if (step === 'pecas') {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-4">
        <Header title="O que voltou?" sub={`Troca · ${saleTitle} · passo 1 de 3`} onBack={() => router.push(APP_ROUTES.vendas)} />
        <div
          className={`flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-bold ${
            days <= EXCHANGE_DAYS ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
          }`}
        >
          <Clock className="h-4 w-4" />
          {days === 0 ? 'Comprada hoje' : `Comprada há ${days} ${days === 1 ? 'dia' : 'dias'}`}
          {days <= EXCHANGE_DAYS ? ` · dentro dos ${EXCHANGE_DAYS} dias de troca` : ` · passou dos ${EXCHANGE_DAYS} dias (você decide)`}
        </div>

        {saleRows.map((r) => {
          const p = picks[r.id]
          return (
            <div key={r.id} className={`flex flex-col gap-3 rounded-2xl border-2 bg-card p-3.5 ${p ? 'border-brand-purple' : 'border-border'}`}>
              <button
                type="button"
                onClick={() => setPick(r.id, p ? null : { qty: 1, condition: 'ok' })}
                aria-pressed={!!p}
                className="flex min-h-11 items-center gap-3 text-left cursor-pointer"
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border-2 ${
                    p ? 'border-brand-purple bg-brand-purple text-white' : 'border-border'
                  }`}
                >
                  {p && <Check className="h-4 w-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-bold">
                    {r.quantity}x {r.productName}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Tam. {r.size}
                    {r.color ? ` · ${r.color}` : ''} · {formatBRL(Number(r.total))}
                  </span>
                </span>
              </button>
              {p && (
                <div className="flex flex-wrap items-center gap-2">
                  {r.quantity > 1 && (
                    <div className="flex items-center gap-1 rounded-xl border border-border p-0.5">
                      <button
                        type="button"
                        onClick={() => setPick(r.id, { ...p, qty: Math.max(1, p.qty - 1) })}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted cursor-pointer"
                        aria-label="Menos uma"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <span className="w-14 text-center text-sm font-extrabold">
                        {p.qty} de {r.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPick(r.id, { ...p, qty: Math.min(r.quantity, p.qty + 1) })}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted cursor-pointer"
                        aria-label="Mais uma"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                  <div className="grid flex-1 grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPick(r.id, { ...p, condition: 'ok' })}
                      aria-pressed={p.condition === 'ok'}
                      className={`h-10 rounded-xl border text-xs font-bold cursor-pointer ${
                        p.condition === 'ok' ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'border-border text-muted-foreground'
                      }`}
                    >
                      Volta pra arara
                    </button>
                    <button
                      type="button"
                      onClick={() => setPick(r.id, { ...p, condition: 'defeito' })}
                      aria-pressed={p.condition === 'defeito'}
                      className={`h-10 rounded-xl border text-xs font-bold cursor-pointer ${
                        p.condition === 'defeito' ? 'border-destructive bg-destructive/10 text-destructive' : 'border-border text-muted-foreground'
                      }`}
                    >
                      Com defeito
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
        <p className="text-xs text-muted-foreground">Peça com defeito não volta para o estoque à venda.</p>
        <div className="h-20 lg:hidden" />
        {continueBar(`Continuar · ${formatBRL(returnedCents / 100)}`, () => setStep('acao'), picked.length === 0)}
      </div>
    )
  }

  // ---- 2 · O que ela quer --------------------------------------------------------
  if (step === 'acao') {
    const canSize = returnedLines.some((l) => (modelOf(l.row.productName)?.items.length || 0) > 1)
    const option = (key: Acao, title: string, sub: string, badge: React.ReactNode, disabled = false) => (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setAcao(key)
          setSettle(null)
          setStep(key === 'devolver' ? 'resumo' : key)
        }}
        className="flex items-center gap-4 rounded-2xl border border-border bg-card p-4 text-left shadow-sm cursor-pointer hover:border-primary/50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl">{badge}</span>
        <span>
          <span className="block font-heading text-base font-extrabold">{title}</span>
          <span className="block text-sm text-muted-foreground">{sub}</span>
        </span>
      </button>
    )
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-3">
        <Header title="O que ela quer?" sub={`Troca · ${saleTitle} · passo 2 de 3`} onBack={() => setStep('pecas')} />
        <p className="text-sm text-muted-foreground">
          Voltou: {returnedLines.map((l) => `${l.qty}x ${l.row.productName} ${l.row.size}`).join(', ')}
        </p>
        {option(
          'tamanho',
          'Outro tamanho',
          canSize ? 'Mesmo modelo, troca só o tamanho' : 'Esse modelo não tem outro tamanho cadastrado',
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 font-heading text-sm font-extrabold text-cyan-800 dark:text-primary">M→G</span>,
          !canSize
        )}
        {option(
          'outra',
          'Outra peça',
          'Ela paga ou recebe a diferença',
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent text-brand-purple">
            <Repeat className="h-5 w-5" />
          </span>
        )}
        {option(
          'devolver',
          'Devolver',
          pending ? 'Abate do que ela deve no fiado' : 'Vale-troca ou dinheiro de volta',
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 font-heading text-base font-extrabold text-amber-800 dark:text-amber-300">R$</span>
        )}
      </div>
    )
  }

  // ---- 2b · Outro tamanho -----------------------------------------------------------
  if (step === 'tamanho') {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-4">
        <Header title="Qual tamanho ela vai levar?" sub="Outro tamanho · em estoque agora" onBack={() => setStep('acao')} />
        {returnedLines.map((l) => {
          const model = modelOf(l.row.productName)
          return (
            <div key={l.row.id} className="flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-3.5">
              <p className="text-sm font-bold">
                {l.qty}x {l.row.productName} <span className="font-normal text-muted-foreground">· voltou o {l.row.size}</span>
              </p>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(3.6rem,1fr))] gap-1.5">
                {(model?.items || []).map((p) => {
                  const current = p.id === l.row.productId
                  const off = current || p.quantity < l.qty
                  const on = sizeSwap[l.row.id] === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={off}
                      onClick={() => setSizeSwap((prev) => ({ ...prev, [l.row.id]: p.id }))}
                      aria-pressed={on}
                      className={`flex h-14 flex-col items-center justify-center rounded-xl border-2 leading-tight cursor-pointer disabled:cursor-not-allowed ${
                        on ? 'border-brand-purple bg-accent' : off ? 'border-border bg-muted text-muted-foreground/60' : 'border-border bg-background'
                      }`}
                    >
                      <span className="text-sm font-extrabold">{p.size}</span>
                      <span className="text-[10px] font-semibold">{current ? 'atual' : p.quantity === 0 ? 'esgotado' : `${p.quantity} pç`}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
        <div className="h-20 lg:hidden" />
        {continueBar('Ver resumo', () => setStep('resumo'), newItems.length === 0)}
      </div>
    )
  }

  // ---- 2c · Outra peça -----------------------------------------------------------------
  if (step === 'outra') {
    const term = search.trim().toLowerCase()
    const list = models
      .filter((m) => m.totalQty > 0)
      .filter((m) => !term || m.name.toLowerCase().includes(term) || m.refs.some((r) => r.toLowerCase().includes(term)))
      .slice(0, 30)
    const chosen = Object.entries(taken).filter(([, q]) => q > 0)
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <Header title="O que ela vai levar?" sub="Outra peça · toque no tamanho" onBack={() => setStep('acao')} />
        {chosen.length > 0 && (
          <div className="flex flex-col gap-2 rounded-2xl border border-primary/30 bg-primary/5 p-3">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-cyan-800 dark:text-primary">Levou</span>
            {chosen.map(([id, q]) => {
              const p = byId.get(Number(id))
              if (!p) return null
              return (
                <div key={id} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-bold">
                    {q}x {p.name} {p.size}
                  </span>
                  <span className="font-bold tabular-nums">{formatBRL(Number(p.price) * q)}</span>
                  <button
                    type="button"
                    onClick={() => setTaken((prev) => ({ ...prev, [id]: 0 }))}
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-destructive cursor-pointer"
                    aria-label={`Tirar ${p.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              )
            })}
          </div>
        )}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar modelo ou referência…"
            aria-label="Buscar peça"
            className="h-11 w-full rounded-xl border border-input bg-card pl-10 pr-4 text-sm"
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {list.map((m) => (
            <div key={m.key} className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-3">
              <div className="flex justify-between gap-2 text-sm">
                <span className="truncate font-extrabold">{m.name}</span>
                <span className="font-bold text-brand-purple">{formatBRL(m.minPrice)}</span>
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(3.2rem,1fr))] gap-1.5">
                {m.items.map((p) => {
                  const q = taken[p.id] || 0
                  const off = p.quantity - q <= 0
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={off}
                      onClick={() => setTaken((prev) => ({ ...prev, [p.id]: (prev[p.id] || 0) + 1 }))}
                      className={`flex h-12 flex-col items-center justify-center rounded-lg border leading-tight cursor-pointer disabled:cursor-not-allowed ${
                        q > 0 ? 'border-brand-purple bg-accent' : off ? 'border-border bg-muted text-muted-foreground/60' : 'border-border bg-background'
                      }`}
                    >
                      <span className="text-sm font-extrabold">{p.size}</span>
                      <span className="text-[10px] font-semibold">{p.quantity === 0 ? 'esgotado' : `${p.quantity - q} pç`}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="h-20 lg:hidden" />
        {continueBar(`Ver resumo · ${formatBRL(takenCents / 100)}`, () => setStep('resumo'), newItems.length === 0)}
      </div>
    )
  }

  // ---- 3 · Resumo -----------------------------------------------------------------------
  if (step === 'resumo') {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-3">
        <Header
          title="Confira antes de confirmar"
          sub={`Troca · ${saleTitle} · passo 3 de 3`}
          onBack={() => setStep(acao === 'devolver' ? 'acao' : acao)}
        />
        <div className="flex flex-col gap-1.5 rounded-2xl border border-border bg-card p-4">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">Voltou</span>
          {returnedLines.map((l) => (
            <div key={l.row.id} className="flex justify-between gap-2 text-sm">
              <span>
                <strong>
                  {l.qty}x {l.row.productName}
                </strong>{' '}
                {l.row.size} · {l.condition === 'ok' ? 'volta pra arara' : 'com defeito'}
              </span>
              <span className="font-bold tabular-nums">{formatBRL(l.valueCents / 100)}</span>
            </div>
          ))}
        </div>
        {newItems.length > 0 && (
          <div className="flex flex-col gap-1.5 rounded-2xl border border-border bg-card p-4">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">Levou</span>
            {newItems.map((n) => {
              const p = byId.get(n.productId)
              return (
                <div key={n.productId} className="flex justify-between gap-2 text-sm">
                  <span>
                    <strong>
                      {n.quantity}x {p?.name}
                    </strong>{' '}
                    {p?.size}
                  </span>
                  <span className="font-bold tabular-nums">{formatBRL((cents(p?.price) * n.quantity) / 100)}</span>
                </div>
              )
            })}
          </div>
        )}

        <div className={`flex flex-col gap-0.5 rounded-2xl p-4 ${toneClass}`}>
          <span className="text-[11px] font-extrabold uppercase tracking-wider">{balanceLabel}</span>
          <span className="font-heading text-3xl font-black tabular-nums">{formatBRL(balanceCents / 100)}</span>
          {pending && <span className="text-xs text-foreground/70">Venda fiada: a devolução abate do que ela deve.</span>}
        </div>

        {settleOptions.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-xs font-bold text-muted-foreground">{balanceLabel === 'Cliente paga' ? 'Como ela vai pagar?' : 'Como devolver?'}</span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {settleOptions.map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => setSettle(o)}
                  aria-pressed={effectiveSettle === o}
                  className={`h-12 rounded-xl border-2 text-sm font-extrabold cursor-pointer ${
                    effectiveSettle === o ? 'border-brand-purple bg-accent text-brand-purple' : 'border-border bg-card'
                  }`}
                >
                  {o}
                </button>
              ))}
            </div>
          </div>
        )}

        {effectiveSettle === 'Vale-troca' && (
          <div className="flex flex-col gap-2">
            <span className="text-xs font-bold text-muted-foreground">Validade do vale</span>
            <div className="grid grid-cols-3 gap-2">
              {[60, 90, 180].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setValeDays(d)}
                  aria-pressed={valeDays === d}
                  className={`h-11 rounded-xl border-2 text-sm font-bold cursor-pointer ${valeDays === d ? 'border-brand-purple bg-accent' : 'border-border bg-card'}`}
                >
                  {d} dias
                </button>
              ))}
            </div>
          </div>
        )}

        {(needsName || !first.customerName) && (
          <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">
            Nome da cliente {needsName ? '(obrigatório: o vale/fiado fica no nome dela)' : '(opcional)'}
            <input
              value={customer}
              onChange={(e) => setCustomer(e.target.value)}
              placeholder="Ex.: Ana Souza"
              className="h-11 rounded-xl border border-input bg-card px-3 text-sm font-normal text-foreground"
            />
          </label>
        )}

        <div className="h-20 lg:hidden" />
        {continueBar(busy ? 'Registrando…' : acao === 'devolver' ? 'Confirmar devolução' : 'Confirmar troca', confirm, busy)}
      </div>
    )
  }

  // ---- Pronto -------------------------------------------------------------------------------
  const r = result
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-4 py-4 text-center">
      <CheckCircle2 className="h-16 w-16 text-emerald-500" />
      <h1 className="font-heading text-2xl font-extrabold">{acao === 'devolver' ? 'Devolução registrada' : 'Troca registrada'}</h1>
      {r && (
        <div className="flex w-full flex-col gap-2 rounded-2xl border border-border bg-card p-4 text-left text-sm">
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Voltou</span>
            <strong>{formatBRL(r.returnedValue)}</strong>
          </div>
          {r.takenValue > 0 && (
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Levou</span>
              <strong>{formatBRL(r.takenValue)}</strong>
            </div>
          )}
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Caixa</span>
            <strong>
              {r.cashDelta > 0
                ? `+ ${formatBRL(r.cashDelta)} no ${r.settle}`
                : r.cashDelta < 0
                  ? `− ${formatBRL(-r.cashDelta)} no ${r.settle}`
                  : 'sem movimento'}
            </strong>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Venda</span>
            <strong>{r.status === 'pending' ? 'segue no fiado' : 'paga'}</strong>
          </div>
        </div>
      )}
      {r?.credit && (
        <div className="flex w-full flex-col gap-3 rounded-2xl bg-brand-purple p-5 text-left text-brand-purple-foreground">
          <div className="flex items-center justify-between">
            <span className="font-heading text-lg font-extrabold tracking-wide">AMÔFIT</span>
            <span className="flex items-center gap-1 rounded-lg bg-white/15 px-2 py-1 text-[11px] font-extrabold uppercase tracking-wider">
              <Ticket className="h-3.5 w-3.5" />
              Vale-troca
            </span>
          </div>
          <div>
            <p className="text-sm opacity-85">{r.credit.customerName}</p>
            <p className="font-heading text-4xl font-black tabular-nums">{formatBRL(r.credit.amount)}</p>
          </div>
          <div className="flex justify-between border-t border-dashed border-white/40 pt-3 text-sm">
            <span>
              <span className="block opacity-80">Código</span>
              <strong className="text-base tracking-widest">{r.credit.code}</strong>
            </span>
            <span className="text-right">
              <span className="block opacity-80">Válido até</span>
              <strong className="text-base">{r.credit.expiresAt ? fmtDate.format(new Date(r.credit.expiresAt)) : '—'}</strong>
            </span>
          </div>
        </div>
      )}
      <div className="grid w-full gap-2">
        {r?.credit && (
          <>
            <button
              type="button"
              onClick={shareVale}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-emerald-600 font-bold text-white cursor-pointer"
            >
              <Share2 className="h-4 w-4" />
              Enviar vale (PDF)
            </button>
            <button
              type="button"
              onClick={downloadVale}
              className="h-12 rounded-xl border border-border bg-card font-bold cursor-pointer"
            >
              Baixar PDF do vale
            </button>
            <button
              type="button"
              onClick={() => router.push(`${APP_ROUTES.vender}?vale=${r.credit!.id}`)}
              className="h-12 rounded-xl border border-brand-purple/40 bg-accent font-bold text-brand-purple cursor-pointer"
            >
              Usar o vale agora
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => router.push(APP_ROUTES.vendas)}
          className="h-12 rounded-xl border border-border bg-card font-bold cursor-pointer"
        >
          Voltar para Vendas
        </button>
      </div>
    </div>
  )
}
