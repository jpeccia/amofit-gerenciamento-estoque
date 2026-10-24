'use client'

import { useState, useMemo, useEffect, useTransition } from 'react'
import { Search, Plus, Minus, Pencil, Trash2, Download, FileText } from 'lucide-react'
import { toast } from 'sonner'
import { generateProductsInventoryPDF } from '@/components/report-generator'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { formatBRL, CATEGORIES, SIZES, type Product } from '@/lib/constants'

/**
 * Dialog component displaying a complete tabular representation of products in stock with pagination.
 * Allows quick inline adjustments, edits, deletion, and CSV exports.
 *
 * @param props Component properties containing products, dialog toggles, and callbacks.
 * @returns The rendered React element.
 */
export function ProductsListDialog({
  open,
  onOpenChange,
  products,
  onAdjustStock,
  onDeleteProduct,
  onEditProduct,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  products: Product[]
  onAdjustStock: (id: number, delta: number) => Promise<void>
  onDeleteProduct: (id: number) => Promise<void>
  onEditProduct: (product: Product) => void
}) {
  const [isPending, startTransition] = useTransition()
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [sizeFilter, setSizeFilter] = useState<string>('all')
  const [onlyMultiColor, setOnlyMultiColor] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const itemsPerPage = 10

  const multiColorCount = useMemo(() => {
    return products.filter((p) => p.colors && p.colors.includes(',')).length
  }, [products])

  useEffect(() => {
    setCurrentPage(1)
  }, [search, categoryFilter, sizeFilter, onlyMultiColor])

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      const matchesSearch = p.name
        .toLowerCase()
        .includes(search.toLowerCase())
      const matchesCategory =
        categoryFilter === 'all' || p.category === categoryFilter
      const matchesSize = sizeFilter === 'all' || p.size === sizeFilter
      const matchesMultiColor =
        !onlyMultiColor || (!!p.colors && p.colors.includes(','))
      return matchesSearch && matchesCategory && matchesSize && matchesMultiColor
    })
  }, [products, search, categoryFilter, sizeFilter, onlyMultiColor])

  const totalPages = Math.ceil(filteredProducts.length / itemsPerPage)

  const paginatedProducts = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage
    return filteredProducts.slice(start, start + itemsPerPage)
  }, [filteredProducts, currentPage])

  function handleAdjust(id: number, delta: number, name: string) {
    startTransition(async () => {
      try {
        await onAdjustStock(id, delta)
        toast.success(`Estoque de ${name} ajustado!`)
      } catch {
        toast.error('Erro ao ajustar estoque')
      }
    })
  }

  function handleDelete(id: number) {
    startTransition(async () => {
      try {
        await onDeleteProduct(id)
        toast.success('Produto removido do estoque')
      } catch {
        toast.error('Erro ao remover produto')
      }
    })
  }

  function handleExportCSV() {
    const headers = [
      'Referência / SKU',
      'Nome do Produto',
      'Categoria',
      'Tamanho',
      'Cores',
      'Estoque',
      'Preço de Venda (R$)',
      'Preço de Custo (R$)',
      'Margem Estimada (%)',
      'Valor Total em Estoque (R$)',
    ]

    const rows = filteredProducts.map((p) => {
      const priceNum = Number(p.price)
      const costNum = p.costPrice ? Number(p.costPrice) : null
      const margin =
        costNum !== null && priceNum > 0
          ? `${Math.round(((priceNum - costNum) / priceNum) * 100)}%`
          : '—'
      return [
        p.sku || '—',
        p.name,
        p.category,
        p.size,
        p.colors || '—',
        p.quantity,
        priceNum.toFixed(2),
        costNum !== null ? costNum.toFixed(2) : '—',
        margin,
        (priceNum * p.quantity).toFixed(2),
      ]
    })

    const csvContent = [
      headers.join(';'),
      ...rows.map((row) =>
        row
          .map((val) => {
            const str = String(val).replace(/"/g, '""')
            return `"${str}"`
          })
          .join(';')
      ),
    ].join('\n')

    const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.setAttribute('href', url)
    link.setAttribute('download', `produtos_amofit_${new Date().toISOString().slice(0, 10)}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    toast.success('CSV de produtos exportado!')
  }

  function handleExportPDF() {
    generateProductsInventoryPDF(
      filteredProducts,
      categoryFilter !== 'all' ? categoryFilter : undefined
    )
    toast.success('PDF do inventário de produtos gerado!')
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-6xl max-h-[90vh] flex flex-col gap-4 overflow-hidden">
        <DialogHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <DialogTitle className="text-brand-purple">Tabela de Produtos</DialogTitle>
            <DialogDescription>
              Visualize e gerencie a lista completa de peças cadastradas no estoque da Amo Fit.
            </DialogDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={handleExportPDF}
              className="border-primary/30 text-primary hover:bg-primary/10 gap-1.5 h-9 rounded-xl shrink-0 cursor-pointer font-bold"
              title="Baixar inventário em PDF com quantidades agrupadas por categoria"
            >
              <FileText className="h-4 w-4" />
              <span>Baixar PDF</span>
            </Button>
            <Button
              size="sm"
              onClick={handleExportCSV}
              className="bg-brand-purple text-brand-purple-foreground hover:bg-brand-purple/90 gap-1.5 h-9 rounded-xl shrink-0 cursor-pointer"
            >
              <Download className="h-4 w-4" />
              <span>Exportar CSV</span>
            </Button>
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3 shrink-0">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Buscar por nome ou SKU do produto..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[130px] flex flex-col gap-1">
              <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                Categoria
              </span>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-8 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="all">Todas as Categorias</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex-1 min-w-[110px] flex flex-col gap-1">
              <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                Tamanho
              </span>
              <select
                value={sizeFilter}
                onChange={(e) => setSizeFilter(e.target.value)}
                className="h-8 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="all">Todos os Tamanhos</option>
                {SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            {multiColorCount > 0 && (
              <Button
                size="sm"
                type="button"
                variant={onlyMultiColor ? 'default' : 'outline'}
                onClick={() => setOnlyMultiColor(!onlyMultiColor)}
                className={`h-8 text-xs font-semibold rounded-lg shrink-0 cursor-pointer ${
                  onlyMultiColor
                    ? 'bg-purple-600 text-white font-bold hover:bg-purple-700'
                    : 'border-purple-300 text-purple-700 dark:text-purple-300 dark:border-purple-800 hover:bg-purple-50 dark:hover:bg-purple-950/40'
                }`}
              >
                🎨 Cores Múltiplas ({multiColorCount})
              </Button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-x-auto overflow-y-auto min-h-0 rounded-xl border border-border bg-card">
          <table className="w-full text-left border-collapse min-w-[920px]">
            <thead>
              <tr className="border-b border-border bg-muted/30 text-muted-foreground text-xs uppercase tracking-wider font-bold">
                <th className="py-3 px-4 min-w-[200px]">Produto</th>
                <th className="py-3 px-3 w-[120px] shrink-0">Categoria</th>
                <th className="py-3 px-2 w-[70px] text-center shrink-0">Tam</th>
                <th className="py-3 px-3 w-[140px] shrink-0">Cores</th>
                <th className="py-3 px-3 w-[140px] shrink-0">Preço / Margem</th>
                <th className="py-3 px-4 w-[140px] text-center shrink-0">Ajuste Estoque</th>
                <th className="py-3 px-4 w-[90px] text-right shrink-0">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-sm">
              {filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-muted-foreground">
                    Nenhum produto localizado com os filtros atuais.
                  </td>
                </tr>
              ) : (
                paginatedProducts.map((p) => {
                  const isLow = p.quantity < 3
                  return (
                    <tr key={p.id} className="hover:bg-muted/15 transition-colors">
                      <td className="py-3.5 px-4 font-semibold text-foreground truncate">
                        <div className="flex flex-col">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span>{p.name}</span>
                            {p.quantity === 0 ? (
                              <span className="text-[9px] font-bold bg-red-500/15 text-red-600 border border-red-500/30 px-1.5 py-0.2 rounded-full dark:bg-red-950/40 dark:text-red-400">
                                Esgotado
                              </span>
                            ) : p.quantity < 3 ? (
                              <span className="text-[9px] font-bold bg-amber-500/15 text-amber-600 border border-amber-500/30 px-1.5 py-0.2 rounded-full dark:bg-amber-950/40 dark:text-amber-400">
                                Últimas {p.quantity} un.
                              </span>
                            ) : null}
                          </div>
                          {p.sku && (
                            <span className="text-[10px] text-muted-foreground font-mono font-normal">
                              Ref: {p.sku}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 text-muted-foreground text-xs truncate w-[120px] shrink-0">
                        {p.category}
                      </td>
                      <td className="py-3.5 px-2 text-center w-[70px] shrink-0">
                        <Badge variant="outline" className="font-semibold">
                          {p.size}
                        </Badge>
                      </td>
                      <td className="py-3.5 px-3 text-xs text-muted-foreground w-[140px] shrink-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>{p.colors || '—'}</span>
                          {p.colors && p.colors.includes(',') && (
                            <span className="text-[9px] font-bold bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20 px-1.5 py-0.2 rounded-full shrink-0">
                              Múltiplas
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 font-medium text-foreground w-[140px] shrink-0 whitespace-nowrap">
                        <div className="flex flex-col">
                          <span>{formatBRL(Number(p.price))}</span>
                          {p.costPrice && (
                            <div className="flex items-center gap-1 text-[10px] text-muted-foreground flex-wrap">
                              <span>Custo: {formatBRL(Number(p.costPrice))}</span>
                              {Number(p.price) > 0 && (
                                <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                                  ({Math.round(((Number(p.price) - Number(p.costPrice)) / Number(p.price)) * 100)}%)
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 w-[140px] shrink-0 whitespace-nowrap">
                        <div className="flex items-center justify-center gap-2">
                          <Button
                            size="icon"
                            variant="outline"
                            className="h-7 w-7 rounded-full hover:bg-muted"
                            onClick={() => handleAdjust(p.id, -1, p.name)}
                            disabled={isPending || p.quantity === 0}
                            aria-label="Diminuir"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </Button>
                          <span className={`w-8 text-center font-bold text-sm ${p.quantity === 0 ? 'text-destructive font-black' : p.quantity < 3 ? 'text-amber-600 dark:text-amber-400 font-black' : 'text-foreground'}`}>
                            {p.quantity}
                          </span>
                          <Button
                            size="icon"
                            className="h-7 w-7 rounded-full bg-brand-purple text-brand-purple-foreground hover:bg-brand-purple/90"
                            onClick={() => handleAdjust(p.id, 1, p.name)}
                            disabled={isPending}
                            aria-label="Aumentar"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right w-[90px] shrink-0 whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-muted-foreground hover:text-brand-purple hover:bg-brand-purple/10 rounded-lg"
                            onClick={() => {
                              onEditProduct(p)
                              onOpenChange(false)
                            }}
                            disabled={isPending}
                            aria-label="Editar"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg"
                            onClick={() => handleDelete(p.id)}
                            disabled={isPending}
                            aria-label="Remover"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border/65 pt-3 shrink-0">
            <p className="text-xs text-muted-foreground font-semibold">
              Página {currentPage} de {totalPages}
            </p>
            <div className="flex gap-1.5">
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
                className="h-8 text-xs font-bold rounded-lg border-border"
              >
                Anterior
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage === totalPages}
                onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))}
                className="h-8 text-xs font-bold rounded-lg border-border"
              >
                Próximo
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
