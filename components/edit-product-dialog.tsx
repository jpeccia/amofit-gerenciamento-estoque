'use client'

import { useEffect, useState, useTransition } from 'react'
import { toast } from 'sonner'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CATEGORIES, SIZES, type Product } from '@/lib/constants'
import { PricingFormulaAssistant } from '@/components/pricing-formula-assistant'

/**
 * Dialog component to edit properties of an existing product in the stock list.
 *
 * @param props Component properties containing dialog open states, targeted product, and update callback.
 * @returns The rendered React element.
 */
export function EditProductDialog({
  open,
  onOpenChange,
  product,
  onUpdateProduct,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  product: Product | null
  onUpdateProduct: (
    id: number,
    input: {
      name: string
      category: string
      size: string
      price: number
      costPrice?: number | null
      colors?: string
      sku?: string
    }
  ) => Promise<void>
}) {
  const [isPending, startTransition] = useTransition()
  const [name, setName] = useState('')
  const [category, setCategory] = useState<string>(CATEGORIES[0])
  const [size, setSize] = useState<string>('M')
  const [price, setPrice] = useState('')
  const [costPrice, setCostPrice] = useState('')
  const [colors, setColors] = useState('')
  const [sku, setSku] = useState('')

  useEffect(() => {
    if (product) {
      setName(product.name)
      setCategory(product.category)
      setSize(product.size)
      setPrice(Number(product.price).toString().replace('.', ','))
      setCostPrice(
        product.costPrice ? Number(product.costPrice).toString().replace('.', ',') : ''
      )
      setColors(product.colors || '')
      setSku(product.sku || '')
    }
  }, [product, open])

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!product) return

    const priceNum = Number(price.replace(',', '.'))
    if (!name.trim()) {
      return toast.error('Informe o nome do produto')
    }
    if (Number.isNaN(priceNum) || priceNum < 0) {
      return toast.error('Informe um preço de venda válido')
    }

    const costPriceNum = costPrice.trim() ? Number(costPrice.replace(',', '.')) : null
    if (costPriceNum !== null && (Number.isNaN(costPriceNum) || costPriceNum < 0)) {
      return toast.error('Informe um preço de custo válido')
    }

    startTransition(async () => {
      try {
        await onUpdateProduct(product.id, {
          name,
          category,
          size,
          price: priceNum,
          costPrice: costPriceNum,
          colors: colors.trim() || undefined,
          sku: sku.trim() || undefined,
        })
        toast.success('Produto atualizado com sucesso')
        onOpenChange(false)
      } catch {
        toast.error('Não foi possível atualizar o produto')
      }
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Editar produto</DialogTitle>
          <DialogDescription>
            Altere as informações desta peça no seu estoque.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="edit-product-name">Nome do produto</Label>
            <Input
              id="edit-product-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Legging Power"
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <Label>Categoria</Label>
              <Select
                value={category}
                onValueChange={(v) => setCategory(v ?? CATEGORIES[0])}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-2">
              <Label>Tamanho</Label>
              <Select value={size} onValueChange={(v) => setSize(v ?? 'M')}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SIZES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="edit-product-cost">Preço Custo (R$)</Label>
                <span className="text-[10px] text-muted-foreground font-medium">Opcional</span>
              </div>
              <Input
                id="edit-product-cost"
                inputMode="decimal"
                value={costPrice}
                onChange={(e) => setCostPrice(e.target.value)}
                placeholder="0,00"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="edit-product-price">Preço Venda (R$)</Label>
              <Input
                id="edit-product-price"
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="0,00"
              />
            </div>
          </div>

          <PricingFormulaAssistant
            costPriceStr={costPrice}
            onApplyPrice={setPrice}
            currentPriceStr={price}
          />

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="edit-product-sku">Referência / SKU</Label>
              <Input
                id="edit-product-sku"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                placeholder="Ex: LEG001"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="edit-product-colors">Cores disponíveis</Label>
              <Input
                id="edit-product-colors"
                value={colors}
                onChange={(e) => setColors(e.target.value)}
                placeholder="Ex: Preto, Azul"
              />
            </div>
          </div>

          <DialogFooter className="mt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={isPending} className="cursor-pointer">
              {isPending ? 'Salvando...' : 'Salvar Alterações'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
