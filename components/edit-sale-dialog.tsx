'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { ShoppingBag, Trash2, Plus, Search, Minus } from 'lucide-react'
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
import { PAYMENT_METHODS, formatBRL, formatDateTime, type Movement, type Product } from '@/lib/constants'

/**
 * A sale that may carry its grouped items.
 */
export interface EditSaleMovement extends Movement {
  items?: Movement[]
}

/**
 * One editable line in the sale. `existingId` is the sales row id for lines
 * that already exist; `null` marks a line added during this edit.
 */
interface EditLine {
  key: string
  existingId: number | null
  productId: number | null
  productName: string
  size: string
  sku: string | null
  quantity: number
  unitPrice: string
  color: string
  maxStock: number
}

export function EditSaleDialog({
  open,
  onOpenChange,
  sale,
  products,
  onUpdateSale,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  sale: EditSaleMovement | null
  products: Product[]
  onUpdateSale: (
    id: number,
    input: {
      customerName?: string | null
      paymentMethod: string
      paymentStatus: string
      installments?: number
      amountPaid?: number
      items: {
        id: number
        quantity: number
        unitPrice: number
        color?: string | null
      }[]
      removedIds?: number[]
      newItems?: {
        productId?: number | null
        quantity: number
        unitPrice: number
        color?: string | null
        name?: string
        category?: string
        size?: string
        sku?: string
      }[]
    }
  ) => Promise<void>
}) {
  const [isPending, startTransition] = useTransition()
  const [customerName, setCustomerName] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('Pix')
  const [paymentStatus, setPaymentStatus] = useState('paid')
  const [installments, setInstallments] = useState(1)
  const [amountPaid, setAmountPaid] = useState('')
  const [lines, setLines] = useState<EditLine[]>([])
  const [removedIds, setRemovedIds] = useState<number[]>([])
  const [adding, setAdding] = useState(false)
  const [search, setSearch] = useState('')

  useEffect(() => {
    if (sale && open) {
      setCustomerName(sale.customerName || '')
      setPaymentMethod(sale.paymentMethod)
      setPaymentStatus(sale.paymentStatus || 'paid')
      setInstallments(sale.installments || 1)
      setAmountPaid(
        Number(sale.amountPaid !== null && sale.amountPaid !== undefined ? sale.amountPaid : 0)
          .toString()
          .replace('.', ',')
      )
      setRemovedIds([])
      setAdding(false)
      setSearch('')

      const rawItems = sale.items && sale.items.length > 0 ? sale.items : [sale]
      setLines(
        rawItems.map((item) => {
          const prod = products.find((p) => p.id === item.productId) || null
          const mStock = prod ? prod.quantity + item.quantity : 999999
          return {
            key: `exist-${item.id}`,
            existingId: item.id,
            productId: item.productId,
            productName: item.productName,
            size: item.size,
            sku: item.sku || null,
            quantity: item.quantity,
            unitPrice: Number(item.unitPrice).toString().replace('.', ','),
            color: item.color || '',
            maxStock: mStock,
          }
        })
      )
    }
  }, [sale, open, products])

  const totalCalculated = useMemo(() => {
    return lines.reduce((sum, item) => {
      const p = Number(item.unitPrice.replace(',', '.'))
      return sum + (Number.isNaN(p) ? 0 : p) * item.quantity
    }, 0)
  }, [lines])

  const availableProducts = useMemo(() => {
    const term = search.toLowerCase().trim()
    return products
      .filter((p) => p.quantity > 0)
      .filter((p) => {
        if (!term) return true
        return (
          p.name.toLowerCase().includes(term) ||
          (p.sku ? p.sku.toLowerCase().includes(term) : false)
        )
      })
      .slice(0, 30)
  }, [products, search])

  function updateLine(key: string, patch: Partial<EditLine>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  }

  function changeQty(key: string, delta: number) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l
        const next = l.quantity + delta
        if (next < 1) return l
        if (next > l.maxStock) {
          toast.error(`Apenas ${l.maxStock} un. disponíveis para "${l.productName}".`)
          return l
        }
        return { ...l, quantity: next }
      })
    )
  }

  function removeLine(key: string) {
    setLines((prev) => {
      if (prev.length <= 1) {
        toast.error('A venda precisa ter pelo menos um item. Para cancelar tudo, use Desfazer.')
        return prev
      }
      const line = prev.find((l) => l.key === key)
      if (line && line.existingId != null) {
        setRemovedIds((r) => [...r, line.existingId as number])
      }
      return prev.filter((l) => l.key !== key)
    })
  }

  function addProduct(product: Product) {
    setLines((prev) => [
      ...prev,
      {
        key: `new-${product.id}-${Date.now()}`,
        existingId: null,
        productId: product.id,
        productName: product.name,
        size: product.size,
        sku: product.sku || null,
        quantity: 1,
        unitPrice: Number(product.price).toString().replace('.', ','),
        color: product.colors ? product.colors.split(',')[0].trim() : '',
        maxStock: product.quantity,
      },
    ])
    setSearch('')
    setAdding(false)
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!sale) return

    if (lines.length === 0) {
      return toast.error('A venda precisa ter pelo menos um item.')
    }

    for (const item of lines) {
      const priceNum = Number(item.unitPrice.replace(',', '.'))
      if (item.quantity < 1 || !Number.isInteger(item.quantity)) {
        return toast.error(`A quantidade de "${item.productName}" deve ser um inteiro ≥ 1`)
      }
      if (item.quantity > item.maxStock) {
        return toast.error(`Apenas ${item.maxStock} un. disponíveis para "${item.productName}".`)
      }
      if (Number.isNaN(priceNum) || priceNum < 0) {
        return toast.error(`Informe um preço válido para "${item.productName}"`)
      }
    }

    if (paymentStatus === 'pending' && !customerName.trim()) {
      return toast.error('Informe o nome do cliente para pagamentos pendentes')
    }

    const amtPaidNum = Number(amountPaid.replace(',', '.'))
    const finalAmountPaid =
      paymentStatus === 'paid' ? totalCalculated : Number.isNaN(amtPaidNum) ? 0 : amtPaidNum

    const existingItems = lines
      .filter((l) => l.existingId != null)
      .map((l) => ({
        id: l.existingId as number,
        quantity: l.quantity,
        unitPrice: Number(l.unitPrice.replace(',', '.')),
        color: l.color.trim() || null,
      }))

    const newItems = lines
      .filter((l) => l.existingId == null)
      .map((l) => ({
        productId: l.productId,
        quantity: l.quantity,
        unitPrice: Number(l.unitPrice.replace(',', '.')),
        color: l.color.trim() || null,
      }))

    startTransition(async () => {
      try {
        await onUpdateSale(sale.id, {
          customerName: customerName.trim() || null,
          paymentMethod,
          paymentStatus,
          installments: paymentStatus === 'pending' || paymentMethod === 'Cartão' ? installments : 1,
          amountPaid: finalAmountPaid,
          items: existingItems,
          removedIds,
          newItems,
        })
        toast.success('Venda atualizada com sucesso')
        onOpenChange(false)
      } catch (err) {
        let msg = 'Não foi possível atualizar a venda.'
        if (err instanceof Error) {
          if (err.message === 'SALES_UPDATE_409' || err.message === 'INSUFFICIENT_STOCK') {
            msg = 'Estoque insuficiente para a quantidade selecionada.'
          } else if (err.message === 'SALES_UPDATE_404' || err.message === 'SALE_NOT_FOUND') {
            msg = 'Venda ou produto não encontrado.'
          } else if (err.message === 'SALES_UPDATE_400') {
            msg = 'A venda precisa ter pelo menos um item válido.'
          } else {
            msg = `Erro: ${err.message}`
          }
        }
        toast.error(msg)
      }
    })
  }

  const isPendingPayment = paymentStatus === 'pending'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-2 mb-1">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <ShoppingBag className="h-5 w-5" />
            </div>
            <div>
              <DialogTitle>Editar Venda</DialogTitle>
              <DialogDescription>
                Ajuste os itens (quantidade, preço, cor), adicione ou remova produtos.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4 mt-2">
          {sale && (
            <div className="flex flex-col gap-1 p-2.5 bg-brand-purple/5 border border-brand-purple/15 rounded-xl text-xs">
              <div className="flex justify-between items-center text-foreground">
                <span className="font-bold text-brand-purple">📅 Data da Venda:</span>
                <span className="font-semibold">{formatDateTime(sale.createdAt)}</span>
              </div>
            </div>
          )}

          {/* EDITABLE ITEMS */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <p className="text-[10px] uppercase font-bold text-muted-foreground tracking-wider">
                Produtos da venda ({lines.length})
              </p>
              <button
                type="button"
                onClick={() => setAdding((v) => !v)}
                className="flex items-center gap-1 text-[11px] font-bold text-primary hover:underline cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                {adding ? 'Fechar' : 'Adicionar produto'}
              </button>
            </div>

            {adding && (
              <div className="p-2.5 border border-dashed border-primary/40 rounded-xl bg-primary/5 flex flex-col gap-2">
                <div className="relative">
                  <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    placeholder="Pesquisar por nome ou SKU..."
                    className="h-9 w-full rounded-md border border-input bg-background pl-8 pr-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div className="max-h-[120px] overflow-y-auto flex flex-col">
                  {availableProducts.length === 0 ? (
                    <p className="p-2 text-xs text-center text-muted-foreground">
                      Nenhum produto em estoque
                    </p>
                  ) : (
                    availableProducts.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addProduct(p)}
                        className="flex items-center justify-between px-2 py-1.5 text-left text-xs rounded hover:bg-muted/70 cursor-pointer"
                      >
                        <span className="font-semibold">
                          {p.name} · {p.size}
                        </span>
                        <span className="text-muted-foreground">
                          {formatBRL(Number(p.price))} · {p.quantity} un.
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2">
              {lines.map((item) => (
                <div
                  key={item.key}
                  className={`flex flex-col gap-2 p-2.5 rounded-lg border ${
                    item.existingId == null
                      ? 'border-dashed border-primary/40 bg-primary/5'
                      : 'border-border/70 bg-muted/20'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-foreground truncate flex items-center gap-1.5">
                        {item.productName} ({item.size})
                        {item.existingId == null && (
                          <span className="text-[8px] bg-primary/10 text-primary border border-primary/20 px-1 rounded">
                            Novo
                          </span>
                        )}
                      </p>
                      {item.sku && (
                        <span className="text-[10px] text-muted-foreground">Ref: {item.sku}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => removeLine(item.key)}
                      className="p-1 text-destructive hover:bg-destructive/10 rounded transition-colors cursor-pointer shrink-0"
                      aria-label={`Remover ${item.productName}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 border border-border rounded-lg bg-background p-0.5">
                      <button
                        type="button"
                        onClick={() => changeQty(item.key, -1)}
                        className="h-6 w-6 flex items-center justify-center rounded hover:bg-muted cursor-pointer"
                        aria-label="Diminuir"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-5 text-center text-xs font-bold tabular-nums">{item.quantity}</span>
                      <button
                        type="button"
                        onClick={() => changeQty(item.key, 1)}
                        className="h-6 w-6 flex items-center justify-center rounded hover:bg-muted cursor-pointer"
                        aria-label="Aumentar"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>

                    <div className="flex items-center gap-1 flex-1">
                      <span className="text-[10px] text-muted-foreground">R$</span>
                      <Input
                        value={item.unitPrice}
                        onChange={(e) => updateLine(item.key, { unitPrice: e.target.value })}
                        className="h-8 text-xs"
                        inputMode="decimal"
                        aria-label={`Preço de ${item.productName}`}
                      />
                    </div>

                    <Input
                      value={item.color}
                      onChange={(e) => updateLine(item.key, { color: e.target.value })}
                      placeholder="Cor"
                      className="h-8 w-20 text-xs"
                      aria-label={`Cor de ${item.productName}`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* PAYMENT DETAILS */}
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <Label>Forma de Pagamento</Label>
              <div className="grid grid-cols-3 gap-1.5">
                {PAYMENT_METHODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPaymentMethod(m)}
                    className={`h-9 rounded-xl text-[10px] font-bold border transition-all cursor-pointer ${
                      paymentMethod === m
                        ? 'bg-brand-purple text-brand-purple-foreground border-brand-purple shadow-sm'
                        : 'bg-transparent text-muted-foreground border-border hover:bg-muted/50 hover:text-foreground'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {!PAYMENT_METHODS.includes(paymentMethod as never) && paymentMethod && (
                <span className="text-[11px] text-muted-foreground">Atual: {paymentMethod} (fica assim se não trocar)</span>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <Label>Status de Pagamento</Label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setPaymentStatus('paid')}
                  className={`h-9 rounded-xl text-[10px] font-bold border transition-all cursor-pointer ${
                    paymentStatus === 'paid'
                      ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                      : 'bg-transparent text-muted-foreground border-border hover:bg-muted/50 hover:text-foreground'
                  }`}
                >
                  Pago
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentStatus('pending')}
                  className={`h-9 rounded-xl text-[10px] font-bold border transition-all cursor-pointer ${
                    paymentStatus === 'pending'
                      ? 'bg-amber-500 text-white border-amber-500 shadow-sm dark:bg-amber-600'
                      : 'bg-transparent text-muted-foreground border-border hover:bg-muted/50 hover:text-foreground'
                  }`}
                >
                  Pendente
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="edit-customer-name">
              Nome do Cliente {isPendingPayment ? '*' : '(Opcional)'}
            </Label>
            <Input
              id="edit-customer-name"
              type="text"
              placeholder="Nome do comprador"
              className="h-9 text-xs"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </div>

          {(isPendingPayment || paymentMethod === 'Cartão') && (
            <div className="flex flex-col gap-2 p-3 rounded-xl border border-border/80 bg-muted/10">
              <Label htmlFor="edit-installments">Parcelas</Label>
              <select
                id="edit-installments"
                value={String(installments)}
                onChange={(e) => setInstallments(Number(e.target.value) || 1)}
                className="h-9 rounded-md border border-input bg-background px-2 text-xs"
              >
                {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((num) => (
                  <option key={num} value={String(num)}>
                    {num}x
                  </option>
                ))}
              </select>
            </div>
          )}

          {isPendingPayment && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="edit-amount-paid">Valor Pago até Agora (R$)</Label>
              <Input
                id="edit-amount-paid"
                placeholder="0,00"
                className="h-9 text-xs"
                value={amountPaid}
                onChange={(e) => setAmountPaid(e.target.value)}
              />
            </div>
          )}

          <div className="flex items-center justify-between rounded-xl bg-gradient-to-r from-primary/10 to-brand-purple/10 border border-primary/20 px-4 py-3 mt-1 shadow-sm">
            <div className="flex flex-col">
              <span className="text-[10px] uppercase font-bold tracking-wider text-muted-foreground">
                {isPendingPayment ? 'Valor Pago / Total' : 'Valor Total Atualizado'}
              </span>
              <span className="text-xs font-semibold text-brand-purple/80 dark:text-primary-foreground/85">
                {paymentMethod} {isPendingPayment ? 'Pendente' : 'Pago'}
                {installments > 1 && ` em ${installments}x`}
              </span>
            </div>
            <div className="flex flex-col items-end">
              <span className="font-heading text-xl font-black text-brand-purple dark:text-primary tabular-nums">
                {formatBRL(totalCalculated)}
              </span>
              {isPendingPayment && (
                <span className="text-[10px] text-emerald-600 font-bold">
                  Amortizado: {formatBRL(Number(amountPaid.replace(',', '.')) || 0)}
                </span>
              )}
            </div>
          </div>

          <DialogFooter className="mt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={isPending}
              className="bg-gradient-to-r from-brand-purple to-primary text-white font-bold cursor-pointer hover:scale-[1.01] transition-transform"
            >
              {isPending ? 'Salvando...' : 'Confirmar alterações'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
