'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { formatBRL, type Movement } from '@/lib/constants'
import { formatWhatsAppDebtReminder } from '@/lib/pix-config'
import { normalizeName } from '@/lib/customers'
import { whatsappUrl } from '@/lib/phone'
import { ReceiptShareDialog } from '@/components/receipt-share-dialog'
import type { ReceiptData } from '@/components/receipt-generator'
import type { ReceiveTarget } from '@/components/receive-payment-dialog'
import { APP_ROUTES } from '@/components/app-shell'

const TZ = 'America/Sao_Paulo'
const fmtTime = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
const fmtDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const fmtDayLabel = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'short', day: '2-digit', month: '2-digit' })
const PAGE = 12

type Kind = 'venda' | 'fiado' | 'troca' | 'devolucao' | 'reposicao' | 'ajuste'
type Filter = 'tudo' | 'vendas' | 'fiado' | 'estoque'

const KIND: Record<Kind, { letter: string; label: string; badge: string; group: Filter }> = {
  venda: { letter: 'V', label: 'Venda', badge: 'bg-primary/15 text-cyan-800 dark:text-primary', group: 'vendas' },
  fiado: { letter: 'F', label: 'Fiado', badge: 'bg-amber-500/15 text-amber-800 dark:text-amber-300', group: 'fiado' },
  troca: { letter: 'T', label: 'Troca', badge: 'bg-accent text-brand-purple', group: 'vendas' },
  devolucao: { letter: 'D', label: 'Devolução', badge: 'bg-pink-500/15 text-pink-800 dark:text-pink-300', group: 'estoque' },
  reposicao: { letter: 'R', label: 'Reposição', badge: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300', group: 'estoque' },
  ajuste: { letter: 'A', label: 'Baixa', badge: 'bg-muted text-muted-foreground', group: 'estoque' },
}

interface Entry {
  key: string
  /** Linha usada nas ações (desfazer/receber). */
  id: number
  kind: Kind
  rows: Movement[]
  createdAt: Date
  dayKey: string
  title: string
  sub: string
  value: number | null
  tag: string
  customerName: string | null
  total: number
  paid: number
  method: string
  installments: number
}

function buildEntries(movements: Movement[]): Entry[] {
  const groups = new Map<string, Movement[]>()
  const singles: Movement[] = []
  for (const m of movements) {
    if (m.type === 'sale') {
      const k = m.saleGroupId || `single-${m.id}`
      groups.set(k, [...(groups.get(k) || []), m])
    } else {
      singles.push(m)
    }
  }
  const out: Entry[] = []
  for (const [key, rows] of groups) {
    const first = rows[0]
    const createdAt = new Date(first.createdAt)
    const total = rows.reduce((s, r) => s + Number(r.total), 0)
    const paid = rows.reduce((s, r) => s + Number(r.amountPaid || 0), 0)
    const pending = rows.some((r) => r.paymentStatus === 'pending')
    const pieces = rows.reduce((s, r) => s + r.quantity, 0)
    const who = first.customerName?.trim() || 'Balcão'
    const what = rows.length === 1 ? `${first.quantity > 1 ? `${first.quantity}x ` : ''}${first.productName} ${first.size}` : `${pieces} peças`
    const items = rows.map((r) => `${r.quantity}x ${r.productName} ${r.size}`).join(' + ')
    const inst = (first.installments || 1) > 1 ? ` em ${first.installments}x` : ''
    out.push({
      key,
      id: first.id,
      kind: pending ? 'fiado' : 'venda',
      rows,
      createdAt,
      dayKey: fmtDayKey.format(createdAt),
      title: `${who} · ${what}`,
      sub: pending ? `${rows.length > 1 ? `${items} · ` : ''}fiado${inst}` : `${rows.length > 1 ? `${items} · ` : ''}${first.paymentMethod}${inst}`,
      value: total,
      tag: pending ? 'FIADO' : first.paymentMethod.toUpperCase(),
      customerName: first.customerName?.trim() || null,
      total,
      paid,
      method: first.paymentMethod,
      installments: first.installments || 1,
    })
  }
  for (const m of singles) {
    const createdAt = new Date(m.createdAt)
    const isTroca = m.type === 'return' && (m.paymentMethod === 'Troca' || m.paymentMethod === 'Defeito')
    const kind: Kind = m.type === 'restock' ? 'reposicao' : m.type === 'adjustment' ? 'ajuste' : isTroca ? 'troca' : 'devolucao'
    const base = `${m.quantity}x ${m.productName} ${m.size}`
    const sub =
      kind === 'troca'
        ? m.paymentMethod === 'Defeito'
          ? 'voltou numa troca · com defeito'
          : 'voltou numa troca · de volta ao estoque'
        : kind === 'devolucao'
          ? 'voltou pra arara'
          : kind === 'reposicao'
            ? `+${m.quantity} no estoque`
            : `−${m.quantity} do estoque`
    out.push({
      key: `m-${m.id}`,
      id: m.id,
      kind,
      rows: [m],
      createdAt,
      dayKey: fmtDayKey.format(createdAt),
      title: `${kind === 'troca' && m.customerName ? `${m.customerName.trim()} · ` : ''}${base}`,
      sub,
      value: null,
      tag: kind === 'reposicao' || kind === 'devolucao' || (kind === 'troca' && m.paymentMethod !== 'Defeito') ? `+${m.quantity}` : kind === 'ajuste' ? `−${m.quantity}` : '',
      customerName: m.customerName?.trim() || null,
      total: 0,
      paid: 0,
      method: m.paymentMethod,
      installments: 1,
    })
  }
  return out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
}

/**
 * Lista única da home (conceito "Linha do tempo por dia"): tudo o que aconteceu, separado
 * por dia, com filtros. Tocar numa linha de hoje mostra as ações; dias anteriores ficam
 * só para consulta (o completo está em Vendas).
 */
export function HomeTimeline({
  movements,
  showValues,
  phones = {},
  onUndo,
  onReceive,
}: {
  movements: Movement[]
  showValues: boolean
  phones?: Record<string, string>
  onUndo: (movementId: number) => Promise<void>
  onReceive: (target: ReceiveTarget) => void
}) {
  const router = useRouter()
  const [filter, setFilter] = useState<Filter>('tudo')
  const [open, setOpen] = useState<string | null>(null)
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)

  const money = (v: number) => (showValues ? formatBRL(v) : 'R$ ••••')
  const entries = useMemo(() => buildEntries(movements), [movements])
  const todayKey = fmtDayKey.format(new Date())
  const yesterdayKey = fmtDayKey.format(new Date(Date.now() - 86400000))

  const visible = entries.filter((e) => filter === 'tudo' || KIND[e.kind].group === filter || (filter === 'fiado' && e.kind === 'fiado'))
  const shown = visible.slice(0, limit)

  const days = useMemo(() => {
    const list: { key: string; label: string; items: Entry[]; count: number; total: number }[] = []
    for (const e of shown) {
      let d = list.find((x) => x.key === e.dayKey)
      if (!d) {
        const label = e.dayKey === todayKey ? 'Hoje' : e.dayKey === yesterdayKey ? 'Ontem' : fmtDayLabel.format(e.createdAt).replace('.', '')
        d = { key: e.dayKey, label, items: [], count: 0, total: 0 }
        list.push(d)
      }
      d.items.push(e)
    }
    // Total do dia: todas as vendas daquele dia (não só as filtradas)
    for (const d of list) {
      const sales = entries.filter((e) => e.dayKey === d.key && (e.kind === 'venda' || e.kind === 'fiado'))
      d.count = sales.length
      d.total = sales.reduce((s, e) => s + e.total, 0)
    }
    return list
  }, [shown, entries, todayKey, yesterdayKey])

  function receiptOf(e: Entry): ReceiptData {
    return {
      date: e.createdAt,
      customerName: e.customerName || undefined,
      items: e.rows.map((r) => ({
        name: r.productName,
        size: r.size,
        color: r.color || undefined,
        qty: r.quantity,
        unitPrice: Number(r.unitPrice),
        lineTotal: Number(r.total),
      })),
      subtotal: e.total,
      discount: 0,
      total: e.total,
      paymentMethod: e.method,
      installments: e.installments,
      pending: e.kind === 'fiado',
      amountPaid: e.paid,
    }
  }

  function charge(e: Entry) {
    const text = formatWhatsAppDebtReminder({
      customerName: e.customerName,
      itemsDescription: e.rows.map((r) => `${r.quantity}x ${r.productName} (${r.size})`).join(' + '),
      totalAmount: e.total,
      amountPaid: e.paid,
      remainingAmount: Math.max(0, e.total - e.paid),
    })
    const phone = e.customerName ? phones[normalizeName(e.customerName)] || null : null
    window.open(whatsappUrl(phone, text), '_blank')
  }

  async function undo(e: Entry) {
    setBusy(true)
    try {
      await onUndo(e.id)
      toast.success('Desfeito.')
      setConfirmUndo(null)
      setOpen(null)
    } catch (err) {
      toast.error(err instanceof Error && err.message === 'SALES_UNDO_TROCA' ? 'Isso faz parte de uma troca: desfaça a troca em Vendas.' : 'Não foi possível desfazer.')
    } finally {
      setBusy(false)
    }
  }

  const chip = (on: boolean) =>
    `h-9 shrink-0 rounded-full border px-3.5 text-xs font-bold cursor-pointer ${
      on ? 'border-brand-purple bg-brand-purple text-brand-purple-foreground' : 'border-border bg-card text-muted-foreground'
    }`
  const act = 'h-9 rounded-lg border px-3 text-xs font-extrabold cursor-pointer'

  return (
    <section className="mt-6">
      <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
        <h2 className="font-heading text-sm font-extrabold">Movimentações</h2>
        <button
          type="button"
          onClick={() => router.push(APP_ROUTES.vendas)}
          className="text-xs font-bold text-brand-purple hover:underline cursor-pointer"
        >
          Ver tudo em Vendas →
        </button>
      </div>

      <div className="mb-3 flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
        {(
          [
            ['tudo', 'Tudo'],
            ['vendas', 'Vendas'],
            ['fiado', 'Fiado'],
            ['estoque', 'Estoque'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => {
              setFilter(k)
              setLimit(PAGE)
            }}
            aria-pressed={filter === k}
            className={chip(filter === k)}
          >
            {label}
          </button>
        ))}
      </div>

      {days.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          Nada por aqui ainda. As vendas e mudanças de estoque aparecem nesta lista.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {days.map((d) => (
            <div key={d.key} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between px-0.5">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">{d.label}</span>
                <span className="text-[11px] font-bold text-muted-foreground">
                  {d.count} {d.count === 1 ? 'venda' : 'vendas'} · {money(d.total)}
                </span>
              </div>
              <ul className="overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-border">
                {d.items.map((e, i) => {
                  const k = KIND[e.kind]
                  const isOpen = open === e.key
                  const isToday = e.dayKey === todayKey
                  return (
                    <li key={e.key} className={i > 0 ? 'border-t border-border' : ''}>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(isOpen ? null : e.key)
                          setConfirmUndo(null)
                        }}
                        aria-expanded={isOpen}
                        className="flex min-h-14 w-full items-center gap-3 px-3.5 py-2.5 text-left cursor-pointer hover:bg-muted/30"
                      >
                        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-heading text-xs font-extrabold ${k.badge}`}>
                          {k.letter}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-bold">{e.title}</span>
                          <span className="block truncate text-[11px] text-muted-foreground">
                            {fmtTime.format(e.createdAt)} · {e.sub}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          {e.value !== null && <span className="block whitespace-nowrap text-sm font-extrabold tabular-nums">{money(e.value)}</span>}
                          <span className={`block text-[10px] font-extrabold ${e.kind === 'fiado' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}>
                            {e.kind === 'fiado' ? `falta ${money(Math.max(0, e.total - e.paid))}` : e.tag}
                          </span>
                        </span>
                      </button>

                      {isOpen && (
                        <div className="flex flex-wrap items-center gap-1.5 px-3.5 pb-3 pl-[3.75rem]">
                          {!isToday ? (
                            <span className="text-[11px] text-muted-foreground">Dias anteriores ficam só para consulta. Ações em Vendas.</span>
                          ) : confirmUndo === e.key ? (
                            <>
                              <span className="text-xs font-semibold text-destructive">
                                {e.kind === 'venda' || e.kind === 'fiado' ? 'Desfazer a venda? As peças voltam para o estoque.' : 'Desfazer esta mudança de estoque?'}
                              </span>
                              <button type="button" onClick={() => setConfirmUndo(null)} className={`${act} border-border bg-card`}>
                                Manter
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => undo(e)}
                                className={`${act} border-destructive bg-destructive text-white disabled:opacity-50`}
                              >
                                {busy ? 'Desfazendo…' : 'Sim, desfazer'}
                              </button>
                            </>
                          ) : (
                            <>
                              {e.kind === 'fiado' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onReceive({ id: e.id, name: e.customerName || e.rows[0].productName, total: e.total, amountPaid: e.paid, defaultMethod: e.method })
                                    }
                                    className={`${act} border-amber-500 bg-amber-500 text-white`}
                                  >
                                    Receber
                                  </button>
                                  <button type="button" onClick={() => charge(e)} className={`${act} border-emerald-500/40 bg-card text-emerald-700 dark:text-emerald-400`}>
                                    Cobrar
                                  </button>
                                </>
                              )}
                              {(e.kind === 'venda' || e.kind === 'fiado') && (
                                <button type="button" onClick={() => setReceipt(receiptOf(e))} className={`${act} border-border bg-card`}>
                                  Comprovante
                                </button>
                              )}
                              {e.kind === 'troca' ? (
                                <button type="button" onClick={() => router.push(APP_ROUTES.vendas)} className={`${act} border-border bg-card`}>
                                  Ver em Vendas
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmUndo(e.key)}
                                  className={`${act} border-destructive/30 bg-card text-destructive`}
                                >
                                  Desfazer
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
          {visible.length > limit && (
            <button
              type="button"
              onClick={() => setLimit((l) => l + PAGE)}
              className="mx-auto h-10 rounded-xl border border-border bg-card px-5 text-sm font-bold cursor-pointer hover:bg-muted/50"
            >
              Mostrar mais ({visible.length - limit})
            </button>
          )}
        </div>
      )}

      <ReceiptShareDialog
        data={receipt}
        phone={receipt?.customerName ? phones[normalizeName(receipt.customerName)] || null : null}
        onOpenChange={(o) => {
          if (!o) setReceipt(null)
        }}
      />
    </section>
  )
}
