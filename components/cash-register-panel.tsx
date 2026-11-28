'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  Receipt,
  Lock,
  Unlock,
  ArrowUpFromLine,
  ArrowDownToLine,
  Check,
  FileText,
  Loader2,
  ShoppingBag,
  Wallet,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatBRL, type CashClosure, type Movement, type Summary } from '@/lib/constants'
import { getStorePixConfig, SETTINGS_EVENT } from '@/lib/pix-config'
import { AUTO_OPENED_BY, BILLS, cashDifference, countTotal, isAutoClosed, parseMoneyBR, round2 } from '@/lib/cash-math'
import { generateCashClosurePDF } from '@/components/report-generator'
import {
  openCashSession,
  addCashMovement,
  closeCashSession,
  type CashState,
  type CashMovementType,
} from '@/app/actions/cash'

const OUT_REASONS = ['Levar ao banco', 'Pagar fornecedor', 'Pagar conta da loja', 'Outro']
const IN_REASONS = ['Mais troco (moedas)', 'Dinheiro do banco', 'Outro']

// Horários sempre no fuso da loja: a página é gerada no servidor (UTC) e depois no aparelho
const TZ = 'America/Sao_Paulo'
function hhmm(d: Date | string): string {
  return new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(d))
}
function ddmm(d: Date | string): string {
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', timeZone: TZ }).format(new Date(d))
}

type Mode = 'dia' | 'fechar'

/**
 * Caixa (conceito "Fechamento guiado"), como conteúdo da página /caixa: abrir com fundo de
 * troco, retirar/colocar dinheiro durante o dia e fechar em 3 passos (conferir recebimentos,
 * contar a gaveta, confirmar).
 */
export function CashRegisterPanel({
  summary,
  cashState,
  todayMovements,
  cashClosures,
  onExit,
  initialTab = 'hoje',
}: {
  /** Vendas do dia (mesmos números da home). */
  summary: Summary
  cashState: CashState
  /** Movimentações recentes (para a linha do tempo do dia). */
  todayMovements: Movement[]
  cashClosures: CashClosure[]
  /** Voltar para a home. */
  onExit: () => void
  /** Aba inicial (Relatórios abre direto em "Fechamentos anteriores"). */
  initialTab?: 'hoje' | 'historico'
}) {
  const router = useRouter()
  const [tab, setTab] = useState<'hoje' | 'historico'>(initialTab)
  // Caixa esquecido aberto de outro dia: já começa no fechamento
  const [mode, setMode] = useState<Mode>(cashState.stale ? 'fechar' : 'dia')
  const [busy, setBusy] = useState(false)

  // Abrir
  const [fundo, setFundo] = useState(
    cashState.suggestedOpening != null ? cashState.suggestedOpening.toFixed(2).replace('.', ',') : ''
  )
  const [checklist, setChecklist] = useState({ maquininha: false, internet: false })

  // Retirar / colocar
  const [move, setMove] = useState<CashMovementType | null>(null)
  const [moveValue, setMoveValue] = useState('')
  const [moveReason, setMoveReason] = useState('')

  // Fechar
  const [checks, setChecks] = useState({ pix: false, cartao: false, fiado: false })
  const [bills, setBills] = useState<Record<string, number>>({})
  const [coins, setCoins] = useState('')
  const [typeTotal, setTypeTotal] = useState(false)
  const [typedTotal, setTypedTotal] = useState('')
  const [notes, setNotes] = useState('')
  const [closed, setClosed] = useState<CashClosure | null>(null)

  const session = cashState.session

  useEffect(() => {
    if (cashState.stale) setMode('fechar')
  }, [cashState.stale])

  // A chave Pix vem do servidor e fica guardada no aparelho: lê depois de carregar no navegador
  const [pixConfigured, setPixConfigured] = useState(false)
  useEffect(() => {
    const load = () => setPixConfigured(!!getStorePixConfig().key)
    load()
    window.addEventListener(SETTINGS_EVENT, load)
    return () => window.removeEventListener(SETTINGS_EVENT, load)
  }, [])

  const counted = typeTotal ? parseMoneyBR(typedTotal) : countTotal(bills, parseMoneyBR(coins))
  const hasCount = typeTotal ? !Number.isNaN(counted) : Object.values(bills).some((q) => q > 0) || parseMoneyBR(coins) > 0
  const diff = hasCount && !Number.isNaN(counted) ? cashDifference(counted, cashState.expectedCash) : null

  const grossProfit = round2(summary.totalSales - summary.costOfSold)

  // Linha do tempo do dia: abertura, vendas, dinheiro colocado/retirado e fiados recebidos
  const timeline = useMemo(() => {
    const events: { at: Date; kind: 'open' | 'sale' | 'in' | 'out' | 'fiado'; title: string; detail: string; amount: number }[] = []
    if (session) {
      const auto = session.openedByName === AUTO_OPENED_BY
      events.push({
        at: new Date(session.openedAt),
        kind: 'open',
        title: auto ? 'Caixa aberto sozinho na 1ª venda' : `Caixa aberto${session.openedByName ? ` por ${session.openedByName.split(' ')[0]}` : ''}`,
        detail: auto ? 'Fundo de troco do último fechamento' : 'Fundo de troco',
        amount: session.openingAmount,
      })
    }
    const dayStart = new Date(cashState.dayStart).getTime()
    const groups = new Map<string, Movement[]>()
    for (const m of todayMovements) {
      if (m.type !== 'sale' || m.cashClosedAt || new Date(m.createdAt).getTime() < dayStart) continue
      const key = m.saleGroupId || `single-${m.id}`
      groups.set(key, [...(groups.get(key) || []), m])
    }
    for (const items of groups.values()) {
      const first = items[0]
      const total = items.reduce((s, i) => s + Number(i.total), 0)
      const pending = items.some((i) => i.paymentStatus === 'pending')
      events.push({
        at: new Date(first.createdAt),
        kind: pending ? 'fiado' : 'sale',
        title: pending ? `Fiado · ${first.customerName || 'cliente'}` : `Venda · ${first.paymentMethod}`,
        detail: items.map((i) => `${i.quantity}x ${i.productName}`).join(' + '),
        amount: total,
      })
    }
    for (const mv of cashState.movements) {
      events.push({
        at: new Date(mv.createdAt),
        kind: mv.type === 'retirar' ? 'out' : 'in',
        title: mv.type === 'retirar' ? 'Dinheiro retirado da gaveta' : 'Dinheiro colocado na gaveta',
        detail: mv.reason || '—',
        amount: mv.type === 'retirar' ? -mv.amount : mv.amount,
      })
    }
    for (const p of cashState.fiadoPayments) {
      events.push({ at: new Date(p.createdAt), kind: 'in', title: `Fiado recebido · ${p.method}`, detail: 'Pagamento de fiado', amount: p.amount })
    }
    return events.sort((a, b) => b.at.getTime() - a.at.getTime())
  }, [session, cashState, todayMovements])

  async function run(action: () => Promise<{ success: boolean; error?: string }>, ok: string) {
    setBusy(true)
    try {
      const res = await action()
      if (!res.success) {
        const messages: Record<string, string> = {
          ALREADY_OPEN: 'O caixa já está aberto.',
          NO_SESSION: 'Abra o caixa primeiro.',
          INVALID_AMOUNT: 'Confira o valor digitado.',
          NOT_READY: 'O caixa ainda está sendo preparado. Tente de novo em alguns segundos.',
          UNAUTHORIZED: 'Sessão expirada. Entre de novo.',
        }
        toast.error(messages[res.error || ''] || 'Não foi possível concluir. Tente de novo.')
        return false
      }
      toast.success(ok)
      router.refresh()
      return true
    } finally {
      setBusy(false)
    }
  }

  async function handleOpen() {
    const value = fundo.trim() === '' ? 0 : parseMoneyBR(fundo)
    if (Number.isNaN(value) || value < 0) return toast.error('Digite o fundo de troco (pode ser 0).')
    await run(() => openCashSession(value), `Caixa aberto com ${formatBRL(value)} de troco`)
  }

  async function handleMove() {
    if (!move) return
    const value = parseMoneyBR(moveValue)
    if (Number.isNaN(value) || value <= 0) return toast.error('Digite um valor maior que zero.')
    if (!moveReason) return toast.error('Escolha para que é o dinheiro.')
    const done = await run(
      () => addCashMovement({ type: move, amount: value, reason: moveReason }),
      move === 'retirar' ? `Retirado ${formatBRL(value)} da gaveta` : `Colocado ${formatBRL(value)} na gaveta`
    )
    if (done) {
      setMove(null)
      setMoveValue('')
      setMoveReason('')
    }
  }

  async function handleClose() {
    if (!hasCount || Number.isNaN(counted)) return toast.error('Conte a gaveta (ou digite o total) antes de fechar.')
    setBusy(true)
    try {
      const countDetail: Record<string, number> = {}
      if (!typeTotal) {
        for (const b of BILLS) if (bills[String(b)]) countDetail[String(b)] = bills[String(b)]
        const c = parseMoneyBR(coins)
        if (c > 0) countDetail.moedas = c
      }
      const res = await closeCashSession({ countedCash: counted, countDetail: typeTotal ? undefined : countDetail, checks, notes })
      if (!res.success || !res.data) {
        toast.error(res.success ? 'Não foi possível fechar o caixa.' : res.error === 'NO_SESSION' ? 'Não há caixa aberto.' : 'Não foi possível fechar o caixa. Tente de novo.')
        return
      }
      setClosed(res.data)
      toast.success('Caixa fechado!')
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  // ---------- peças ----------
  const statusPill = session ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-extrabold text-emerald-600 dark:text-emerald-400">
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
      Aberto {cashState.stale ? `desde ${ddmm(session.openedAt)} ` : ''}às {hhmm(session.openedAt)}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[11px] font-extrabold text-muted-foreground">
      <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" />
      Caixa fechado
    </span>
  )

  const ledger = (
    <div className="flex flex-col text-sm">
      {[
        ['Fundo de troco', cashState.session?.openingAmount ?? 0, ''],
        ['+ Recebido em dinheiro (vendas e fiados)', cashState.received.dinheiro, ''],
        ['+ Dinheiro colocado na gaveta', cashState.cashIn, 'text-emerald-600 dark:text-emerald-400'],
        ['− Dinheiro retirado da gaveta', -cashState.cashOut, 'text-destructive'],
      ].map(([label, value, cls]) => (
        <div key={label as string} className="flex items-center justify-between gap-2 border-b border-dashed border-border py-1.5">
          <span className="text-muted-foreground">{label}</span>
          <b className={`tabular-nums ${cls}`}>{(value as number) < 0 ? `− ${formatBRL(-(value as number))}` : formatBRL(value as number)}</b>
        </div>
      ))}
      <div className="flex items-center justify-between gap-2 pt-2">
        <b>Deve ter na gaveta</b>
        <b className="font-heading text-base tabular-nums">{formatBRL(cashState.expectedCash)}</b>
      </div>
    </div>
  )

  const diffBox =
    diff === null ? (
      <div className="flex items-center justify-between gap-2 rounded-xl bg-muted px-3 py-2.5 text-xs font-semibold text-muted-foreground">
        <span>Conte a gaveta para ver se confere</span>
        <span className="tabular-nums">esperado {formatBRL(cashState.expectedCash)}</span>
      </div>
    ) : Math.abs(diff) < 0.005 ? (
      <div className="flex items-center justify-between gap-2 rounded-xl bg-emerald-500/10 px-3 py-2.5 text-sm font-extrabold text-emerald-600 dark:text-emerald-400">
        <span>✓ Gaveta confere</span>
        <span className="tabular-nums">{formatBRL(counted)}</span>
      </div>
    ) : (
      <div className="flex items-center justify-between gap-2 rounded-xl bg-destructive/10 px-3 py-2.5 text-sm font-extrabold text-destructive">
        <span>
          {diff < 0 ? 'Falta' : 'Sobra'} {formatBRL(Math.abs(diff))}
          <span className="block text-[11px] font-semibold">
            Contado {formatBRL(counted)} · esperado {formatBRL(cashState.expectedCash)}
          </span>
        </span>
        <span className="tabular-nums">{diff < 0 ? '−' : '+'}{formatBRL(Math.abs(diff))}</span>
      </div>
    )

  function CheckRow({ k, title, sub }: { k: keyof typeof checks; title: string; sub: string }) {
    const on = checks[k]
    return (
      <button
        type="button"
        onClick={() => setChecks((c) => ({ ...c, [k]: !c[k] }))}
        aria-pressed={on}
        className="flex w-full items-center gap-3 rounded-xl border border-border bg-card p-3 text-left cursor-pointer"
      >
        <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 ${on ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-border'}`}>
          {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold">{title}</span>
          <span className="block text-[11px] font-medium text-muted-foreground">{sub}</span>
        </span>
      </button>
    )
  }

  // ---------- telas ----------
  function renderNotReady() {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-6 text-center">
        <AlertTriangle className="h-6 w-6 text-amber-600" />
        <p className="text-sm font-semibold">O caixa está sendo preparado (primeiro acesso depois da atualização).</p>
        <Button type="button" variant="outline" onClick={() => router.refresh()} className="gap-2">
          <RefreshCw className="h-4 w-4" />
          Tentar de novo
        </Button>
      </div>
    )
  }

  function renderOpen() {
    const value = fundo.trim() === '' ? 0 : parseMoneyBR(fundo)
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          {statusPill}
          <span className="text-xs font-medium text-muted-foreground">
            {new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', timeZone: TZ }).format(new Date())}
          </span>
        </div>
        <div>
          <h3 className="font-heading text-lg font-extrabold">Abrir o caixa de hoje</h3>
          <p className="text-xs text-muted-foreground">Conte o dinheiro que está na gaveta antes da primeira venda.</p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="cash-fundo">Fundo de troco (R$)</Label>
          <Input id="cash-fundo" inputMode="decimal" placeholder="0,00" value={fundo} onChange={(e) => setFundo(e.target.value)} className="h-11 text-base font-bold" />
          <span className="text-[11px] text-muted-foreground">
            {cashState.suggestedOpening != null
              ? `No último fechamento ficaram ${formatBRL(cashState.suggestedOpening)} na gaveta.`
              : 'Se não tiver troco na gaveta, deixe 0.'}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">Antes de abrir</span>
          <div className={`flex items-center gap-3 rounded-xl border p-3 text-sm ${pixConfigured ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-amber-500/30 bg-amber-500/10'}`}>
            <span className={`flex h-5 w-5 items-center justify-center rounded-md ${pixConfigured ? 'bg-emerald-500 text-white' : 'border-2 border-amber-500'}`}>
              {pixConfigured && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
            </span>
            <span className="flex-1 font-bold">
              {pixConfigured ? 'Chave Pix configurada neste aparelho' : 'Chave Pix não configurada neste aparelho'}
              <span className="block text-[11px] font-medium text-muted-foreground">
                {pixConfigured ? 'Aparece nos comprovantes de fiado' : 'Configure no botão "Chave Pix" para sair nos comprovantes'}
              </span>
            </span>
          </div>
          {([
            ['maquininha', 'Maquininha ligada e com bateria'],
            ['internet', 'Internet funcionando'],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setChecklist((c) => ({ ...c, [k]: !c[k] }))}
              aria-pressed={checklist[k]}
              className="flex items-center gap-3 rounded-xl border border-border bg-card p-3 text-left text-sm font-bold cursor-pointer"
            >
              <span className={`flex h-5 w-5 items-center justify-center rounded-md border-2 ${checklist[k] ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-border'}`}>
                {checklist[k] && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
              </span>
              {label}
            </button>
          ))}
        </div>

        {summary.countSales > 0 && (
          <p className="rounded-xl bg-muted px-3 py-2 text-xs font-medium text-muted-foreground">
            Já há {summary.countSales} {summary.countSales === 1 ? 'venda' : 'vendas'} hoje. Elas entram neste caixa.
          </p>
        )}

        <Button type="button" onClick={handleOpen} disabled={busy} className="h-12 gap-2 bg-gradient-to-r from-brand-purple to-primary text-base font-bold text-white">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Unlock className="h-4 w-4" />}
          Abrir caixa{!Number.isNaN(value) ? ` com ${formatBRL(value)}` : ''}
        </Button>
      </div>
    )
  }

  function renderMoveButtons() {
    const out = move === 'retirar'
    return (
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-2">
          {([
            ['retirar', 'Retirar dinheiro', 'Ex.: levar ao banco, pagar algo', ArrowUpFromLine, 'border-destructive/30 text-destructive', 'bg-destructive/10'],
            ['colocar', 'Colocar dinheiro', 'Ex.: trazer mais troco, moedas', ArrowDownToLine, 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400', 'bg-emerald-500/10'],
          ] as const).map(([k, title, sub, Icon, tone, bg]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setMove(move === k ? null : k)
                setMoveValue('')
                setMoveReason('')
              }}
              aria-pressed={move === k}
              className={`flex items-center gap-2.5 rounded-xl border bg-card p-3 text-left cursor-pointer ${tone} ${move === k ? bg : ''}`}
            >
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${bg}`}>
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-extrabold">{title}</span>
                <span className="block text-[10.5px] font-semibold leading-tight text-muted-foreground">{sub}</span>
              </span>
            </button>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Só para dinheiro que entra ou sai da gaveta <b>sem ser venda</b>. Assim a conta do fechamento bate.
        </p>
        {move && (
          <div className={`flex flex-col gap-3 rounded-2xl border p-3 ${out ? 'border-destructive/40' : 'border-emerald-500/40'}`}>
            <span className={`text-[11px] font-extrabold uppercase tracking-wider ${out ? 'text-destructive' : 'text-emerald-600 dark:text-emerald-400'}`}>
              {out ? 'Retirar dinheiro da gaveta' : 'Colocar dinheiro na gaveta'}
            </span>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cash-move-value">Quanto?</Label>
              <Input id="cash-move-value" inputMode="decimal" placeholder="0,00" value={moveValue} onChange={(e) => setMoveValue(e.target.value)} className="h-11 text-base font-bold" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Para quê?</Label>
              <div className="flex flex-wrap gap-1.5">
                {(out ? OUT_REASONS : IN_REASONS).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setMoveReason(r)}
                    aria-pressed={moveReason === r}
                    className={`rounded-full border px-3 py-1.5 text-xs font-bold cursor-pointer ${
                      moveReason === r ? 'border-brand-purple bg-brand-purple text-brand-purple-foreground' : 'border-border text-muted-foreground'
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" onClick={() => setMove(null)}>
                Cancelar
              </Button>
              <Button type="button" onClick={handleMove} disabled={busy} className="bg-gradient-to-r from-brand-purple to-primary font-bold text-white">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : out ? 'Retirar' : 'Colocar'}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {out ? 'O valor sai da conta "deve ter na gaveta".' : 'O valor entra na conta "deve ter na gaveta".'} Fica registrado com horário e quem fez.
            </p>
          </div>
        )}
      </div>
    )
  }

  function renderDay() {
    return (
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        {session?.openedByName === AUTO_OPENED_BY && (
          <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              O caixa não tinha sido aberto, então abriu sozinho na primeira venda (às {hhmm(session.openedAt)}), com fundo de troco de{' '}
              {formatBRL(session.openingAmount)}: o valor contado no último fechamento. Se a gaveta tinha outro valor, acerte com
              &quot;Colocar dinheiro&quot; ou &quot;Retirar dinheiro&quot;.
            </span>
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          {statusPill}
          <span className="text-xs font-medium text-muted-foreground">Fundo {formatBRL(session?.openingAmount ?? 0)}</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-muted p-3">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Vendas</span>
            <span className="whitespace-nowrap font-heading text-base font-extrabold tabular-nums sm:text-lg">{formatBRL(summary.totalSales)}</span>
            <span className="text-[11px] font-semibold text-muted-foreground">{summary.countSales} vendas</span>
          </div>
          <div className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-muted p-3">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Lucro bruto</span>
            <span className="whitespace-nowrap font-heading text-base font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400 sm:text-lg">{formatBRL(grossProfit)}</span>
            <span className="text-[11px] font-semibold text-muted-foreground">líquido {formatBRL(summary.netProfit)}</span>
          </div>
          <div className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-emerald-500/10 p-3">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Na gaveta</span>
            <span className="whitespace-nowrap font-heading text-base font-extrabold tabular-nums sm:text-lg">{formatBRL(cashState.expectedCash)}</span>
            <span className="text-[11px] font-semibold text-muted-foreground">esperado</span>
          </div>
        </div>

        {renderMoveButtons()}

        <Button type="button" onClick={() => setMode('fechar')} className="h-12 gap-2 bg-gradient-to-r from-brand-purple to-primary text-base font-bold text-white">
          <Lock className="h-4 w-4" />
          Começar fechamento
        </Button>
      </div>

        <div className="flex flex-col rounded-2xl border border-border bg-card p-4 shadow-sm">
          <span className="mb-1 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">Movimentos de hoje</span>
          {timeline.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">Nada registrado ainda.</p>
          ) : (
            timeline.slice(0, 12).map((e, i) => {
              const tone =
                e.kind === 'out'
                  ? 'bg-destructive/10 text-destructive'
                  : e.kind === 'in'
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : e.kind === 'fiado'
                      ? 'bg-amber-500/10 text-amber-600'
                      : e.kind === 'open'
                        ? 'bg-accent text-brand-purple'
                        : 'bg-primary/10 text-primary'
              const Icon = e.kind === 'out' ? ArrowUpFromLine : e.kind === 'in' ? ArrowDownToLine : e.kind === 'fiado' ? Wallet : e.kind === 'open' ? Unlock : ShoppingBag
              return (
                <div key={i} className="flex items-center gap-2.5 border-b border-border py-2 text-xs last:border-0">
                  <span className="w-10 shrink-0 font-bold text-muted-foreground">{hhmm(e.at)}</span>
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${tone}`}>
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <b className="block truncate text-[12.5px]">{e.title}</b>
                    <span className="block truncate text-muted-foreground">{e.detail}</span>
                  </span>
                  <span className={`shrink-0 font-extrabold tabular-nums ${e.amount < 0 ? 'text-destructive' : ''}`}>
                    {e.amount < 0 ? `− ${formatBRL(-e.amount)}` : formatBRL(e.amount)}
                  </span>
                </div>
              )
            })
          )}
        </div>
      </div>
    )
  }

  function renderClose() {
    const r = cashState.received
    return (
      <div className="flex flex-col gap-4">
        {cashState.stale && session && (
          <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            Este caixa foi aberto em {ddmm(session.openedAt)} e não foi fechado. Feche-o para abrir o de hoje.
          </p>
        )}
        <div className="flex gap-1.5">
          <span className="h-1.5 flex-1 rounded-full bg-brand-purple" />
          <span className={`h-1.5 flex-1 rounded-full ${hasCount ? 'bg-brand-purple' : 'bg-border'}`} />
          <span className="h-1.5 flex-1 rounded-full bg-border" />
        </div>

        {/* No PC os 3 passos ficam lado a lado */}
        <div className="grid items-start gap-5 lg:grid-cols-3">
        <section className="flex flex-col gap-2 lg:rounded-2xl lg:border lg:border-border lg:bg-card lg:p-4 lg:shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-brand-purple font-heading text-xs font-extrabold text-brand-purple-foreground">1</span>
            <h3 className="font-heading text-sm font-extrabold">Confira os recebimentos</h3>
          </div>
          <p className="text-[11px] text-muted-foreground">Marque quando bater com o extrato do banco e o relatório da maquininha.</p>
          <CheckRow k="pix" title={`Pix · ${formatBRL(r.pix)}`} sub={`${cashState.receivedCount.pix} recebimentos no extrato do banco`} />
          <CheckRow k="cartao" title={`Cartão · ${formatBRL(r.cartao)}`} sub={`${cashState.receivedCount.cartao} recebimentos no relatório da maquininha`} />
          <CheckRow k="fiado" title={`Fiado · ${formatBRL(cashState.newFiado.total)}`} sub={`${cashState.newFiado.count} ${cashState.newFiado.count === 1 ? 'venda' : 'vendas'} a receber feitas hoje`} />
        </section>

        <section className="flex flex-col gap-2 lg:rounded-2xl lg:border lg:border-border lg:bg-card lg:p-4 lg:shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-brand-purple font-heading text-xs font-extrabold text-brand-purple-foreground">2</span>
              <h3 className="font-heading text-sm font-extrabold">Conte a gaveta</h3>
            </div>
            <button type="button" onClick={() => setTypeTotal((v) => !v)} className="text-[11px] font-bold text-primary hover:underline cursor-pointer">
              {typeTotal ? 'Contar por cédula' : 'Prefiro digitar o total'}
            </button>
          </div>
          {typeTotal ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cash-typed-total">Total contado na gaveta (R$)</Label>
              <Input id="cash-typed-total" inputMode="decimal" placeholder="0,00" value={typedTotal} onChange={(e) => setTypedTotal(e.target.value)} className="h-11 text-base font-bold" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {BILLS.map((b) => {
                  const qty = bills[String(b)] || 0
                  return (
                    <div key={b} className="flex items-center gap-2 rounded-xl border border-border bg-background p-1.5">
                      <span className="flex h-8 w-14 shrink-0 items-center justify-center rounded-md bg-emerald-500/15 font-heading text-xs font-extrabold text-emerald-800 dark:text-emerald-300">
                        R$ {b}
                      </span>
                      <span className="hidden text-[10px] font-semibold text-muted-foreground tabular-nums min-[380px]:block">{formatBRL(b * qty)}</span>
                      <span className="ml-auto flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setBills((x) => ({ ...x, [String(b)]: Math.max(0, (x[String(b)] || 0) - 1) }))}
                          className="h-7 w-7 rounded-lg border border-border bg-card font-extrabold cursor-pointer"
                          aria-label={`Menos uma nota de ${b}`}
                        >
                          −
                        </button>
                        <input
                          inputMode="numeric"
                          value={qty === 0 ? '' : String(qty)}
                          placeholder="0"
                          onChange={(e) => {
                            const n = Math.max(0, Math.floor(Number(e.target.value.replace(/\D/g, '')) || 0))
                            setBills((x) => ({ ...x, [String(b)]: n }))
                          }}
                          className="h-7 w-8 rounded-md border border-border bg-card text-center text-xs font-extrabold"
                          aria-label={`Quantidade de notas de ${b}`}
                        />
                        <button
                          type="button"
                          onClick={() => setBills((x) => ({ ...x, [String(b)]: (x[String(b)] || 0) + 1 }))}
                          className="h-7 w-7 rounded-lg border border-border bg-card font-extrabold cursor-pointer"
                          aria-label={`Mais uma nota de ${b}`}
                        >
                          +
                        </button>
                      </span>
                    </div>
                  )
                })}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cash-coins">Moedas (total em R$)</Label>
                <Input id="cash-coins" inputMode="decimal" placeholder="0,00" value={coins} onChange={(e) => setCoins(e.target.value)} className="h-10 font-bold" />
              </div>
              <div className="flex items-center justify-between text-sm">
                <b>Total contado</b>
                <b className="font-heading tabular-nums">{formatBRL(Number.isNaN(counted) ? 0 : counted)}</b>
              </div>
            </>
          )}
        </section>

        <section className="flex flex-col gap-2 lg:rounded-2xl lg:border lg:border-border lg:bg-card lg:p-4 lg:shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-brand-purple font-heading text-xs font-extrabold text-brand-purple-foreground">3</span>
            <h3 className="font-heading text-sm font-extrabold">Confirme o fechamento</h3>
          </div>
          {ledger}
          {diffBox}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cash-notes">Observação (opcional)</Label>
            <Input id="cash-notes" placeholder="Ex.: R$ 2 de troco dado a mais" value={notes} onChange={(e) => setNotes(e.target.value)} className="h-10" />
          </div>
          <div className="grid grid-cols-[auto_1fr] gap-2">
            {!cashState.stale && (
              <Button type="button" variant="outline" onClick={() => setMode('dia')} className="h-12">
                Voltar
              </Button>
            )}
            <Button
              type="button"
              onClick={handleClose}
              disabled={busy || !hasCount}
              className={`h-12 gap-2 bg-gradient-to-r from-brand-purple to-primary text-base font-bold text-white ${cashState.stale ? 'col-span-2' : ''}`}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
              Fechar caixa
            </Button>
          </div>
        </section>
        </div>
      </div>
    )
  }

  function renderClosed(c: CashClosure) {
    const d = c.cashDifference != null ? Number(c.cashDifference) : null
    return (
      <div className="flex flex-col items-center gap-4 py-2 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600">
          <Check className="h-8 w-8" strokeWidth={3} />
        </span>
        <div>
          <p className="font-heading text-lg font-extrabold">Caixa fechado</p>
          <p className="text-sm text-muted-foreground">
            {c.salesCount} vendas · {formatBRL(Number(c.totalSales))}
          </p>
          {d !== null && (
            <p className={`mt-1 text-sm font-extrabold ${Math.abs(d) < 0.005 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
              {Math.abs(d) < 0.005 ? '✓ Gaveta conferiu' : `${d < 0 ? 'Faltou' : 'Sobrou'} ${formatBRL(Math.abs(d))} na gaveta`}
            </p>
          )}
        </div>
        <div className="grid w-full gap-2 sm:grid-cols-2">
          <Button type="button" onClick={() => generateCashClosurePDF(c)} className="h-11 gap-2 bg-emerald-600 font-bold text-white hover:bg-emerald-700">
            <FileText className="h-4 w-4" />
            Baixar comprovante (PDF)
          </Button>
          <Button type="button" variant="outline" onClick={onExit} className="h-11 font-bold">
            Voltar ao início
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground">Amanhã, abra o caixa com o dinheiro que ficou na gaveta.</p>
      </div>
    )
  }

  function renderHistory() {
    if (cashClosures.length === 0) {
      return <p className="py-8 text-center text-sm text-muted-foreground">Nenhum caixa fechado ainda.</p>
    }
    return (
      <ul className="flex flex-col">
        {cashClosures.map((c) => {
          const d = c.cashDifference != null ? Number(c.cashDifference) : null
          return (
            <li key={c.id} className="flex items-center gap-3 border-b border-border py-2.5 last:border-0">
              <span className="min-w-0 flex-1">
                <b className="block text-sm">
                  {new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(c.closedAt))}
                  <span className="ml-1.5 text-xs font-medium text-muted-foreground">às {hhmm(c.closedAt)}</span>
                </b>
                <span className="text-xs text-muted-foreground">
                  {c.salesCount} vendas · {formatBRL(Number(c.totalSales))}
                </span>
              </span>
              {d !== null ? (
                <span className={`shrink-0 text-xs font-extrabold ${Math.abs(d) < 0.005 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
                  {Math.abs(d) < 0.005 ? '✓ conferiu' : `${d < 0 ? 'falta' : 'sobra'} ${formatBRL(Math.abs(d))}`}
                </span>
              ) : isAutoClosed(c) ? (
                <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  fechou sozinho · sem contagem
                </span>
              ) : (
                <span className="shrink-0 text-[11px] text-muted-foreground">sem contagem</span>
              )}
              <button
                type="button"
                onClick={() => generateCashClosurePDF(c)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-brand-purple hover:bg-brand-purple/10 cursor-pointer"
                aria-label="Baixar comprovante do fechamento"
                title="Baixar PDF"
              >
                <FileText className="h-4 w-4" />
              </button>
            </li>
          )
        })}
      </ul>
    )
  }

  // Telas de uma coluna (abrir, fechado, histórico) ficam numa largura confortável de ler
  const narrow = tab === 'historico' || !!closed || !cashState.available || !session

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Receipt className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-heading text-xl font-extrabold">Caixa</h1>
            <p className="text-xs text-muted-foreground">Abrir, acompanhar o dia e fechar conferindo a gaveta.</p>
          </div>
        </div>
        <div className="inline-flex rounded-xl border border-border bg-muted p-0.5">
            {([
              ['hoje', 'Caixa de hoje'],
              ['historico', 'Fechamentos anteriores'],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                aria-pressed={tab === k}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer ${tab === k ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'}`}
              >
                {label}
              </button>
            ))}
        </div>
      </div>

      <div className={narrow ? 'w-full max-w-xl' : 'w-full'}>
        {tab === 'historico'
          ? renderHistory()
          : closed
            ? renderClosed(closed)
            : !cashState.available
              ? renderNotReady()
              : !session
                ? renderOpen()
                : mode === 'fechar'
                  ? renderClose()
                  : renderDay()}
      </div>
    </div>
  )
}
