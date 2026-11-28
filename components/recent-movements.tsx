'use client'

import { useEffect, useMemo, useState } from 'react'
import { ShoppingBag, Undo2, Package, TrendingDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatBRL, type Movement } from '@/lib/constants'

const ITEMS_PER_PAGE = 3

/**
 * Format a Date object or timestamp to a readable date/time string.
 *
 * @param date The date to format.
 * @returns The formatted date/time string.
 */
function formatTime(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(date))
}

/**
 * Renders the audit trail of recent movements (sales, returns, restocks, adjustments),
 * paginated 3 per page to keep the home compact.
 *
 * @param props Component properties containing movements list.
 * @returns The rendered React element.
 */
export function RecentMovements({ movements }: { movements: Movement[] }) {
  const recentList = useMemo(() => movements.slice(0, 20), [movements])
  const [page, setPage] = useState(1)

  const totalPages = Math.max(1, Math.ceil(recentList.length / ITEMS_PER_PAGE))

  // Keep the page valid when the list shrinks (e.g. after undoing a movement)
  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const pageItems = useMemo(() => {
    const start = (page - 1) * ITEMS_PER_PAGE
    return recentList.slice(start, start + ITEMS_PER_PAGE)
  }, [recentList, page])

  if (recentList.length === 0) {
    return null
  }

  return (
    <section className="mt-6">
      <h2 className="mb-2 font-heading text-base font-bold text-brand-purple">
        Movimentações recentes
      </h2>
      <ul className="overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-border">
        {pageItems.map((m, i) => {
          const isSale = m.type === 'sale'
          const isReturn = m.type === 'return'
          const isRestock = m.type === 'restock'
          const isAdjustment = m.type === 'adjustment'

          let iconElement = null
          let iconClass = ''

          if (isSale) {
            iconElement = <ShoppingBag className="h-4 w-4" />
            iconClass = 'bg-primary/10 text-primary'
          } else if (isReturn) {
            iconElement = <Undo2 className="h-4 w-4 text-brand-purple" />
            iconClass = 'bg-accent text-accent-foreground'
          } else if (isRestock) {
            iconElement = <Package className="h-4 w-4" />
            iconClass =
              'bg-emerald-500/10 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400'
          } else if (isAdjustment) {
            iconElement = <TrendingDown className="h-4 w-4" />
            iconClass =
              'bg-amber-500/10 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400'
          }

          return (
            <li
              key={m.id}
              className={`flex items-center gap-3 px-4 py-2.5 ${
                i !== 0 ? 'border-t border-border' : ''
              }`}
            >
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${iconClass}`}
              >
                {iconElement}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">
                  {m.productName}
                  <span className="text-muted-foreground">
                    {' '}
                    · {m.size}
                    {m.color ? ` (${m.color})` : ''}
                  </span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {formatTime(m.createdAt)} · {m.quantity} un.
                  {isSale ? ` · ${m.paymentMethod}` : ''}
                </p>
              </div>
              {isSale ? (
                <span className="shrink-0 font-heading text-sm font-bold text-foreground tabular-nums">
                  {formatBRL(Number(m.total))}
                </span>
              ) : isReturn ? (
                <Badge variant="secondary" className="shrink-0">
                  Retorno
                </Badge>
              ) : isAdjustment ? (
                <Badge
                  className="shrink-0 font-bold border text-[10px] px-1.5 py-0.5 bg-amber-500/15 text-amber-600 border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-500/20"
                >
                  Baixa
                </Badge>
              ) : (
                <Badge
                  className="shrink-0 font-bold border text-[10px] px-1.5 py-0.5 bg-emerald-500/15 text-emerald-600 border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-500/20"
                >
                  Entrada
                </Badge>
              )}
            </li>
          )
        })}
      </ul>

      {totalPages > 1 && (
        <div className="mt-2 flex items-center justify-between">
          <p className="text-xs font-semibold text-muted-foreground">
            Página {page} de {totalPages}
          </p>
          <div className="flex gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={page === 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-7 rounded-lg border-border text-xs font-bold"
            >
              Anterior
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page === totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="h-7 rounded-lg border-border text-xs font-bold"
            >
              Próximo
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
