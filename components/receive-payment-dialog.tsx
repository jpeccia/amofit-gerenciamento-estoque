'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Wallet } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatBRL, PAYMENT_METHODS } from '@/lib/constants'

export interface ReceiveTarget {
  id: number
  name: string
  total: number
  amountPaid: number
  /** Forma de pagamento sugerida (a da venda). */
  defaultMethod?: string
}

/** Lê um valor digitado no formato brasileiro ("1.234,56" ou "1234.56"). */
function parseMoney(value: string): number {
  const clean = value.trim().replace(/\s|R\$/g, '')
  if (!clean) return NaN
  const normalized = clean.includes(',') ? clean.replace(/\./g, '').replace(',', '.') : clean
  const n = Number(normalized)
  return Number.isFinite(n) ? n : NaN
}

/**
 * Registers a payment (full or partial) for an open fiado, inside the app instead of the
 * browser's own prompt box.
 */
export function ReceivePaymentDialog({
  target,
  onOpenChange,
  onConfirm,
}: {
  target: ReceiveTarget | null
  onOpenChange: (open: boolean) => void
  onConfirm: (id: number, amount: number, method: string) => Promise<void>
}) {
  const remaining = target ? Math.max(0, Math.round((target.total - target.amountPaid) * 100) / 100) : 0
  const [value, setValue] = useState('')
  const [method, setMethod] = useState<string>('Pix')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (target) {
      setValue(remaining.toFixed(2).replace('.', ','))
      setMethod(target.defaultMethod && PAYMENT_METHODS.includes(target.defaultMethod as never) ? target.defaultMethod : 'Pix')
    }
  }, [target, remaining])

  const amount = parseMoney(value)
  const invalid = Number.isNaN(amount) || amount <= 0
  const tooMuch = !invalid && amount > remaining + 0.001
  const after = invalid ? remaining : Math.max(0, remaining - amount)

  async function handleConfirm() {
    if (!target || invalid || tooMuch) return
    setSaving(true)
    try {
      await onConfirm(target.id, amount, method)
      toast.success(after <= 0 ? 'Fiado quitado!' : `Recebido ${formatBRL(amount)}. Falta ${formatBRL(after)}.`)
      onOpenChange(false)
    } catch {
      toast.error('Não foi possível registrar o recebimento.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600">
              <Wallet className="h-5 w-5" />
            </div>
            <div>
              <DialogTitle>Receber fiado</DialogTitle>
              <DialogDescription>{target?.name || 'Cliente'}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {target && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              handleConfirm()
            }}
            className="flex flex-col gap-4"
          >
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-muted/50 p-2.5">
                <span className="block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Total</span>
                <span className="whitespace-nowrap font-heading text-sm font-extrabold tabular-nums">{formatBRL(target.total)}</span>
              </div>
              <div className="rounded-xl bg-muted/50 p-2.5">
                <span className="block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Já pago</span>
                <span className="whitespace-nowrap font-heading text-sm font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400">
                  {formatBRL(target.amountPaid)}
                </span>
              </div>
              <div className="rounded-xl bg-amber-500/10 p-2.5">
                <span className="block text-[10px] font-bold uppercase tracking-wide text-amber-700 dark:text-amber-400">Falta</span>
                <span className="whitespace-nowrap font-heading text-sm font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                  {formatBRL(remaining)}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="receive-amount">Valor recebido agora (R$)</Label>
                <button
                  type="button"
                  onClick={() => setValue(remaining.toFixed(2).replace('.', ','))}
                  className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                >
                  Tudo que falta
                </button>
              </div>
              <Input
                id="receive-amount"
                inputMode="decimal"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="h-11 text-base font-bold"
                autoFocus
              />
              {invalid ? (
                <span className="text-xs font-semibold text-destructive">Digite um valor maior que zero.</span>
              ) : tooMuch ? (
                <span className="text-xs font-semibold text-destructive">O valor passa do que falta ({formatBRL(remaining)}).</span>
              ) : (
                <span className="text-xs font-semibold text-muted-foreground">
                  {after <= 0 ? 'Com esse valor o fiado fica quitado.' : `Depois disso ainda faltam ${formatBRL(after)}.`}
                </span>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <Label>Como a cliente pagou?</Label>
              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Forma de pagamento do recebimento">
                {PAYMENT_METHODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethod(m)}
                    aria-pressed={method === m}
                    className={`h-10 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                      method === m
                        ? 'border-brand-purple bg-brand-purple text-brand-purple-foreground shadow-sm'
                        : 'border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {method === 'Dinheiro' && (
                <span className="text-[11px] font-medium text-muted-foreground">Esse valor entra na conta do dinheiro da gaveta.</span>
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={saving || invalid || tooMuch}
                className="bg-amber-500 font-bold text-white hover:bg-amber-600"
              >
                {saving ? 'Registrando...' : 'Confirmar recebimento'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
