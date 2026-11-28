'use client'

import { useEffect, useState } from 'react'
import { Target, Pencil, Check, X } from 'lucide-react'
import { formatBRL } from '@/lib/constants'
import { getMonthlyGoal, setMonthlyGoal } from '@/lib/meta-config'
import { SETTINGS_EVENT } from '@/lib/pix-config'
import { saveMonthlyGoal } from '@/app/actions/settings'
import { toast } from 'sonner'

/**
 * Card showing the month-to-date sales against the store's configurable monthly goal.
 * The goal is saved on the server (same on every device) and can be edited inline.
 *
 * @param props.monthTotal The month-to-date sales total in BRL.
 * @param props.isVisible Whether monetary values should be shown or masked.
 * @returns The rendered React element.
 */
export function HomeMetaCard({
  monthTotal,
  isVisible = true,
}: {
  monthTotal: number
  isVisible?: boolean
}) {
  const [goal, setGoal] = useState(0)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    const load = () => {
      const g = getMonthlyGoal()
      setGoal(g)
      setDraft(g ? String(g) : '')
    }
    load()
    // A meta pode chegar do servidor depois de abrir (outro aparelho mudou)
    window.addEventListener(SETTINGS_EVENT, load)
    return () => window.removeEventListener(SETTINGS_EVENT, load)
  }, [])

  function mask(value: number) {
    return isVisible ? formatBRL(value) : '••••••'
  }

  async function save() {
    const parsed = Number(draft.replace(/\./g, '').replace(',', '.'))
    const value = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
    setMonthlyGoal(value)
    setGoal(value)
    setEditing(false)
    // Vale para todos os aparelhos
    const res = await saveMonthlyGoal(value).catch(() => ({ success: false }))
    if (!res.success) toast.warning('Meta salva só neste aparelho (sem conexão com o servidor agora).')
  }

  const pct = goal > 0 ? Math.min(100, Math.round((monthTotal / goal) * 100)) : 0
  const remaining = Math.max(0, goal - monthTotal)
  const now = new Date()
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const daysLeft = Math.max(1, daysInMonth - now.getDate() + 1)
  const perDay = remaining > 0 ? remaining / daysLeft : 0

  return (
    <div className="rounded-2xl bg-card p-5 shadow-sm ring-1 ring-border">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-purple/10 text-brand-purple">
            <Target className="h-4 w-4" />
          </span>
          <span className="text-xs font-extrabold uppercase tracking-wider text-brand-purple">
            Meta do mês
          </span>
        </div>
        {goal > 0 && !editing && (
          <div className="flex items-center gap-2">
            <span className="font-heading text-sm font-extrabold tabular-nums">{pct}%</span>
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
              title="Editar meta"
              aria-label="Editar meta do mês"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {editing || goal <= 0 ? (
        <div className="flex flex-col gap-2">
          <label className="text-xs font-semibold text-muted-foreground">
            Defina a meta de vendas deste mês (R$)
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="decimal"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Ex: 40000"
              className="h-10 flex-1 rounded-xl border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <button
              type="button"
              onClick={save}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-gradient-to-r from-brand-purple to-primary px-4 text-sm font-bold text-white cursor-pointer"
            >
              <Check className="h-4 w-4" />
              Salvar
            </button>
            {goal > 0 && (
              <button
                type="button"
                onClick={() => {
                  setDraft(goal ? String(goal) : '')
                  setEditing(false)
                }}
                className="flex h-10 w-10 items-center justify-center rounded-xl border border-border text-muted-foreground cursor-pointer"
                aria-label="Cancelar"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="h-3 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-gradient-to-r from-brand-purple to-primary transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="mt-2.5 flex items-center justify-between text-sm font-bold">
            <span className="tabular-nums">{mask(monthTotal)}</span>
            <span className="tabular-nums text-muted-foreground">meta {mask(goal)}</span>
          </div>
          <p className="mt-1 text-[11px] font-medium text-muted-foreground">
            {remaining > 0 ? (
              <>
                Faltam{' '}
                <b className="tabular-nums text-foreground">{mask(remaining)}</b> ·
                ~{mask(perDay)}/dia
              </>
            ) : (
              <b className="text-emerald-600 dark:text-emerald-400">Meta batida! 🎉</b>
            )}
          </p>
        </>
      )}
    </div>
  )
}
