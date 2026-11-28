'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Download,


  Loader2,
  Minus,
  Plus,
  ScanLine,
  Search,
  Share2,
  ShoppingBag,
  Sparkles,
  Ticket,
  Trash2,
} from 'lucide-react'
import { CATEGORIES, SIZES, formatBRL, type Product } from '@/lib/constants'
import { groupByModel } from '@/lib/product-models'
import { parseMoneyBR } from '@/lib/cash-math'
import { registerSale } from '@/app/actions/sales'
import type { StoreCredit } from '@/app/actions/credits'
import {
  generateReceiptPDF,
  receiptFileName,
  receiptMessage,
  receiptText,
  shareReceipt,
  downloadBlob,
  type ReceiptData,
} from '@/components/receipt-generator'
import { APP_ROUTES } from '@/components/app-shell'
import { CustomerPicker } from '@/components/customer-picker'
import { TagScanner } from '@/components/tag-scanner'
import type { BarcodeMap } from '@/app/actions/barcodes'
import { normalizeName } from '@/lib/customers'
import { formatPhoneBR, normalizePhoneBR, whatsappUrl } from '@/lib/phone'
import type { CustomerSummary } from '@/lib/customers'

type Method = 'Pix' | 'Cartão' | 'Dinheiro' | 'Fiado'
type PayLater = 'Pix' | 'Cartão' | 'Dinheiro'

interface CartLine {
  id: string
  productId: number | null
  quantity: number
  color?: string
  // item avulso (sem estoque)
  name?: string
  category?: string
  size?: string
  price?: number
}

const METHODS: Method[] = ['Pix', 'Cartão', 'Dinheiro', 'Fiado']
const INSTALLMENTS = [1, 2, 3, 4, 5, 6, 10, 12]
const TZ = 'America/Sao_Paulo'
const fmtDate = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' })

const colorsOf = (p: Product) => (p.colors ? p.colors.split(',').map((c) => c.trim()).filter(Boolean) : [])
const norm = (s: string) => s.trim().toLowerCase()

/**
 * Página de venda: vitrine por modelo (toca no tamanho e entra na cesta) e pagamento.
 * No celular são 2 passos (cesta → pagamento); no PC os dois ficam lado a lado.
 */
export function SaleScreen({
  products,
  credits,
  customers = [],
  barcodes = {},
  initialCreditId = null,
}: {
  products: Product[]
  /** Vales-troca da loja (só os ativos com saldo aparecem para usar). */
  credits: StoreCredit[]
  /** Clientes que já compraram (para a busca de cliente). */
  customers?: CustomerSummary[]
  /** Códigos de etiqueta já ligados a peças (código → peça e cor). */
  barcodes?: BarcodeMap
  initialCreditId?: number | null
}) {
  const router = useRouter()
  const searchRef = useRef<HTMLInputElement>(null)
  const [step, setStep] = useState<'cesta' | 'pagar'>('cesta')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('Todos')
  const [cart, setCart] = useState<CartLine[]>([])

  const [method, setMethod] = useState<Method>('Pix')
  const [payLater, setPayLater] = useState<PayLater>('Pix')
  const [installments, setInstallments] = useState(1)
  const [customerName, setCustomerName] = useState('')
  // WhatsApp da cliente (opcional): vem preenchido quando ela já tem número salvo
  const [customerPhone, setCustomerPhone] = useState('')
  const [phoneTouched, setPhoneTouched] = useState(false)
  const [showCustomer, setShowCustomer] = useState(false)
  const [showDiscount, setShowDiscount] = useState(false)
  const [discountMode, setDiscountMode] = useState<'valor' | 'pct'>('valor')
  const [discountInput, setDiscountInput] = useState('')
  const [cashInput, setCashInput] = useState('')
  const [creditId, setCreditId] = useState<number | null>(null)
  const [showCredit, setShowCredit] = useState(false)
  // Pagamento dividido (ex.: Pix + Dinheiro). No modo "resto no fiado" as partes são a entrada.
  const [split, setSplit] = useState(false)
  const [parts, setParts] = useState<{ method: PayLater; amount: string }[]>([
    { method: 'Pix', amount: '' },
    { method: 'Dinheiro', amount: '' },
  ])
  const [fiadoRest, setFiadoRest] = useState(false)

  const [customOpen, setCustomOpen] = useState(false)
  const [customName, setCustomName] = useState('')
  const [customPrice, setCustomPrice] = useState('')
  const [customSize, setCustomSize] = useState<string>('M')
  const [customCategory, setCustomCategory] = useState<string>(CATEGORIES[0])
  const [customColor, setCustomColor] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [lastSale, setLastSale] = useState<ReceiptData | null>(null)
  const [receiptBlob, setReceiptBlob] = useState<Blob | null>(null)
  const [sharing, setSharing] = useState(false)
  // Na venda os valores ficam sempre à mostra (é o carrinho da cliente)
  const money = (v: number) => formatBRL(v)

  const openCredits = useMemo(() => credits.filter((c) => c.status === 'ativo' && c.balance > 0), [credits])

  // Vindo de "Usar agora" no vale: já escolhe o vale e o nome da cliente
  useEffect(() => {
    if (!initialCreditId) return
    const c = openCredits.find((x) => x.id === initialCreditId)
    if (c) {
      setCreditId(c.id)
      setShowCredit(true)
      setCustomerName(c.customerName)
      setShowCustomer(true)
    }
  }, [initialCreditId, openCredits])

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  // Ler etiqueta (opcional): códigos já conhecidos e a tela da câmera
  const [scanOpen, setScanOpen] = useState(false)
  const [barcodeMap, setBarcodeMap] = useState<BarcodeMap>(barcodes)
  useEffect(() => setBarcodeMap(barcodes), [barcodes])

  /** Peça lida na etiqueta: entra na cesta com a cor da etiqueta. Devolve false sem estoque. */
  function addScanned(p: Product, color: string | null): boolean {
    const used = cart.filter((l) => l.productId === p.id).reduce((s, l) => s + l.quantity, 0)
    if (used >= p.quantity) {
      toast.error(`Só ${p.quantity} ${p.quantity === 1 ? 'peça' : 'peças'} de ${p.name} ${p.size} em estoque.`)
      return false
    }
    const col = color || colorsOf(p)[0]
    setCart((prev) => {
      const i = prev.findIndex((l) => l.productId === p.id && (l.color || null) === (col || null))
      if (i >= 0) return prev.map((l, j) => (j === i ? { ...l, quantity: l.quantity + 1 } : l))
      // nome/preço/tamanho vão junto: peça recém-cadastrada ainda não está na lista
      return [
        ...prev,
        { id: `s-${p.id}-${Date.now()}`, productId: p.id, quantity: 1, color: col || undefined, name: p.name, size: p.size, price: Number(p.price), category: p.category },
      ]
    })
    toast.success(`${p.name} ${p.size}${col ? ` · ${col}` : ''} na cesta`)
    return true
  }
  const usedQty = (productId: number, lines = cart) =>
    lines.filter((l) => l.productId === productId).reduce((s, l) => s + l.quantity, 0)

  const models = useMemo(() => groupByModel(products, new Map()).filter((m) => m.totalQty > 0), [products])
  const filteredModels = useMemo(() => {
    const term = norm(search)
    return models.filter((m) => {
      if (category !== 'Todos' && m.category !== category) return false
      if (!term) return true
      return m.name.toLowerCase().includes(term) || m.refs.some((r) => r.toLowerCase().includes(term))
    })
  }, [models, search, category])
  const categories = useMemo(() => ['Todos', ...CATEGORIES.filter((c) => models.some((m) => m.category === c))], [models])

  // ---- Cesta ----------------------------------------------------------------

  function addProduct(p: Product) {
    setCart((prev) => {
      if (usedQty(p.id, prev) >= p.quantity) {
        toast.error(`Só ${p.quantity} ${p.quantity === 1 ? 'peça' : 'peças'} de ${p.name} ${p.size} em estoque.`)
        return prev
      }
      const i = prev.findIndex((l) => l.productId === p.id)
      if (i >= 0) return prev.map((l, j) => (j === i ? { ...l, quantity: l.quantity + 1 } : l))
      return [...prev, { id: `p-${p.id}-${Date.now()}`, productId: p.id, quantity: 1, color: colorsOf(p)[0] }]
    })
  }

  function addColorLine(p: Product) {
    setCart((prev) => {
      if (usedQty(p.id, prev) >= p.quantity) {
        toast.error('Não há mais peças desse tamanho.')
        return prev
      }
      const used = prev.filter((l) => l.productId === p.id).map((l) => l.color)
      const options = colorsOf(p)
      const next = options.find((c) => !used.includes(c)) || options[0]
      return [...prev, { id: `p-${p.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, productId: p.id, quantity: 1, color: next }]
    })
  }

  function changeQty(id: string, delta: number) {
    setCart((prev) =>
      prev
        .map((l) => {
          if (l.id !== id) return l
          const qty = l.quantity + delta
          if (qty <= 0) return null
          if (l.productId !== null) {
            const p = byId.get(l.productId)
            const others = prev.filter((x) => x.productId === l.productId && x.id !== l.id).reduce((s, x) => s + x.quantity, 0)
            if (p && qty + others > p.quantity) {
              toast.error(`Só ${p.quantity} em estoque.`)
              return l
            }
          }
          return { ...l, quantity: qty }
        })
        .filter((l): l is CartLine => l !== null)
    )
  }

  function addCustom() {
    const price = parseMoneyBR(customPrice)
    if (!customName.trim()) return toast.error('Informe o nome da peça avulsa.')
    if (!Number.isFinite(price) || price <= 0) return toast.error('Informe o preço da peça avulsa.')
    setCart((prev) => [
      ...prev,
      {
        id: `c-${Date.now()}`,
        productId: null,
        quantity: 1,
        name: customName.trim(),
        category: customCategory,
        size: customSize,
        price,
        color: customColor.trim() || undefined,
      },
    ])
    setCustomName('')
    setCustomPrice('')
    setCustomColor('')
    setCustomOpen(false)
    toast.success('Peça avulsa na cesta.')
  }

  /** Enter na busca: código exato (leitor) ou o único tamanho disponível que sobrou. */
  function handleSearchEnter() {
    const term = norm(search)
    if (!term) return
    // Leitor USB/Bluetooth: código de etiqueta já guardado entra direto, com a cor certa
    const known = barcodeMap[search.trim().replace(/\s+/g, '')]
    const kp = known ? byId.get(known.productId) : undefined
    if (known && kp) {
      if (addScanned(kp, known.color)) setSearch('')
      return
    }
    const bySku = products.find((p) => p.quantity > 0 && p.sku && norm(p.sku) === term)
    const available = filteredModels.flatMap((m) => m.items.filter((p) => p.quantity - usedQty(p.id) > 0))
    const target = bySku || (available.length === 1 ? available[0] : null)
    if (target) {
      addProduct(target)
      setSearch('')
    } else if (available.length === 0) {
      toast.error('Nada em estoque com esse nome ou código.')
    } else {
      toast.info('Toque no tamanho certo na vitrine.')
    }
  }

  const lines = useMemo(
    () =>
      cart.map((l) => {
        const p = l.productId !== null ? byId.get(l.productId) : undefined
        const unit = p ? Number(p.price) : l.price || 0
        return {
          ...l,
          product: p,
          label: p ? p.name : l.name || 'Peça avulsa',
          size: p ? p.size : l.size || '',
          unit,
          total: unit * l.quantity,
          colorOptions: p ? colorsOf(p) : [],
        }
      }),
    [cart, byId]
  )

  const pieces = lines.reduce((s, l) => s + l.quantity, 0)
  const subtotal = Math.round(lines.reduce((s, l) => s + l.total, 0) * 100) / 100

  // ---- Valores --------------------------------------------------------------

  const discountRaw = parseMoneyBR(discountInput)
  const discountInvalid =
    discountInput.trim() !== '' &&
    (!Number.isFinite(discountRaw) || discountRaw < 0 || (discountMode === 'pct' ? discountRaw > 100 : discountRaw > subtotal + 0.001))
  const discount =
    discountInvalid || !Number.isFinite(discountRaw) || discountRaw <= 0
      ? 0
      : Math.min(subtotal, Math.round((discountMode === 'pct' ? (subtotal * discountRaw) / 100 : discountRaw) * 100) / 100)
  const afterDiscount = Math.max(0, Math.round((subtotal - discount) * 100) / 100)

  const credit = creditId !== null ? openCredits.find((c) => c.id === creditId) || null : null
  const creditAmount = credit ? Math.min(credit.balance, afterDiscount) : 0
  const toPay = Math.max(0, Math.round((afterDiscount - creditAmount) * 100) / 100)

  // Partes do pagamento dividido: sem fiado, a última parte é sempre "o resto"
  const toPayCents = Math.round(toPay * 100)
  const splitParts = useMemo(() => {
    const typed = parts.map((p) => {
      const v = parseMoneyBR(p.amount)
      return { method: p.method, cents: Number.isFinite(v) && v > 0 ? Math.round(v * 100) : 0, auto: false }
    })
    if (!fiadoRest && typed.length > 0) {
      const others = typed.slice(0, -1).reduce((s, p) => s + p.cents, 0)
      typed[typed.length - 1] = { ...typed[typed.length - 1], cents: toPayCents - others, auto: true }
    }
    return typed
  }, [parts, fiadoRest, toPayCents])
  const splitSum = splitParts.reduce((s, p) => s + Math.max(0, p.cents), 0)
  const splitValid = fiadoRest
    ? splitSum <= toPayCents
    : splitParts.every((p) => p.cents > 0) && splitParts.reduce((s, p) => s + p.cents, 0) === toPayCents
  const splitMethods = Array.from(new Set(splitParts.filter((p) => p.cents > 0).map((p) => p.method)))
  const useSplit = split && toPay > 0

  // Quanto vai em dinheiro (para o troco): a venda toda, ou só a parte em dinheiro
  const cashDue = useSplit
    ? splitParts.filter((p) => p.method === 'Dinheiro').reduce((s, p) => s + Math.max(0, p.cents), 0) / 100
    : method === 'Dinheiro'
      ? toPay
      : 0
  const showCash = cashDue > 0
  const cashGiven = parseMoneyBR(cashInput)
  const change = showCash && Number.isFinite(cashGiven) && cashGiven > 0 ? Math.round((cashGiven - cashDue) * 100) / 100 : null
  const quickNotes = useMemo(() => {
    const list = [50, 100, 200].filter((v) => v >= cashDue)
    const roundUp = Math.ceil(cashDue / 10) * 10
    if (roundUp > cashDue && !list.includes(roundUp)) list.unshift(roundUp)
    return list.slice(0, 3)
  }, [cashDue])
  const showInstallments = useSplit ? splitMethods.includes('Cartão') : method === 'Cartão'

  const creditsForCustomer = useMemo(() => {
    const term = norm(customerName)
    const list = [...openCredits]
    if (term) list.sort((a, b) => Number(norm(b.customerName).includes(term)) - Number(norm(a.customerName).includes(term)))
    return list
  }, [openCredits, customerName])

  const isFiado = useSplit ? fiadoRest : method === 'Fiado'
  const fullyByCredit = credit !== null && toPay === 0
  /** O que fica devendo no fiado (depois do vale e da entrada). */
  const fiadoOwed = isFiado ? (useSplit ? Math.max(0, toPayCents - splitSum) / 100 : toPay) : 0

  // Cliente já conhecida com telefone salvo: preenche o WhatsApp (se ninguém digitou outro)
  const knownCustomer = useMemo(() => {
    const key = normalizeName(customerName)
    return key ? customers.find((c) => normalizeName(c.name) === key) || null : null
  }, [customers, customerName])
  useEffect(() => {
    if (phoneTouched) return
    setCustomerPhone(knownCustomer?.phone ? formatPhoneBR(knownCustomer.phone) : '')
  }, [knownCustomer, phoneTouched])
  const phoneDigits = normalizePhoneBR(customerPhone)
  const phoneInvalid = customerPhone.trim() !== '' && !phoneDigits
  // Abrir o WhatsApp dela com o comprovante logo depois de confirmar (vem marcado quando há número)
  const [sendOnConfirm, setSendOnConfirm] = useState(true)
  /** Depois de confirmar: o WhatsApp abriu com o comprovante, ou o navegador bloqueou. */
  const [autoSent, setAutoSent] = useState<'opened' | 'blocked' | null>(null)
  const canAutoSend = !!customerName.trim() && !!phoneDigits

  const phoneField = customerName.trim() ? (
    <div className="flex flex-col gap-1.5">
      <label className="flex flex-col gap-1 text-xs font-extrabold text-muted-foreground">
        WhatsApp da cliente (opcional)
        <input
          value={customerPhone}
          onChange={(e) => {
            setCustomerPhone(e.target.value)
            setPhoneTouched(true)
          }}
          inputMode="tel"
          autoComplete="off"
          placeholder="(11) 98765-4321"
          className={`h-11 rounded-lg border bg-background px-3 text-sm font-normal text-foreground ${phoneInvalid ? 'border-destructive' : 'border-input'}`}
        />
      </label>
      {phoneInvalid ? (
        <span className="text-[11px] font-semibold text-destructive">Confira o número: DDD + número (ou deixe em branco).</span>
      ) : knownCustomer?.phone && !phoneTouched ? (
        <span className="text-[11px] text-muted-foreground">Número salvo da cliente.</span>
      ) : phoneDigits ? (
        <span className="text-[11px] text-muted-foreground">Fica salvo para cobrar e mandar comprovante depois.</span>
      ) : null}
    </div>
  ) : null

  /** "Usar vale" a partir da cliente escolhida na busca. */
  function pickCreditOf(id: number) {
    setCreditId(id)
    setShowCredit(true)
  }

  // ---- Finalizar --------------------------------------------------------------

  function resetAll() {
    setStep('cesta')
    setSearch('')
    setCart([])
    setMethod('Pix')
    setPayLater('Pix')
    setInstallments(1)
    setCustomerName('')
    setCustomerPhone('')
    setPhoneTouched(false)
    setShowCustomer(false)
    setShowDiscount(false)
    setDiscountInput('')
    setCashInput('')
    setCreditId(null)
    setShowCredit(false)
    setSplit(false)
    setFiadoRest(false)
    setParts([
      { method: 'Pix', amount: '' },
      { method: 'Dinheiro', amount: '' },
    ])
    setLastSale(null)
    setReceiptBlob(null)
    setAutoSent(null)
    setSendOnConfirm(true)
    setTimeout(() => searchRef.current?.focus(), 50)
  }

  async function confirm() {
    if (submitting) return
    if (lines.length === 0) return toast.error('A cesta está vazia.')
    if (isFiado && !customerName.trim()) {
      setShowCustomer(true)
      return toast.error('No fiado, informe o nome da cliente.')
    }
    if (discountInvalid) return toast.error('Confira o desconto.')
    if (phoneInvalid) return toast.error('Confira o WhatsApp da cliente (ou deixe em branco).')
    if (useSplit && !splitValid) {
      return toast.error(fiadoRest ? 'A entrada passou do total.' : 'As partes do pagamento precisam somar o total.')
    }

    const paymentMethod = fullyByCredit ? 'Vale-troca' : isFiado ? payLater : useSplit ? splitParts[0].method : method
    const realInstallments = fullyByCredit ? 1 : isFiado || showInstallments ? installments : 1
    const paidParts = useSplit && !fullyByCredit ? splitParts.filter((p) => p.cents > 0).map((p) => ({ method: p.method, amount: p.cents / 100 })) : []
    const receipt: ReceiptData = {
      date: new Date(),
      customerName: customerName.trim() || undefined,
      items: lines.map((l) => ({ name: l.label, size: l.size, color: l.color, qty: l.quantity, unitPrice: l.unit })),
      subtotal,
      discount,
      total: afterDiscount,
      paymentMethod: paidParts.length > 0 && !isFiado ? splitMethods.join(' + ') : paymentMethod,
      installments: realInstallments,
      pending: isFiado && !fullyByCredit,
      amountPaid: isFiado ? creditAmount + paidParts.reduce((s, p) => s + p.amount, 0) : afterDiscount,
      payments: paidParts.length > 0 ? paidParts : null,
      cashReceived: change !== null && change >= 0 ? cashGiven : null,
      change: change !== null && change >= 0 ? change : null,
      storeCredit: credit && creditAmount > 0 ? { code: credit.code, amount: creditAmount } : null,
    }

    // A janela do WhatsApp precisa abrir ainda no toque (depois de esperar o servidor o
    // navegador bloqueia); ela recebe o endereço com o comprovante quando a venda gravar
    const autoSend = sendOnConfirm && canAutoSend
    const waWin = autoSend ? window.open('', '_blank') : null

    setSubmitting(true)
    try {
      const res = await registerSale({
        items: cart.map((l) => ({
          productId: l.productId,
          quantity: l.quantity,
          color: l.color,
          name: l.name,
          category: l.category,
          size: l.size,
          price: l.price,
        })),
        paymentMethod,
        installments: realInstallments,
        paymentStatus: isFiado ? 'pending' : 'paid',
        customerName: customerName.trim() || undefined,
        customerPhone: (customerName.trim() && normalizePhoneBR(customerPhone)) || undefined,
        discount: discount > 0 ? discount : undefined,
        storeCredit: credit && creditAmount > 0 ? { creditId: credit.id, amount: creditAmount } : undefined,
        payments: paidParts.length > 0 ? paidParts : undefined,
      })
      if (!res.success) {
        const code = res.error?.message || ''
        const msg =
          code === 'SALES_REGISTER_409'
            ? 'Estoque insuficiente de alguma peça. Confira a cesta.'
            : code === 'SALES_REGISTER_404'
              ? 'Alguma peça não foi encontrada no estoque.'
              : code.startsWith('CREDIT_')
                ? 'O vale-troca não tem saldo para isso (ou já foi usado). Escolha de novo.'
                : code === 'PAYMENTS_MISMATCH'
                  ? 'As partes do pagamento não batem com o total.'
                : code === 'AUTH_003'
                  ? 'Sessão expirada. Entre de novo.'
                  : 'Não foi possível registrar a venda.'
        toast.error(msg)
        waWin?.close()
        return
      }
      if (autoSend) {
        const url = whatsappUrl(phoneDigits, receiptText(receipt))
        if (waWin) {
          waWin.location.href = url
          setAutoSent('opened')
        } else {
          setAutoSent('blocked')
        }
      } else {
        setAutoSent(null)
      }
      setLastSale(receipt)
      setReceiptBlob(null)
      generateReceiptPDF(receipt)
        .then(setReceiptBlob)
        .catch(() => toast.error('Não foi possível gerar o comprovante.'))
      router.refresh()
    } catch {
      toast.error('Não foi possível registrar a venda.')
      waWin?.close()
    } finally {
      setSubmitting(false)
    }
  }

  async function sendReceipt() {
    if (!lastSale || !receiptBlob) return
    setSharing(true)
    try {
      const r = await shareReceipt(receiptBlob, receiptFileName(lastSale.date), receiptMessage(lastSale), normalizePhoneBR(customerPhone))
      if (r === 'fallback') toast.info('PDF baixado. Anexe na conversa do WhatsApp que abriu.')
    } catch {
      toast.error('Não foi possível enviar o comprovante.')
    } finally {
      setSharing(false)
    }
  }

  // ---- Venda concluída --------------------------------------------------------

  if (lastSale) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-4 py-6 text-center">
        <CheckCircle2 className="h-16 w-16 text-emerald-500" />
        <div>
          <p className="font-heading text-xl font-extrabold">Venda registrada</p>
          <p className="font-heading text-4xl font-black tabular-nums text-brand-purple">{money(lastSale.total)}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {lastSale.paymentMethod}
            {lastSale.installments > 1 ? ` em ${lastSale.installments}x` : ''}
            {lastSale.pending ? ' · fiado' : ''}
            {lastSale.discount > 0 ? ` · desconto de ${money(lastSale.discount)}` : ''}
            {lastSale.storeCredit ? ` · vale ${money(lastSale.storeCredit.amount)}` : ''}
          </p>
          {lastSale.change != null && (
            <p className="mt-2 text-lg font-extrabold text-emerald-600 dark:text-emerald-400">Troco: {money(lastSale.change)}</p>
          )}
        </div>
        {autoSent === 'opened' && (
          <p className="w-full rounded-xl bg-emerald-500/10 p-3 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
            O WhatsApp dela abriu com o comprovante escrito. É só tocar em enviar lá.
          </p>
        )}
        {autoSent === 'blocked' && (
          <button
            type="button"
            onClick={() => window.open(whatsappUrl(phoneDigits, receiptText(lastSale)), '_blank')}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 font-bold text-emerald-700 cursor-pointer dark:text-emerald-400"
          >
            <Share2 className="h-4 w-4" />
            Abrir o WhatsApp dela com o comprovante
          </button>
        )}
        <div className="grid w-full gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={sendReceipt}
            disabled={!receiptBlob || sharing}
            className="flex h-12 items-center justify-center gap-2 rounded-xl bg-emerald-600 font-bold text-white cursor-pointer disabled:opacity-60"
          >
            {receiptBlob && !sharing ? <Share2 className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />}
            Enviar comprovante
          </button>
          <button
            type="button"
            onClick={() => receiptBlob && downloadBlob(receiptBlob, receiptFileName(lastSale.date))}
            disabled={!receiptBlob}
            className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card font-bold cursor-pointer disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            Baixar PDF
          </button>
          <button
            type="button"
            onClick={resetAll}
            className="h-12 rounded-xl bg-brand-purple font-bold text-brand-purple-foreground cursor-pointer"
          >
            Nova venda
          </button>
          <button
            type="button"
            onClick={() => router.push(APP_ROUTES.vendas)}
            className="h-12 rounded-xl border border-border bg-card font-bold cursor-pointer"
          >
            Ver vendas
          </button>
        </div>
        <p className="text-[11px] text-muted-foreground">O comprovante não é documento fiscal.</p>
      </div>
    )
  }

  // ---- Peças da tela ------------------------------------------------------------

  const cartList = (
    <div className="flex flex-col gap-2">
      {lines.map((l) => (
        <div
          key={l.id}
          className={`flex flex-col gap-2 rounded-xl border p-3 ${l.product ? 'border-border bg-card' : 'border-dashed border-primary/40 bg-primary/5'}`}
        >
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold">
                {l.label} · {l.size}
                {!l.product && <span className="ml-1.5 rounded bg-primary/15 px-1 text-[10px] font-bold text-primary">avulsa</span>}
              </p>
              <p className="text-xs text-muted-foreground">{money(l.unit)} cada</p>
            </div>
            <div className="flex items-center gap-1 rounded-xl border border-border p-0.5">
              <button
                type="button"
                onClick={() => changeQty(l.id, -1)}
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted cursor-pointer"
                aria-label={`Menos uma ${l.label}`}
              >
                <Minus className="h-4 w-4" />
              </button>
              <span className="w-6 text-center font-heading text-sm font-extrabold tabular-nums">{l.quantity}</span>
              <button
                type="button"
                onClick={() => changeQty(l.id, 1)}
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted cursor-pointer"
                aria-label={`Mais uma ${l.label}`}
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
            <span className="w-20 shrink-0 text-right text-sm font-extrabold tabular-nums">{money(l.total)}</span>
            <button
              type="button"
              onClick={() => setCart((prev) => prev.filter((x) => x.id !== l.id))}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-destructive hover:bg-destructive/10 cursor-pointer"
              aria-label={`Tirar ${l.label} da cesta`}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          {l.colorOptions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {l.colorOptions.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCart((prev) => prev.map((x) => (x.id === l.id ? { ...x, color: c } : x)))}
                  aria-pressed={l.color === c}
                  className={`h-8 rounded-lg border px-3 text-xs font-bold cursor-pointer ${
                    l.color === c ? 'border-brand-purple bg-brand-purple text-brand-purple-foreground' : 'border-border bg-background text-muted-foreground'
                  }`}
                >
                  {c}
                </button>
              ))}
              {l.product && l.product.quantity - usedQty(l.product.id) > 0 && l.colorOptions.length > 1 && (
                <button
                  type="button"
                  onClick={() => l.product && addColorLine(l.product)}
                  className="h-8 rounded-lg px-2 text-xs font-bold text-primary hover:underline cursor-pointer"
                >
                  + Outra cor
                </button>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )

  const confirmLabel = submitting
    ? 'Registrando…'
    : fullyByCredit
      ? `Confirmar · pago com vale`
      : useSplit && fiadoRest
        ? `Entrada ${money(splitSum / 100)} · fiado ${money((toPayCents - splitSum) / 100)}`
        : useSplit
          ? `Confirmar ${money(toPay)} (${splitMethods.join(' + ') || '…'})`
          : isFiado
        ? `Registrar fiado de ${money(toPay)}${installments > 1 ? ` em ${installments}x` : ''}`
        : method === 'Cartão' && installments > 1
          ? `Confirmar ${money(toPay)} em ${installments}x`
          : `Confirmar ${money(toPay)} no ${method}`

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_25rem] lg:items-start">
      {/* PASSO 1 · VITRINE */}
      <section className={`${step === 'pagar' ? 'hidden lg:flex' : 'flex'} min-w-0 flex-col gap-4`}>
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <ShoppingBag className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="font-heading text-xl font-extrabold">Nova venda</h1>
            <p className="text-xs text-muted-foreground">
              <span className="lg:hidden">Passo 1 de 2 · </span>toque no tamanho para pôr na cesta
            </p>
          </div>
        </div>

        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleSearchEnter()
                }
              }}
              placeholder="Nome, referência ou leitor de código (Enter põe na cesta)"
              aria-label="Buscar produto"
              className="h-12 w-full rounded-xl border border-input bg-card pl-10 pr-4 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
              autoFocus
            />
          </div>
          {/* Opcional: ler a etiqueta da peça com a câmera */}
          <button
            type="button"
            onClick={() => setScanOpen(true)}
            className="flex h-12 shrink-0 items-center gap-1.5 rounded-xl border border-brand-purple/40 bg-accent px-3.5 text-sm font-extrabold text-brand-purple cursor-pointer"
          >
            <ScanLine className="h-5 w-5" />
            <span className="whitespace-nowrap">Ler etiqueta</span>
          </button>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              aria-pressed={category === c}
              className={`h-9 shrink-0 rounded-full border px-3.5 text-xs font-bold cursor-pointer ${
                category === c ? 'border-brand-purple bg-brand-purple text-brand-purple-foreground' : 'border-border bg-card text-muted-foreground'
              }`}
            >
              {c}
            </button>
          ))}
        </div>

        {/* Cesta no celular (no PC ela fica na coluna do lado) */}
        {lines.length > 0 && (
          <div className="flex flex-col gap-2 lg:hidden">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
              Na cesta · {pieces} {pieces === 1 ? 'peça' : 'peças'}
            </span>
            {cartList}
          </div>
        )}

        {filteredModels.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            Nenhum modelo em estoque com essa busca.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {filteredModels.map((m) => {
              const inCart = m.items.reduce((s, p) => s + usedQty(p.id), 0)
              return (
                <div
                  key={m.key}
                  className={`flex flex-col gap-2.5 rounded-2xl border bg-card p-3.5 shadow-sm ${inCart > 0 ? 'border-brand-purple' : 'border-border'}`}
                >
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-heading text-sm font-extrabold">{m.name}</p>
                      <p className="text-xs font-bold text-brand-purple">
                        {m.minPrice === m.maxPrice ? money(m.minPrice) : `${money(m.minPrice)} a ${money(m.maxPrice)}`}
                      </p>
                    </div>
                    {inCart > 0 && (
                      <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-brand-purple px-1.5 text-xs font-extrabold text-brand-purple-foreground">
                        {inCart}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(3.4rem,1fr))] gap-1.5">
                    {m.items.map((p) => {
                      const left = p.quantity - usedQty(p.id)
                      const used = usedQty(p.id) > 0
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => addProduct(p)}
                          disabled={left <= 0}
                          aria-label={`Pôr ${m.name} ${p.size} na cesta`}
                          className={`flex h-12 flex-col items-center justify-center rounded-lg border leading-tight cursor-pointer disabled:cursor-not-allowed ${
                            left <= 0
                              ? 'border-border bg-muted text-muted-foreground/60'
                              : used
                                ? 'border-brand-purple bg-accent'
                                : 'border-border bg-background hover:border-primary/50'
                          }`}
                        >
                          <span className="text-sm font-extrabold">{p.size}</span>
                          <span className="text-[10px] font-semibold text-muted-foreground">
                            {p.quantity === 0 ? 'esgotado' : left <= 0 ? 'na cesta' : `${left} pç`}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Peça avulsa */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setCustomOpen((o) => !o)}
            aria-expanded={customOpen}
            className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-dashed border-primary/50 text-sm font-bold text-primary cursor-pointer hover:bg-primary/5"
          >
            <Sparkles className="h-4 w-4" />
            Peça fora do estoque (avulsa)
          </button>
          {customOpen && (
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-card p-3">
              <label className="col-span-2 flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Nome
                <input
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="Ex.: Top promoção"
                  className="h-10 rounded-lg border border-input bg-background px-3 text-sm font-normal text-foreground"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Preço (R$)
                <input
                  value={customPrice}
                  onChange={(e) => setCustomPrice(e.target.value)}
                  inputMode="decimal"
                  placeholder="0,00"
                  className="h-10 rounded-lg border border-input bg-background px-3 text-sm font-normal text-foreground"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Tamanho
                <select
                  value={customSize}
                  onChange={(e) => setCustomSize(e.target.value)}
                  className="h-10 rounded-lg border border-input bg-background px-2 text-sm font-normal text-foreground"
                >
                  {SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                  <option value="U">U</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Categoria
                <select
                  value={customCategory}
                  onChange={(e) => setCustomCategory(e.target.value)}
                  className="h-10 rounded-lg border border-input bg-background px-2 text-sm font-normal text-foreground"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Cor
                <input
                  value={customColor}
                  onChange={(e) => setCustomColor(e.target.value)}
                  placeholder="Opcional"
                  className="h-10 rounded-lg border border-input bg-background px-3 text-sm font-normal text-foreground"
                />
              </label>
              <button
                type="button"
                onClick={addCustom}
                className="col-span-2 h-10 rounded-lg bg-primary text-sm font-bold text-primary-foreground cursor-pointer"
              >
                Pôr na cesta
              </button>
            </div>
          )}
        </div>
      </section>

      {/* PASSO 2 · CESTA + PAGAMENTO */}
      <aside className={`${step === 'cesta' ? 'hidden lg:flex' : 'flex'} flex-col gap-4 lg:sticky lg:top-5`}>
        <button
          type="button"
          onClick={() => setStep('cesta')}
          className="flex items-center gap-1.5 self-start text-sm font-bold text-muted-foreground lg:hidden cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          Voltar para a cesta
        </button>

        <div className="hidden flex-col gap-2 lg:flex">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
            Cesta · {pieces} {pieces === 1 ? 'peça' : 'peças'}
          </span>
          {lines.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
              Toque num tamanho na vitrine ou bipe o código.
            </p>
          ) : (
            cartList
          )}
        </div>

        <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 shadow-sm">
          <div className="text-center">
            <p className="text-xs font-semibold text-muted-foreground lg:hidden">Passo 2 de 2 · pagamento</p>
            <p className="text-xs text-muted-foreground">{credit && creditAmount > 0 ? 'Falta pagar' : 'Total'}</p>
            <p className="font-heading text-4xl font-black tabular-nums text-brand-purple">{money(toPay)}</p>
            {(discount > 0 || creditAmount > 0) && (
              <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                {money(subtotal)}
                {discount > 0 ? ` − ${money(discount)} de desconto` : ''}
                {creditAmount > 0 ? ` − ${money(creditAmount)} de vale` : ''}
              </p>
            )}
          </div>

          {!fullyByCredit && useSplit && (
            <div className="flex flex-col gap-2 rounded-xl border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground">
                  {fiadoRest ? 'Entrada paga agora' : 'Pagamento dividido'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSplit(false)
                    setFiadoRest(false)
                  }}
                  className="text-xs font-bold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Uma forma só
                </button>
              </div>
              {parts.map((p, i) => {
                const computed = splitParts[i]
                const isAuto = computed?.auto
                return (
                  <div key={i} className="flex flex-col gap-1.5 rounded-lg bg-muted/40 p-2">
                    <div className="flex items-center gap-1.5">
                      {(['Pix', 'Cartão', 'Dinheiro'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setParts((prev) => prev.map((x, j) => (j === i ? { ...x, method: m } : x)))}
                          aria-pressed={p.method === m}
                          className={`h-9 flex-1 rounded-lg border-2 text-xs font-extrabold cursor-pointer ${
                            p.method === m ? 'border-brand-purple bg-brand-purple text-brand-purple-foreground' : 'border-border bg-background'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                      {parts.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setParts((prev) => prev.filter((_, j) => j !== i))}
                          className="flex h-9 w-9 items-center justify-center rounded-lg text-destructive cursor-pointer"
                          aria-label="Tirar esta parte"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                    {isAuto ? (
                      <div className="flex h-10 items-center justify-between rounded-lg border border-dashed border-border bg-background px-3 text-sm">
                        <span className="text-muted-foreground">O resto</span>
                        <strong className={`tabular-nums ${computed.cents <= 0 ? 'text-destructive' : ''}`}>
                          {computed.cents < 0 ? `passou ${money(-computed.cents / 100)}` : money(computed.cents / 100)}
                        </strong>
                      </div>
                    ) : (
                      <input
                        value={p.amount}
                        onChange={(e) => setParts((prev) => prev.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
                        inputMode="decimal"
                        placeholder="Valor (R$)"
                        aria-label={`Valor no ${p.method}`}
                        className="h-10 rounded-lg border border-input bg-background px-3 text-sm"
                      />
                    )}
                  </div>
                )
              })}
              <div className="flex flex-wrap items-center gap-2">
                {parts.length < 4 && (
                  <button
                    type="button"
                    onClick={() => setParts((prev) => [...prev.slice(0, -1), { method: 'Cartão', amount: '' }, prev[prev.length - 1]])}
                    className="h-8 rounded-lg px-2 text-xs font-bold text-primary hover:underline cursor-pointer"
                  >
                    + Outra forma
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFiadoRest((v) => !v)}
                  aria-pressed={fiadoRest}
                  className={`h-8 rounded-lg border px-2.5 text-xs font-bold cursor-pointer ${
                    fiadoRest ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300' : 'border-border text-muted-foreground'
                  }`}
                >
                  O resto fica no fiado
                </button>
              </div>
              <p className={`text-xs font-bold ${splitValid ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
                {fiadoRest
                  ? splitValid
                    ? `Entrada ${money(splitSum / 100)} · fica devendo ${money((toPayCents - splitSum) / 100)}`
                    : 'A entrada passou do total.'
                  : splitValid
                    ? `Soma certinho: ${money(toPay)}`
                    : 'As partes precisam somar o total.'}
              </p>
            </div>
          )}

          {!fullyByCredit && !useSplit && (
            <div className="grid grid-cols-2 gap-2">
              {METHODS.map((m) => {
                const on = method === m
                const fiado = m === 'Fiado'
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethod(m)}
                    aria-pressed={on}
                    className={`h-12 rounded-xl border-2 text-sm font-extrabold cursor-pointer ${
                      on
                        ? fiado
                          ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'border-brand-purple bg-brand-purple text-brand-purple-foreground'
                        : 'border-border bg-background text-foreground'
                    }`}
                  >
                    {m}
                  </button>
                )
              })}
            </div>
          )}

          {!fullyByCredit && !useSplit && (
            <button
              type="button"
              onClick={() => {
                setSplit(true)
                setFiadoRest(method === 'Fiado')
              }}
              className="-mt-2 self-start text-xs font-bold text-primary hover:underline cursor-pointer"
            >
              Dividir pagamento (ex.: Pix + dinheiro)
            </button>
          )}

          {showInstallments && !fullyByCredit && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-bold text-muted-foreground">Parcelas</span>
              <div className="flex flex-wrap gap-1.5">
                {INSTALLMENTS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setInstallments(n)}
                    aria-pressed={installments === n}
                    className={`h-10 min-w-12 rounded-lg border-2 px-2 text-sm font-bold cursor-pointer ${
                      installments === n ? 'border-brand-purple bg-accent' : 'border-border bg-background'
                    }`}
                  >
                    {n}x
                  </button>
                ))}
              </div>
              <span className="text-xs text-muted-foreground">
                {(() => {
                  const cardDue = useSplit
                    ? splitParts.filter((p) => p.method === 'Cartão').reduce((s, p) => s + Math.max(0, p.cents), 0) / 100
                    : toPay
                  return installments > 1 ? `${installments}x de ${money(cardDue / installments)} no cartão` : 'À vista no cartão'
                })()}
              </span>
            </div>
          )}

          {showCash && !fullyByCredit && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-bold text-muted-foreground">
                {useSplit ? `Ela entregou (parte em dinheiro: ${money(cashDue)})` : 'Ela entregou'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setCashInput(cashDue.toFixed(2).replace('.', ','))}
                  className="h-10 rounded-lg border-2 border-border bg-background px-3 text-sm font-bold cursor-pointer"
                >
                  Exato
                </button>
                {quickNotes.map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setCashInput(String(v))}
                    className={`h-10 rounded-lg border-2 px-3 text-sm font-bold cursor-pointer ${
                      cashGiven === v ? 'border-brand-purple bg-accent' : 'border-border bg-background'
                    }`}
                  >
                    {formatBRL(v)}
                  </button>
                ))}
                <input
                  value={cashInput}
                  onChange={(e) => setCashInput(e.target.value)}
                  inputMode="decimal"
                  placeholder="Outro valor"
                  aria-label="Valor entregue em dinheiro"
                  className="h-10 w-28 rounded-lg border border-input bg-background px-3 text-sm"
                />
              </div>
              {change !== null && (
                <div
                  className={`flex items-center justify-between rounded-xl px-3.5 py-2.5 ${
                    change >= 0 ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-destructive/10 text-destructive'
                  }`}
                >
                  <span className="text-sm font-extrabold">{change >= 0 ? 'Troco' : 'Faltam'}</span>
                  <span className="font-heading text-xl font-extrabold tabular-nums">{money(Math.abs(change))}</span>
                </div>
              )}
            </div>
          )}

          {isFiado && !fullyByCredit && (
            <div className="flex flex-col gap-2 rounded-xl bg-amber-500/10 p-3">
              <CustomerPicker
                label="Nome da cliente (obrigatório no fiado)"
                value={customerName}
                onChange={setCustomerName}
                customers={customers}
                credits={openCredits}
                activeCreditId={creditId}
                onUseCredit={pickCreditOf}
                placeholder="Buscar cliente ou digitar um nome novo"
                tone="amber"
              />
              {phoneField}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-bold text-amber-800 dark:text-amber-300">Vai pagar em</span>
                {(['Pix', 'Cartão', 'Dinheiro'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPayLater(m)}
                    aria-pressed={payLater === m}
                    className={`h-8 rounded-lg border px-2.5 text-xs font-bold cursor-pointer ${
                      payLater === m ? 'border-amber-600 bg-card text-amber-800 dark:text-amber-300' : 'border-transparent text-muted-foreground'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-bold text-amber-800 dark:text-amber-300">Em quantas vezes?</span>
                <div className="flex flex-wrap gap-1.5">
                  {INSTALLMENTS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setInstallments(n)}
                      aria-pressed={installments === n}
                      className={`h-9 min-w-11 rounded-lg border-2 px-2 text-xs font-bold cursor-pointer ${
                        installments === n ? 'border-amber-600 bg-card text-amber-800 dark:text-amber-300' : 'border-amber-500/30 bg-card/60'
                      }`}
                    >
                      {n}x
                    </button>
                  ))}
                </div>
                <span className="text-sm font-extrabold text-amber-800 dark:text-amber-300">
                  {installments > 1
                    ? `${installments}x de ${money(fiadoOwed / installments)} por mês no ${payLater}`
                    : `Paga ${money(fiadoOwed)} de uma vez no ${payLater}`}
                </span>
              </div>
            </div>
          )}

          {/* Opções recolhidas */}
          <div className="flex flex-col divide-y divide-border rounded-xl border border-border">
            <div>
              <button
                type="button"
                onClick={() => setShowDiscount((o) => !o)}
                aria-expanded={showDiscount}
                className="flex h-12 w-full items-center justify-between px-3.5 text-sm font-bold cursor-pointer"
              >
                Desconto
                <span className="flex items-center gap-1 font-semibold text-muted-foreground">
                  {discount > 0 ? `− ${money(discount)}` : 'adicionar'}
                  <ChevronDown className={`h-4 w-4 transition-transform ${showDiscount ? 'rotate-180' : ''}`} />
                </span>
              </button>
              {showDiscount && (
                <div className="flex items-center gap-2 px-3.5 pb-3">
                  <div className="inline-flex rounded-lg border border-border bg-muted p-0.5" role="group" aria-label="Tipo de desconto">
                    {(['valor', 'pct'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setDiscountMode(m)}
                        aria-pressed={discountMode === m}
                        className={`h-8 rounded-md px-3 text-xs font-bold cursor-pointer ${discountMode === m ? 'bg-card shadow-sm' : 'text-muted-foreground'}`}
                      >
                        {m === 'valor' ? 'R$' : '%'}
                      </button>
                    ))}
                  </div>
                  <input
                    value={discountInput}
                    onChange={(e) => setDiscountInput(e.target.value)}
                    inputMode="decimal"
                    placeholder={discountMode === 'valor' ? '0,00' : 'Ex.: 10'}
                    aria-label="Valor do desconto"
                    className={`h-10 flex-1 rounded-lg border bg-background px-3 text-sm ${discountInvalid ? 'border-destructive' : 'border-input'}`}
                  />
                </div>
              )}
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowCredit((o) => !o)}
                aria-expanded={showCredit}
                className="flex h-12 w-full items-center justify-between px-3.5 text-sm font-bold cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <Ticket className="h-4 w-4 text-brand-purple" />
                  Vale-troca
                </span>
                <span className="flex items-center gap-1 font-semibold text-muted-foreground">
                  {credit ? `${credit.code} · − ${money(creditAmount)}` : openCredits.length > 0 ? `${openCredits.length} em aberto` : 'nenhum'}
                  <ChevronDown className={`h-4 w-4 transition-transform ${showCredit ? 'rotate-180' : ''}`} />
                </span>
              </button>
              {showCredit && (
                <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto px-3.5 pb-3">
                  {openCredits.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Nenhum vale em aberto. Vales nascem das trocas em Vendas.</p>
                  ) : (
                    creditsForCustomer.map((c) => {
                      const expired = c.expiresAt ? new Date(c.expiresAt).getTime() < Date.now() : false
                      const on = creditId === c.id
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setCreditId(on ? null : c.id)
                            if (!on && !customerName.trim()) setCustomerName(c.customerName)
                          }}
                          aria-pressed={on}
                          className={`flex items-center gap-2 rounded-lg border-2 px-3 py-2 text-left cursor-pointer ${on ? 'border-brand-purple bg-accent' : 'border-border'}`}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-bold">{c.customerName}</span>
                            <span className={`block text-[11px] ${expired ? 'font-bold text-destructive' : 'text-muted-foreground'}`}>
                              {c.code} · {expired ? 'vencido em ' : 'vale até '}
                              {c.expiresAt ? fmtDate.format(new Date(c.expiresAt)) : '—'}
                            </span>
                          </span>
                          <span className="text-sm font-extrabold tabular-nums text-brand-purple">{money(c.balance)}</span>
                        </button>
                      )
                    })
                  )}
                </div>
              )}
            </div>

            {!isFiado && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowCustomer((o) => !o)}
                  aria-expanded={showCustomer}
                  className="flex h-12 w-full items-center justify-between px-3.5 text-sm font-bold cursor-pointer"
                >
                  Cliente
                  <span className="flex items-center gap-1 font-semibold text-muted-foreground">
                    {customerName.trim() || 'opcional'}
                    <ChevronDown className={`h-4 w-4 transition-transform ${showCustomer ? 'rotate-180' : ''}`} />
                  </span>
                </button>
                {showCustomer && (
                  <div className="px-3.5 pb-3">
                    <CustomerPicker
                      label="Cliente"
                      value={customerName}
                      onChange={setCustomerName}
                      customers={customers}
                      credits={openCredits}
                      activeCreditId={creditId}
                      onUseCredit={pickCreditOf}
                      placeholder="Buscar cliente ou digitar um nome novo"
                    />
                    <div className="mt-2">{phoneField}</div>
                  </div>
                )}
              </div>
            )}
          </div>

          {canAutoSend ? (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
              <input
                type="checkbox"
                checked={sendOnConfirm}
                onChange={(e) => setSendOnConfirm(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 accent-emerald-600"
              />
              <span className="text-sm">
                <span className="block font-bold">Enviar o comprovante no WhatsApp dela</span>
                <span className="block text-xs text-muted-foreground">
                  Ao confirmar, abre a conversa com {formatPhoneBR(phoneDigits)} e o comprovante já escrito: é só tocar em enviar.
                </span>
              </span>
            </label>
          ) : customerName.trim() ? (
            <p className="text-[11px] text-muted-foreground">Com o WhatsApp da cliente, o comprovante já sai para ela ao confirmar.</p>
          ) : null}

          <button
            type="button"
            onClick={confirm}
            disabled={submitting || lines.length === 0}
            className="hidden h-14 rounded-xl bg-brand-purple text-base font-extrabold text-brand-purple-foreground cursor-pointer disabled:opacity-50 lg:block"
          >
            {confirmLabel}
          </button>
        </div>
      </aside>

      {/* Ler etiqueta (abre só quando a pessoa toca no botão) */}
      <TagScanner
        open={scanOpen}
        onClose={() => {
          setScanOpen(false)
          router.refresh()
        }}
        products={products}
        barcodes={barcodeMap}
        cartCount={pieces}
        onAdd={(p, color) => addScanned(p, color)}
        onRemove={(p, color) =>
          // "Corrigir": a peça errada sai da cesta (uma unidade)
          setCart((prev) => {
            const i = prev.findIndex((l) => l.productId === p.id && (l.color || null) === (color || colorsOf(p)[0] || null))
            const j = i >= 0 ? i : prev.findIndex((l) => l.productId === p.id)
            if (j < 0) return prev
            return prev[j].quantity > 1
              ? prev.map((l, k) => (k === j ? { ...l, quantity: l.quantity - 1 } : l))
              : prev.filter((_, k) => k !== j)
          })
        }
        onLinked={(code, productId, color) => setBarcodeMap((m) => ({ ...m, [code]: { productId, color } }))}
        onGoPay={() => {
          setScanOpen(false)
          setStep('pagar')
          router.refresh()
          window.scrollTo({ top: 0 })
        }}
      />

      {/* Barra de baixo no celular */}
      <div
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-4 pt-3 backdrop-blur lg:hidden"
        style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom, 0px))' }}
      >
        {step === 'cesta' ? (
          <div className="flex items-center gap-3">
            <span className="flex-1">
              <span className="block text-xs text-muted-foreground">
                {pieces} {pieces === 1 ? 'peça' : 'peças'}
              </span>
              <span className="block font-heading text-2xl font-extrabold tabular-nums">{money(subtotal)}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setStep('pagar')
                window.scrollTo({ top: 0 })
              }}
              disabled={lines.length === 0}
              className="h-12 rounded-xl bg-brand-purple px-6 text-base font-extrabold text-brand-purple-foreground cursor-pointer disabled:opacity-40"
            >
              Pagamento →
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={confirm}
            disabled={submitting || lines.length === 0}
            className="h-14 w-full rounded-xl bg-brand-purple text-base font-extrabold text-brand-purple-foreground cursor-pointer disabled:opacity-50"
          >
            {confirmLabel}
          </button>
        )}
      </div>
    </div>
  )
}
