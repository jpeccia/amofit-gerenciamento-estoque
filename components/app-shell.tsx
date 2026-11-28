'use client'

import type { ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { authClient } from '@/lib/auth-client'
import { HomeSidebar, HomeBottomNav, type HomeSection } from '@/components/home-nav'
import { StoreSettingsSync } from '@/components/store-settings-sync'

/** Endereços das páginas do app, para o menu levar cada item ao lugar certo. */
export const APP_ROUTES = {
  resumo: '/',
  vendas: '/vendas',
  fiados: '/vendas?aba=fiados',
  estoque: '/produtos',
  caixa: '/caixa',
  relatorios: '/?abrir=relatorios',
  vender: '/vender',
  pix: '/?abrir=pix',
} as const

/**
 * Moldura das páginas internas (Vendas, Produtos, Caixa): menu lateral no PC, barra
 * inferior no celular e um cabeçalho com "voltar ao início" no celular.
 */
export function AppShell({
  active,
  children,
  hideBottomNav = false,
}: {
  active: HomeSection
  children: ReactNode
  /** Telas com barra própria embaixo (ex.: venda) escondem a barra do menu no celular. */
  hideBottomNav?: boolean
}) {
  const router = useRouter()
  const go = (path: string) => router.push(path)

  const nav = {
    active,
    onResumo: () => go(APP_ROUTES.resumo),
    onVendas: () => go(APP_ROUTES.vendas),
    onEstoque: () => go(APP_ROUTES.estoque),
    onFiados: () => go(APP_ROUTES.fiados),
    onCaixa: () => go(APP_ROUTES.caixa),
    onRelatorios: () => go(APP_ROUTES.relatorios),
    onVender: () => go(APP_ROUTES.vender),
  }

  async function handleSignOut() {
    await authClient.signOut()
    router.push('/sign-in')
    router.refresh()
  }

  return (
    <div className="min-h-svh bg-background lg:grid lg:grid-cols-[15rem_1fr]">
      <HomeSidebar h={nav} onPix={() => go(APP_ROUTES.pix)} onSignOut={handleSignOut} />

      <div className="flex min-w-0 flex-col">
        <header className="flex items-center gap-3 border-b border-border bg-card/60 px-4 py-3 lg:hidden">
          <button
            type="button"
            onClick={() => go(APP_ROUTES.resumo)}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-border text-muted-foreground cursor-pointer"
            aria-label="Voltar ao início"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <img src="/logoamofit.jpeg" alt="AMÔFIT" className="h-10 w-auto object-contain mix-blend-multiply" />
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-28 pt-5 lg:px-8 lg:pb-12">{children}</main>
      </div>

      {!hideBottomNav && <HomeBottomNav h={nav} />}
      <StoreSettingsSync />
    </div>
  )
}
