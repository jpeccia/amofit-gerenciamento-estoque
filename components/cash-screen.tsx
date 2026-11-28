'use client'

import { useRouter } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { authClient } from '@/lib/auth-client'
import { HomeSidebar, HomeBottomNav } from '@/components/home-nav'
import { CashRegisterPanel } from '@/components/cash-register-panel'
import type { CashClosure, Movement, Summary } from '@/lib/constants'
import type { CashState } from '@/app/actions/cash'

/**
 * Página /caixa: mesma casca da home (menu lateral no PC, barra inferior no celular).
 * Os outros itens do menu voltam para a home já abrindo o que foi pedido (?abrir=...).
 */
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
  const goHome = (open?: string) => router.push(open ? `/?abrir=${open}` : '/')

  const nav = {
    active: 'caixa' as const,
    onResumo: () => goHome(),
    onVendas: () => goHome('vendas'),
    onEstoque: () => goHome('estoque'),
    onFiados: () => goHome('fiados'),
    onCaixa: () => window.scrollTo({ top: 0, behavior: 'smooth' }),
    onRelatorios: () => goHome('relatorios'),
  }

  async function handleSignOut() {
    await authClient.signOut()
    router.push('/sign-in')
    router.refresh()
  }

  return (
    <div className="min-h-svh bg-background lg:grid lg:grid-cols-[15rem_1fr]">
      <HomeSidebar h={nav} onPix={() => goHome('pix')} onSignOut={handleSignOut} />

      <div className="flex min-w-0 flex-col">
        <header className="flex items-center gap-3 border-b border-border bg-card/60 px-4 py-3 lg:hidden">
          <button
            type="button"
            onClick={() => goHome()}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-border text-muted-foreground cursor-pointer"
            aria-label="Voltar ao início"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <img src="/logoamofit.jpeg" alt="AMÔFIT" className="h-10 w-auto object-contain mix-blend-multiply" />
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 pb-28 pt-5 lg:px-8 lg:pb-12">
          <CashRegisterPanel
            summary={summary}
            cashState={cashState}
            todayMovements={todayMovements}
            cashClosures={cashClosures}
            initialTab={initialTab}
            onExit={() => goHome()}
          />
        </main>
      </div>

      <HomeBottomNav h={{ ...nav, onVendas: () => goHome('vender') }} />
    </div>
  )
}
