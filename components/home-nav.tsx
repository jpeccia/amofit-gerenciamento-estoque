'use client'

import {
  Home,
  ShoppingBag,
  Package,
  Wallet,
  Receipt,
  QrCode,
  LogOut,
  BarChart3,
  PlusCircle,
} from 'lucide-react'

export type HomeSection = 'resumo' | 'vender' | 'vendas' | 'estoque' | 'fiados' | 'caixa' | 'relatorios'

interface NavHandlers {
  active: HomeSection
  onResumo: () => void
  onVendas: () => void
  onEstoque: () => void
  onFiados: () => void
  onCaixa: () => void
  onRelatorios: () => void
  /** Botão central "Vender" da barra do celular: abre uma venda nova. */
  onVender: () => void
}

const ITEMS: { key: HomeSection; label: string; icon: typeof Home }[] = [
  { key: 'resumo', label: 'Resumo', icon: Home },
  { key: 'vender', label: 'Nova venda', icon: PlusCircle },
  { key: 'vendas', label: 'Vendas', icon: ShoppingBag },
  { key: 'estoque', label: 'Estoque', icon: Package },
  { key: 'fiados', label: 'Fiados', icon: Wallet },
  { key: 'caixa', label: 'Caixa', icon: Receipt },
  { key: 'relatorios', label: 'Relatórios', icon: BarChart3 },
]

function handlerFor(h: NavHandlers, key: HomeSection) {
  if (key === 'vender') return h.onVender
  if (key === 'vendas') return h.onVendas
  if (key === 'estoque') return h.onEstoque
  if (key === 'fiados') return h.onFiados
  if (key === 'caixa') return h.onCaixa
  if (key === 'relatorios') return h.onRelatorios
  return h.onResumo
}

/**
 * Fixed left sidebar navigation shown on desktop (lg+).
 */
export function HomeSidebar({
  h,
  onPix,
  onSignOut,
}: {
  h: NavHandlers
  onPix: () => void
  onSignOut: () => void
}) {
  return (
    <aside className="hidden lg:flex lg:w-60 lg:flex-col lg:gap-1 lg:border-r lg:border-border lg:bg-card lg:p-4 lg:sticky lg:top-0 lg:h-svh">
      <div className="flex items-center gap-2.5 px-2 pb-4">
        <img
          src="/logoamofit.jpeg"
          alt="AMÔFIT"
          className="h-12 w-auto object-contain mix-blend-multiply"
        />
      </div>

      {ITEMS.map(({ key, label, icon: Icon }) => {
        const isActive = h.active === key
        return (
          <button
            key={key}
            type="button"
            onClick={handlerFor(h, key)}
            className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition-colors cursor-pointer ${
              isActive
                ? 'bg-accent font-extrabold text-brand-purple'
                : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
            }`}
          >
            <Icon className="h-[18px] w-[18px] shrink-0" />
            {label}
          </button>
        )
      })}

      <div className="my-2 h-px bg-border" />

      <button
        type="button"
        onClick={onPix}
        className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground cursor-pointer"
      >
        <QrCode className="h-[18px] w-[18px] shrink-0" />
        Chave Pix
      </button>

      <button
        type="button"
        onClick={onSignOut}
        className="mt-auto flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground cursor-pointer"
      >
        <LogOut className="h-[18px] w-[18px] shrink-0" />
        Sair
      </button>

      <p className="pt-3 text-center text-[10px] font-extrabold tracking-[0.2em] text-muted-foreground/60 font-serif">
        — SE AME. SE MOVA. —
      </p>
    </aside>
  )
}

/**
 * Fixed bottom tab bar shown on mobile only (hidden on lg+). The central
 * "Vender" tab is the primary action.
 */
export function HomeBottomNav({ h }: { h: NavHandlers }) {
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 gap-1 border-t border-border bg-card/90 px-2 pt-2 backdrop-blur lg:hidden"
      style={{ paddingBottom: 'max(8px, env(safe-area-inset-bottom, 0px))' }}
    >
      <button
        type="button"
        onClick={h.onResumo}
        className={`flex flex-col items-center gap-1 rounded-xl py-1 text-[10px] font-bold ${
          h.active === 'resumo' ? 'text-brand-purple' : 'text-muted-foreground'
        }`}
      >
        <Home className="h-5 w-5" />
        Resumo
      </button>
      <button
        type="button"
        onClick={h.onEstoque}
        className={`flex flex-col items-center gap-1 rounded-xl py-1 text-[10px] font-bold ${
          h.active === 'estoque' ? 'text-brand-purple' : 'text-muted-foreground'
        }`}
      >
        <Package className="h-5 w-5" />
        Estoque
      </button>
      <button
        type="button"
        onClick={h.onVender}
        className="flex flex-col items-center gap-1 text-[10px] font-bold text-brand-purple"
      >
        <span className="-mt-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-purple to-primary text-white shadow-lg shadow-primary/25">
          <ShoppingBag className="h-5 w-5" />
        </span>
        Vender
      </button>
      <button
        type="button"
        onClick={h.onCaixa}
        className={`flex flex-col items-center gap-1 rounded-xl py-1 text-[10px] font-bold ${
          h.active === 'caixa' ? 'text-brand-purple' : 'text-muted-foreground'
        }`}
      >
        <Receipt className="h-5 w-5" />
        Caixa
      </button>
      <button
        type="button"
        onClick={h.onRelatorios}
        className={`flex flex-col items-center gap-1 rounded-xl py-1 text-[10px] font-bold ${
          h.active === 'relatorios' ? 'text-brand-purple' : 'text-muted-foreground'
        }`}
      >
        <BarChart3 className="h-5 w-5" />
        Relatórios
      </button>
    </nav>
  )
}
