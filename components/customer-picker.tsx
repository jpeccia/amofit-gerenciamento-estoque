'use client'

import { useId, useMemo, useRef, useState } from 'react'
import { History, Ticket, UserPlus } from 'lucide-react'
import { formatBRL } from '@/lib/constants'
import { normalizeName, searchCustomers, type CustomerSummary } from '@/lib/customers'
import { formatPhoneBR } from '@/lib/phone'

const fmtDay = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' })

export interface PickerCredit {
  id: number
  customerName: string
  balance: number
}

/**
 * Campo de cliente com pesquisa: mostra clientes que já compraram (com fiado em aberto e
 * vale-troca, se tiver) e deixa usar um nome novo. Não existe cadastro: a cliente nova
 * passa a aparecer aqui depois da primeira venda com o nome dela.
 */
export function CustomerPicker({
  value,
  onChange,
  customers,
  credits = [],
  onUseCredit,
  activeCreditId = null,
  placeholder = 'Nome da cliente',
  tone = 'default',
  label,
}: {
  value: string
  onChange: (name: string) => void
  customers: CustomerSummary[]
  credits?: PickerCredit[]
  onUseCredit?: (creditId: number) => void
  activeCreditId?: number | null
  placeholder?: string
  tone?: 'default' | 'amber'
  label: string
}) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)

  const creditByName = useMemo(() => {
    const map = new Map<string, PickerCredit[]>()
    for (const c of credits) {
      const k = normalizeName(c.customerName)
      map.set(k, [...(map.get(k) || []), c])
    }
    return map
  }, [credits])

  const typed = value.trim()
  const matches = useMemo(() => searchCustomers(customers, value, 6), [customers, value])
  const exact = typed ? customers.find((c) => normalizeName(c.name) === normalizeName(typed)) || null : null
  const showNew = typed.length > 0 && !exact
  const options: ({ kind: 'old'; c: CustomerSummary } | { kind: 'new' })[] = [
    ...matches.map((c) => ({ kind: 'old' as const, c })),
    ...(showNew ? [{ kind: 'new' as const }] : []),
  ]

  function choose(i: number) {
    const o = options[i]
    if (!o) return
    onChange(o.kind === 'old' ? o.c.name : typed)
    setOpen(false)
  }

  const selectedCredits = exact ? creditByName.get(normalizeName(exact.name)) || [] : []
  const borderTone = tone === 'amber' ? 'border-amber-500/40 bg-card' : 'border-input bg-background'

  return (
    <div className="relative flex flex-col gap-1.5">
      <label className="flex flex-col gap-1 text-xs font-extrabold text-muted-foreground">
        {label}
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => {
            onChange(e.target.value)
            setOpen(true)
            setHighlight(0)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) setOpen(true)
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setHighlight((h) => Math.min(options.length - 1, h + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setHighlight((h) => Math.max(0, h - 1))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (open && options.length > 0) choose(highlight)
            } else if (e.key === 'Escape') {
              setOpen(false)
            }
          }}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={open && options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          className={`h-11 rounded-lg border px-3 text-sm font-normal text-foreground ${borderTone}`}
        />
      </label>

      {open && options.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 top-full z-40 mt-1 max-h-72 overflow-y-auto rounded-xl border border-border bg-card p-1 shadow-xl"
        >
          {!typed && <li className="px-3 pb-1 pt-1.5 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Clientes recentes</li>}
          {options.map((o, i) => {
            const on = i === highlight
            if (o.kind === 'new') {
              return (
                <li key="new" role="option" aria-selected={on}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(i)}
                    onMouseEnter={() => setHighlight(i)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm cursor-pointer ${on ? 'bg-accent' : ''}`}
                  >
                    <UserPlus className="h-4 w-4 shrink-0 text-primary" />
                    <span>
                      Nova cliente: <strong>{typed}</strong>
                    </span>
                  </button>
                </li>
              )
            }
            const cs = creditByName.get(normalizeName(o.c.name)) || []
            const vale = cs.reduce((s, c) => s + c.balance, 0)
            return (
              <li key={o.c.name} role="option" aria-selected={on}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(i)}
                  onMouseEnter={() => setHighlight(i)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left cursor-pointer ${on ? 'bg-accent' : ''}`}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted font-heading text-xs font-extrabold text-brand-purple">
                    {o.c.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold">{o.c.name}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {o.c.purchases} {o.c.purchases === 1 ? 'compra' : 'compras'} · última {fmtDay.format(new Date(o.c.lastPurchase))}
                      {o.c.phone ? ` · ${formatPhoneBR(o.c.phone)}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5">
                    {o.c.owes > 0 && (
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-extrabold text-amber-800 dark:text-amber-300">
                        deve {formatBRL(o.c.owes)}
                      </span>
                    )}
                    {vale > 0 && (
                      <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] font-extrabold text-brand-purple">vale {formatBRL(vale)}</span>
                    )}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {/* Cliente escolhida: lembra o fiado em aberto e oferece o vale */}
      {!open && exact && (exact.owes > 0 || selectedCredits.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <History className="h-3.5 w-3.5 text-muted-foreground" />
          {exact.owes > 0 && <span className="font-bold text-amber-800 dark:text-amber-300">Já deve {formatBRL(exact.owes)} em fiado</span>}
          {onUseCredit &&
            selectedCredits.map((c) =>
              activeCreditId === c.id ? (
                <span key={c.id} className="font-bold text-brand-purple">
                  · usando vale de {formatBRL(c.balance)}
                </span>
              ) : (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onUseCredit(c.id)}
                  className="flex items-center gap-1 rounded-full bg-accent px-2 py-1 font-extrabold text-brand-purple cursor-pointer"
                >
                  <Ticket className="h-3 w-3" />
                  Usar vale de {formatBRL(c.balance)}
                </button>
              )
            )}
        </div>
      )}
    </div>
  )
}
