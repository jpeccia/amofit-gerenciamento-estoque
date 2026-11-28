'use client'

import { useRouter } from 'next/navigation'
import { AppShell } from '@/components/app-shell'
import { CashRegisterPanel } from '@/components/cash-register-panel'
import type { CashClosure, Movement, Summary } from '@/lib/constants'
import type { CashState } from '@/app/actions/cash'

/** Página /caixa dentro da moldura comum das páginas. */
export function CashScreen({
  summary,
  cashState,
  todayMovements,
  cashClosures,
  initialTab = 'hoje',
}: {
  summary: Summary
  cashState: CashState
  todayMovements: Movement[]
  cashClosures: CashClosure[]
  initialTab?: 'hoje' | 'historico'
}) {
  const router = useRouter()
  return (
    <AppShell active="caixa">
      <CashRegisterPanel
        summary={summary}
        cashState={cashState}
        todayMovements={todayMovements}
        cashClosures={cashClosures}
        initialTab={initialTab}
        onExit={() => router.push('/')}
      />
    </AppShell>
  )
}
