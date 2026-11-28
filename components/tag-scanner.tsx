'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Camera, Check, Loader2, Search, X } from 'lucide-react'
import { CATEGORIES, SIZES, formatBRL, type Product } from '@/lib/constants'
import { matchTag, parseTagText, type TagInfo, type TagMatch } from '@/lib/tag-match'
import { normalizeName } from '@/lib/customers'
import { modelKey, sizeOrder } from '@/lib/product-models'
import { createProductFromTag, linkBarcode, type BarcodeMap } from '@/app/actions/barcodes'

type Step = 'scanning' | 'reading' | 'known' | 'confirm' | 'alts' | 'new' | 'done'

const FORMATS = ['code_128', 'ean_13', 'ean_8', 'code_39', 'code_93', 'itf', 'upc_a', 'upc_e', 'codabar', 'qr_code']

interface Detector {
  detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]>
}

/** Usa o leitor do próprio navegador (Android/Chrome) e, onde não tem (iPhone, Windows), a biblioteca. */
async function makeDetector(): Promise<Detector> {
  const Native = (globalThis as unknown as { BarcodeDetector?: { new (o: object): Detector; getSupportedFormats?: () => Promise<string[]> } })
    .BarcodeDetector
  if (Native?.getSupportedFormats) {
    try {
      const supported = await Native.getSupportedFormats()
      const formats = FORMATS.filter((f) => supported.includes(f))
      if (formats.length > 0) return new Native({ formats })
    } catch {
      // segue para a biblioteca
    }
  }
  const { BarcodeDetector } = await import('barcode-detector/ponyfill')
  return new BarcodeDetector({ formats: FORMATS as never }) as unknown as Detector
}

type OcrWorker = { recognize: (img: HTMLCanvasElement) => Promise<{ data: { text: string } }> }
let ocrWorkerPromise: Promise<OcrWorker> | null = null
/** Leitura do texto da etiqueta (carrega uma vez por aparelho; fica guardada no navegador). */
function getOcr(): Promise<OcrWorker> {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = import('tesseract.js')
      .then(({ createWorker }) => createWorker('por') as unknown as Promise<OcrWorker>)
      .catch((err) => {
        ocrWorkerPromise = null
        throw err
      })
  }
  return ocrWorkerPromise
}

/** Lê o texto de uma imagem, com limite de tempo (a 1ª vez baixa o leitor e pode demorar). */
async function ocrText(frame: HTMLCanvasElement, timeoutMs = 30000): Promise<string> {
  const work = getOcr().then((w) => w.recognize(frame)).then((r) => r.data.text || '')
  const timeout = new Promise<string>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs))
  return Promise.race([work, timeout])
}

/**
 * Centro da imagem (onde fica a moldura), ampliado e em preto e branco com mais contraste:
 * ajuda a ler o código e o texto com câmera de notebook ou etiqueta um pouco longe.
 */
function enhancedCrop(video: HTMLVideoElement): HTMLCanvasElement | null {
  const w = video.videoWidth
  const h = video.videoHeight
  if (!w || !h) return null
  const sx = Math.round(w * 0.1)
  const sy = Math.round(h * 0.15)
  const sw = w - sx * 2
  const sh = h - sy * 2
  const scale = Math.min(2, 1800 / sw)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(sw * scale)
  canvas.height = Math.round(sh * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.filter = 'grayscale(1) contrast(1.6)'
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** Câmera escolhida neste aparelho (guardada só no navegador dele). */
const CAMERA_KEY = 'amofit_scan_camera'
function readSavedCamera(): { id: string; label: string } | null {
  try {
    const raw = localStorage.getItem(CAMERA_KEY)
    return raw ? (JSON.parse(raw) as { id: string; label: string }) : null
  } catch {
    return null
  }
}
function writeSavedCamera(id: string, label: string) {
  try {
    if (id) localStorage.setItem(CAMERA_KEY, JSON.stringify({ id, label }))
    else localStorage.removeItem(CAMERA_KEY)
  } catch {
    // navegador sem armazenamento: só não lembra
  }
}

const colorsOf = (p: { colors?: string | null }) => (p.colors ? p.colors.split(',').map((c) => c.trim()).filter(Boolean) : [])

/**
 * Ler etiqueta (opcional, na tela de venda): câmera em tela cheia. Código já conhecido
 * entra direto na cesta; código novo lê o texto da etiqueta (REF, TAM, COR), mostra a
 * peça encontrada e pede confirmação antes de guardar o código.
 */
export function TagScanner({
  open,
  onClose,
  products,
  barcodes,
  cartCount,
  onAdd,
  onLinked,
  onGoPay,
  onRemove,
  mode = 'venda',
}: {
  open: boolean
  onClose: () => void
  products: Product[]
  barcodes: BarcodeMap
  /** Venda: peças na cesta. Estoque: etiquetas lidas. */
  cartCount: number
  /**
   * Venda: põe na cesta (false = sem estoque).
   * Estoque: soma +1 quando `stockAdd` (false = não conseguiu).
   */
  onAdd: (product: Product, color: string | null, opts: { stockAdd: boolean }) => boolean | Promise<boolean>
  onLinked: (code: string, productId: number, color: string | null) => void
  /** Botão final: "Ir para o pagamento" (venda) ou "Terminar" (estoque). */
  onGoPay: () => void
  /** "Corrigir": desfaz o que a leitura fez (tira da cesta, ou tira o +1 do estoque). */
  onRemove?: (product: Product, color: string | null, opts: { stockAdd: boolean }) => void | Promise<void>
  /** 'estoque' = em Produtos: ligar etiquetas e, se quiser, somar no estoque. */
  mode?: 'venda' | 'estoque'
}) {
  const isStock = mode === 'estoque'
  // Em Produtos: cada leitura só liga a etiqueta, ou também soma 1 peça no estoque
  const [stockAdd, setStockAdd] = useState(false)
  const failMsg = (p: Product) =>
    isStock ? `Não foi possível somar ${p.name} ${p.size} no estoque.` : `${p.name} ${p.size} está sem estoque.`
  const txt = isStock
    ? {
        title: 'Ler etiquetas',
        counter: 'Lidas',
        hint: stockAdd
          ? 'Cada etiqueta lida soma 1 peça no estoque. Código novo: o app lê a etiqueta e pergunta qual é a peça.'
          : 'Cada etiqueta fica ligada à peça, para a venda reconhecer depois. O estoque não muda.',
        added: stockAdd ? '+1 no estoque' : 'Etiqueta ligada',
        known: stockAdd ? 'Código já conhecido' : 'Esta etiqueta já era desta peça',
        confirm: stockAdd ? 'É essa · ligar e somar +1' : 'É essa · ligar etiqueta',
        create: 'Cadastrar peça (1 no estoque)',
        createNote: 'Entra no estoque com 1 peça (a que está na mão). Depois ajuste em Produtos.',
        finish: 'Terminar',
        linkedFail: 'O código não foi guardado agora. Tente de novo.',
      }
    : {
        title: 'Ler etiqueta',
        counter: 'Cesta',
        hint: 'Código já conhecido entra direto na cesta. Código novo: o app lê a etiqueta e pergunta qual é a peça.',
        added: 'Entrou na cesta',
        known: 'Código já conhecido',
        confirm: 'É essa · pôr na cesta',
        create: 'Cadastrar e pôr na cesta',
        createNote: 'Entra no estoque com 1 peça (a que está sendo vendida). Depois ajuste em Produtos.',
        finish: 'Ir para o pagamento',
        linkedFail: 'Entrou na cesta, mas o código não foi guardado agora.',
      }
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const detectorRef = useRef<Detector | null>(null)
  const busyRef = useRef(false)
  const [step, setStep] = useState<Step>('scanning')
  const [camError, setCamError] = useState<string | null>(null)
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([])
  const [cameraId, setCameraId] = useState<string>('')
  const [code, setCode] = useState('')
  const [manual, setManual] = useState('')
  const [tag, setTag] = useState<TagInfo | null>(null)
  const [matches, setMatches] = useState<TagMatch[]>([])
  const [pick, setPick] = useState<{ product: Product; color: string | null } | null>(null)
  const [added, setAdded] = useState<{ product: Product; color: string | null } | null>(null)
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  // Tamanho confirmado (lido na etiqueta ou tocado pela pessoa)
  const [sizeChosen, setSizeChosen] = useState(true)
  const [form, setForm] = useState({ name: '', sku: '', size: 'M', color: '', price: '', category: CATEGORIES[0] as string })

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  // ---- Câmera ------------------------------------------------------------------------
  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const startCamera = useCallback(
    async (deviceId?: string) => {
      stopCamera()
      setCamError(null)
      const openStream = (video: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ video, audio: false })
      const fallback: MediaTrackConstraints = { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('sem câmera')
        let stream: MediaStream
        let usedSaved = false
        if (deviceId) {
          try {
            stream = await openStream({ deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } })
            usedSaved = true
          } catch {
            // A câmera lembrada não está ligada agora (ex.: celular desconectado): usa a normal
            stream = await openStream(fallback)
          }
        } else {
          stream = await openStream(fallback)
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
        setCameras(devices)
        if (deviceId && !usedSaved) {
          // O id pode mudar; tenta achar a mesma câmera pelo nome e abre ela
          const saved = readSavedCamera()
          const same = saved?.label ? devices.find((d) => d.label === saved.label) : undefined
          if (same && same.deviceId !== deviceId) {
            writeSavedCamera(same.deviceId, same.label)
            setCameraId(same.deviceId)
            stream.getTracks().forEach((t) => t.stop())
            const again = await openStream({ deviceId: { exact: same.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } })
            streamRef.current = again
            if (videoRef.current) {
              videoRef.current.srcObject = again
              await videoRef.current.play().catch(() => {})
            }
          } else {
            setCameraId('')
          }
        }
      } catch {
        setCamError('Não foi possível abrir a câmera. Libere o acesso no navegador ou digite o número da etiqueta abaixo.')
      }
    },
    [stopCamera]
  )

  useEffect(() => {
    if (!open) {
      stopCamera()
      return
    }
    setStep('scanning')
    // Abre direto a câmera escolhida da última vez neste aparelho (ex.: celular como webcam)
    const saved = readSavedCamera()
    setCameraId(saved?.id || '')
    startCamera(saved?.id || undefined)
    return () => stopCamera()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // ---- O que fazer com um código lido ----------------------------------------------
  // Cada leitura tem um número: se a pessoa "pular", a leitura de texto que chegar depois é ignorada
  const readRunRef = useRef(0)
  const handleCode = useCallback(
    async (raw: string, frame: HTMLCanvasElement | null, preInfo?: TagInfo) => {
      const c = raw.trim().replace(/\s+/g, '')
      if (!c && !preInfo) return
      setCode(c)
      navigator.vibrate?.(60)
      const known = c ? barcodes[c] : undefined
      const kp = known ? byId.get(known.productId) : undefined
      if (known && kp) {
        if (await onAdd(kp, known.color, { stockAdd })) {
          setAdded({ product: kp, color: known.color })
          setStep('known')
        } else {
          toast.error(failMsg(kp))
          setStep('scanning')
        }
        return
      }
      // Código novo: lê o texto da etiqueta para achar a peça
      setStep('reading')
      const run = ++readRunRef.current
      let info: TagInfo = preInfo || { name: null, color: null, ref: null, size: null }
      if (!preInfo && frame) {
        try {
          const text = await ocrText(frame)
          info = parseTagText(text)
        } catch {
          // sem leitura de texto: a pessoa escolhe a peça
        }
      }
      if (run !== readRunRef.current) return // a pessoa pulou
      setTag(info)
      const found = matchTag(info, products)
      setMatches(found)
      // Tamanho lido e existente no app: já vem escolhido; senão a pessoa toca no tamanho
      setSizeChosen(!!info.size && found.some((m) => m.sizeOk))
      if (found.length > 0) {
        const p = byId.get(found[0].product.id)!
        setPick({ product: p, color: found[0].color })
        setStep('confirm')
      } else if (info.ref || info.name) {
        setForm({
          name: info.name || '',
          sku: info.ref || '',
          size: info.size && (SIZES as readonly string[]).includes(info.size) ? info.size : 'M',
          color: info.color || '',
          price: '',
          category: CATEGORIES[0],
        })
        setStep('new')
      } else {
        setStep('alts')
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [barcodes, byId, onAdd, products, stockAdd]
  )

  // ---- Laço de leitura ----------------------------------------------------------------
  useEffect(() => {
    if (!open || step !== 'scanning') return
    let stopped = false
    let n = 0
    const tick = async () => {
      if (stopped || busyRef.current) return
      const video = videoRef.current
      if (!video || video.readyState < 2) return
      busyRef.current = true
      try {
        if (!detectorRef.current) detectorRef.current = await makeDetector()
        n++
        // Alterna: imagem inteira e o centro recortado, ampliado e com mais contraste
        // (ajuda câmera de notebook e etiqueta mais longe)
        const crop = n % 2 === 0 ? enhancedCrop(video) : null
        const found = await detectorRef.current.detect(crop || video)
        const value = found.find((f) => f.rawValue)?.rawValue
        if (value && !stopped) {
          stopped = true
          // Guarda a imagem da etiqueta para ler o texto, se o código for novo
          await handleCode(value, crop || enhancedCrop(video))
        }
      } catch {
        // tenta de novo no próximo ciclo
      } finally {
        busyRef.current = false
      }
    }
    const id = window.setInterval(tick, 300)
    return () => {
      stopped = true
      window.clearInterval(id)
    }
  }, [open, step, handleCode])

  /** "Ler pela foto agora": lê o texto (inclusive o número embaixo das barras) sem esperar o código de barras. */
  async function readFromPhoto() {
    const video = videoRef.current
    if (!video || video.readyState < 2) return
    const frame = enhancedCrop(video)
    if (!frame) return
    setStep('reading')
    const run = ++readRunRef.current
    try {
      const info = parseTagText(await ocrText(frame))
      if (run !== readRunRef.current) return
      if (!info.code && !info.ref && !info.name) {
        toast.info('Não consegui ler a etiqueta. Aproxime e segure parado, ou digite o número.')
        setStep('scanning')
        return
      }
      await handleCode(info.code || '', frame, info)
    } catch {
      if (run !== readRunRef.current) return
      toast.error('Não foi possível ler a etiqueta agora.')
      setStep('scanning')
    }
  }

  function restart() {
    setTag(null)
    setMatches([])
    setPick(null)
    setAdded(null)
    setSearch('')
    setCode('')
    setStep('scanning')
  }

  /**
   * "Não é essa peça? Corrigir": desfaz o que entrou (cesta ou +1 no estoque) e abre a
   * escolha, começando pelos outros tamanhos do mesmo modelo. Ao confirmar a peça certa,
   * o código passa a ser dela (a ligação errada é trocada).
   */
  async function correct() {
    if (!added) return
    const wrong = added.product
    await onRemove?.(wrong, added.color, { stockAdd })
    const same = products
      .filter((p) =>
        wrong.sku && p.sku ? p.sku.trim().toUpperCase() === wrong.sku.trim().toUpperCase() : modelKey(p.name) === modelKey(wrong.name)
      )
      .sort((a, b) => sizeOrder(a.size) - sizeOrder(b.size))
    setMatches(
      same.map((p) => ({ product: p, color: colorsOf(p)[0] || null, score: 0, refOk: true, sizeOk: false, colorOk: false }))
    )
    setTag(null)
    setPick(null)
    setAdded(null)
    setSearch('')
    setStep('alts')
  }

  async function confirmPick() {
    if (!pick) return
    setSaving(true)
    try {
      if (!(await onAdd(pick.product, pick.color, { stockAdd }))) {
        toast.error(failMsg(pick.product))
        return
      }
      if (code) {
        const res = await linkBarcode(code, pick.product.id, pick.color)
        if (res.success) onLinked(code, pick.product.id, pick.color)
        else toast.warning(txt.linkedFail)
      }
      setAdded(pick)
      setStep('done')
    } finally {
      setSaving(false)
    }
  }

  async function createNew() {
    const price = Number(form.price.replace(/\./g, '').replace(',', '.'))
    if (!form.name.trim()) return toast.error('Informe o nome da peça.')
    if (!(price > 0)) return toast.error('Informe o preço.')
    setSaving(true)
    try {
      const res = await createProductFromTag({ code, name: form.name, sku: form.sku, size: form.size, color: form.color, price, category: form.category })
      if (!res.success || !res.productId) {
        toast.error(res.error || 'Não foi possível cadastrar.')
        return
      }
      const temp: Product = {
        id: res.productId,
        userId: '',
        name: form.name.trim(),
        category: form.category,
        size: form.size,
        quantity: 1,
        price: price.toFixed(2),
        costPrice: null,
        colors: form.color.trim() || null,
        sku: form.sku.trim() || null,
        createdAt: new Date(),
      }
      // Na venda vai para a cesta; em Produtos a peça já entrou com 1 no estoque
      if (!isStock) await onAdd(temp, form.color.trim() || null, { stockAdd: false })
      onLinked(code, res.productId, form.color.trim() || null)
      setAdded({ product: temp, color: form.color.trim() || null })
      setStep('done')
    } finally {
      setSaving(false)
    }
  }

  // Busca para "Não é essa" / escolher a peça
  const searchResults = useMemo(() => {
    const t = normalizeName(search)
    const base = matches.map((m) => byId.get(m.product.id)).filter((p): p is Product => !!p)
    if (!t) return base
    return products
      .filter((p) => normalizeName(p.name).includes(t) || (p.sku || '').toLowerCase().includes(t))
      .slice(0, 12)
  }, [search, matches, products, byId])

  if (!open) return null

  // Outros tamanhos do mesmo modelo (mesma referência, ou mesmo nome)
  const siblings = pick
    ? products
        .filter((p) =>
          pick.product.sku && p.sku
            ? p.sku.trim().toUpperCase() === pick.product.sku.trim().toUpperCase()
            : modelKey(p.name) === modelKey(pick.product.name)
        )
        .sort((a, b) => sizeOrder(a.size) - sizeOrder(b.size))
    : []
  const colorChoices = pick ? Array.from(new Set([...colorsOf(pick.product), ...(tag?.color ? [tag.color] : [])])) : []
  const mark = (ok: boolean) => (ok ? '✓' : '≠')
  const best = matches[0]

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#15111C] text-white" role="dialog" aria-modal="true" aria-label={txt.title}>
      {/* Topo */}
      <div className="flex items-center gap-2 p-3">
        <button
          type="button"
          onClick={onClose}
          className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15 cursor-pointer"
          aria-label="Fechar leitura"
        >
          <X className="h-5 w-5" />
        </button>
        <span className="flex-1 font-heading text-base font-extrabold">{txt.title}</span>
        {cameras.length > 1 && (
          <select
            value={cameraId}
            onChange={(e) => {
              const id = e.target.value
              setCameraId(id)
              // Lembra a escolha neste aparelho: na próxima leitura já abre nela
              writeSavedCamera(id, cameras.find((c) => c.deviceId === id)?.label || '')
              startCamera(id || undefined)
            }}
            aria-label="Escolher câmera"
            className="h-9 max-w-36 rounded-lg bg-white/15 px-2 text-xs text-white"
          >
            <option value="" className="text-black">
              Câmera padrão
            </option>
            {cameras.map((c, i) => (
              <option key={c.deviceId} value={c.deviceId} className="text-black">
                {c.label || `Câmera ${i + 1}`}
              </option>
            ))}
          </select>
        )}
        <span className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-extrabold">{txt.counter}: {cartCount}</span>
      </div>

      {/* Câmera */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted className="h-full w-full object-cover" />
        <div
          className={`pointer-events-none absolute inset-x-8 top-1/2 h-44 -translate-y-1/2 rounded-2xl border-[3px] ${
            step === 'known' || step === 'done' ? 'border-emerald-400' : 'border-white/90'
          }`}
        />
        <p className="absolute inset-x-0 bottom-3 px-4 text-center text-xs font-bold text-white/90">
          {camError
            ? camError
            : step === 'scanning'
              ? 'Aproxime a etiqueta (uns 10 cm) e segure parada, com o código e o texto aparecendo'
              : step === 'reading'
                ? 'Lendo o texto da etiqueta…'
                : `Código ${code}`}
        </p>
      </div>

      {/* Cartão de baixo */}
      <div className="max-h-[62vh] overflow-y-auto rounded-t-3xl bg-card p-4 text-foreground">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-border" />

        {isStock && step === 'scanning' && (
          <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="group" aria-label="O que fazer ao ler">
            {(
              [
                [false, 'Só ligar etiqueta'],
                [true, 'Ligar e somar +1'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => setStockAdd(val)}
                aria-pressed={stockAdd === val}
                className={`h-10 rounded-lg text-sm font-extrabold cursor-pointer ${stockAdd === val ? 'bg-card shadow-sm' : 'text-muted-foreground'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {step === 'scanning' && (
          <p className="text-center text-sm text-muted-foreground">
            {txt.hint}
          </p>
        )}

        {step === 'scanning' && !camError && (
          <button
            type="button"
            onClick={readFromPhoto}
            className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-brand-purple/40 bg-accent text-sm font-extrabold text-brand-purple cursor-pointer"
          >
            <Camera className="h-4 w-4" />
            Não leu? Ler pela foto agora
          </button>
        )}

        {step === 'reading' && (
          <div className="flex flex-col items-center gap-3 py-2">
            <div className="flex items-center gap-2 text-sm font-bold">
              <Loader2 className="h-5 w-5 animate-spin" />
              Lendo a etiqueta… (na primeira vez demora um pouco)
            </div>
            <button
              type="button"
              onClick={() => {
                readRunRef.current++ // ignora a leitura que ainda está em andamento
                setTag(null)
                setMatches([])
                setStep('alts')
              }}
              className="h-10 rounded-xl border border-border px-4 text-sm font-bold cursor-pointer"
            >
              Pular e escolher a peça
            </button>
          </div>
        )}

        {(step === 'known' || step === 'done') && added && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3 rounded-xl bg-emerald-500/10 p-3">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-600 text-white">
                <Check className="h-4 w-4" />
              </span>
              <span className="flex-1">
                <span className="block text-sm font-extrabold text-emerald-800 dark:text-emerald-300">{txt.added}</span>
                <span className="block text-xs text-emerald-800/80 dark:text-emerald-300/80">
                  {step === 'known' ? txt.known : 'Código guardado: da próxima vez já reconhece'}
                </span>
              </span>
            </div>
            <div className="flex justify-between gap-2 text-sm">
              <span>
                <strong>{added.product.name}</strong> · {added.product.size}
                {added.color ? ` · ${added.color}` : ''}
              </span>
              <strong className="whitespace-nowrap">{formatBRL(Number(added.product.price))}</strong>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={restart} className="h-12 rounded-xl border border-brand-purple/40 bg-accent font-extrabold text-brand-purple cursor-pointer">
                Ler a próxima
              </button>
              <button type="button" onClick={onGoPay} className="h-12 rounded-xl bg-brand-purple font-extrabold text-brand-purple-foreground cursor-pointer">
                {txt.finish}
              </button>
            </div>
            {code && (
              <button
                type="button"
                onClick={correct}
                className="h-10 text-sm font-bold text-destructive hover:underline cursor-pointer"
              >
                Não é essa peça? Corrigir
              </button>
            )}
          </div>
        )}

        {step === 'confirm' && pick && (
          <div className="flex flex-col gap-3">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">Código novo · é esta peça?</span>
            <div className="flex flex-col gap-1 rounded-2xl border-2 border-brand-purple bg-accent/50 p-3">
              <span className="font-heading text-base font-extrabold">{pick.product.name}</span>
              <span className="text-sm font-bold">
                Tamanho {pick.product.size}
                {pick.color ? ` · ${pick.color}` : ''}
              </span>
              <span className="text-xs text-muted-foreground">
                {pick.product.sku ? `REF ${pick.product.sku} · ` : ''}
                {pick.product.quantity} em estoque · {formatBRL(Number(pick.product.price))}
              </span>
            </div>

            {/* Tamanhos do mesmo modelo: troca com um toque (e obriga escolher se não leu o tamanho) */}
            {siblings.length > 1 && (
              <div className="flex flex-col gap-1.5">
                <span className={`text-xs font-bold ${!sizeChosen ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}>
                  {!sizeChosen
                    ? 'Não consegui ler o tamanho: toque no tamanho da etiqueta'
                    : tag?.size && !siblings.some((s) => s.size.toUpperCase() === tag.size)
                      ? `Tamanho ${tag.size} da etiqueta não está cadastrado neste modelo`
                      : 'Tamanhos deste modelo'}
                </span>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1.5">
                  {siblings.map((s) => {
                    const on = sizeChosen && s.id === pick.product.id
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          const cs = colorsOf(s)
                          const keep = pick.color && cs.some((c) => normalizeName(c) === normalizeName(pick.color!)) ? pick.color : null
                          const fromTag = tag?.color ? cs.find((c) => normalizeName(c) === normalizeName(tag.color!)) : undefined
                          setPick({ product: s, color: fromTag || keep || cs[0] || tag?.color || null })
                          setSizeChosen(true)
                        }}
                        aria-pressed={on}
                        className={`flex flex-col items-start rounded-lg border-2 px-2.5 py-1.5 text-left cursor-pointer ${
                          on ? 'border-brand-purple bg-accent' : 'border-border'
                        }`}
                      >
                        <span className="text-sm font-extrabold">
                          {s.size} <span className="text-[11px] font-semibold text-muted-foreground">{s.quantity} pç</span>
                        </span>
                        <span className="line-clamp-1 text-[10px] text-muted-foreground">{s.colors || 'sem cor'}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {colorChoices.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {colorChoices.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setPick({ ...pick, color: c })}
                    aria-pressed={pick.color === c}
                    className={`h-9 rounded-lg border-2 px-3 text-xs font-bold cursor-pointer ${pick.color === c ? 'border-brand-purple bg-accent' : 'border-border'}`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}
            {tag && (tag.ref || tag.size || tag.color) && (
              <div className="rounded-xl bg-muted p-2.5 text-xs">
                <span className="block font-extrabold text-muted-foreground">Lido na etiqueta</span>
                <span className="block font-bold">
                  {tag.ref ? `${best && best.product.id === pick.product.id ? mark(best.refOk) : ''} REF ${tag.ref}` : ''}
                  {tag.size ? ` · ${pick.product.size === tag.size ? '✓' : '≠'} TAM ${tag.size}` : ''}
                  {tag.color ? ` · ${pick.color && normalizeName(pick.color) === normalizeName(tag.color) ? '✓' : '≠'} ${tag.color}` : ''}
                </span>
                <span className="block text-muted-foreground">
                  {code ? `Código ${code} fica ligado a esta peça` : 'Número do código não lido: a peça entra, mas o código não fica guardado'}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={confirmPick}
              disabled={saving || (siblings.length > 1 && !sizeChosen)}
              className="h-12 rounded-xl bg-brand-purple text-base font-extrabold text-brand-purple-foreground cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Guardando…' : siblings.length > 1 && !sizeChosen ? 'Escolha o tamanho acima' : txt.confirm}
            </button>
            <button type="button" onClick={() => setStep('alts')} className="h-11 rounded-xl border border-border font-bold cursor-pointer">
              Não é essa
            </button>
          </div>
        )}

        {step === 'alts' && (
          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
              {matches.length > 0 ? 'Qual é então?' : 'Não reconheci a etiqueta · escolha a peça'}
            </span>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar nome ou referência…"
                aria-label="Buscar peça"
                className="h-11 w-full rounded-xl border border-input bg-background pl-9 pr-3 text-sm"
              />
            </div>
            {searchResults.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setPick({ product: p, color: colorsOf(p).find((c) => tag?.color && normalizeName(c) === normalizeName(tag.color)) || colorsOf(p)[0] || tag?.color || null })
                  setSizeChosen(true)
                  setStep('confirm')
                }}
                className="flex min-h-12 items-center gap-3 rounded-xl border border-border px-3 py-2 text-left cursor-pointer hover:bg-muted/50"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">
                    {p.name} · {p.size}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {p.sku ? `REF ${p.sku} · ` : ''}
                    {p.colors || 'sem cores'} · {p.quantity} em estoque
                  </span>
                </span>
                <span className="text-sm font-bold">{formatBRL(Number(p.price))}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setForm({
                  name: tag?.name || '',
                  sku: tag?.ref || '',
                  size: tag?.size && (SIZES as readonly string[]).includes(tag.size) ? tag.size : 'M',
                  color: tag?.color || '',
                  price: '',
                  category: CATEGORIES[0],
                })
                setStep('new')
              }}
              className="h-11 rounded-xl border border-dashed border-primary/50 font-bold text-primary cursor-pointer"
            >
              É uma peça nova: cadastrar
            </button>
            <button type="button" onClick={restart} className="h-10 text-sm font-bold text-muted-foreground cursor-pointer">
              Ler de novo
            </button>
          </div>
        )}

        {step === 'new' && (
          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-destructive">
              {form.sku ? `REF ${form.sku} ainda não está no app` : 'Peça nova'}
            </span>
            <div className="grid grid-cols-2 gap-2">
              <label className="col-span-2 flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Nome
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="h-10 rounded-lg border border-input bg-background px-3 text-sm font-normal text-foreground" />
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Referência
                <input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} className="h-10 rounded-lg border border-input bg-background px-3 text-sm font-normal text-foreground" />
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Tamanho
                <select value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value })} className="h-10 rounded-lg border border-input bg-background px-2 text-sm font-normal text-foreground">
                  {SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Cor
                <input value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} className="h-10 rounded-lg border border-input bg-background px-3 text-sm font-normal text-foreground" />
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-destructive">
                Preço (R$)
                <input value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} inputMode="decimal" placeholder="0,00" className="h-10 rounded-lg border border-destructive/40 bg-background px-3 text-sm font-normal text-foreground" />
              </label>
              <label className="col-span-2 flex flex-col gap-1 text-xs font-bold text-muted-foreground">
                Categoria
                <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="h-10 rounded-lg border border-input bg-background px-2 text-sm font-normal text-foreground">
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="text-[11px] text-muted-foreground">{txt.createNote}</p>
            <button
              type="button"
              onClick={createNew}
              disabled={saving}
              className="h-12 rounded-xl bg-brand-purple text-base font-extrabold text-brand-purple-foreground cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Cadastrando…' : txt.create}
            </button>
            <button type="button" onClick={() => setStep('alts')} className="h-11 rounded-xl border border-border font-bold cursor-pointer">
              É uma peça que já existe
            </button>
          </div>
        )}

        {/* Digitar o número (sem câmera, ou se não ler) */}
        {(step === 'scanning' || camError) && (
          <form
            className="mt-3 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (manual.trim()) {
                handleCode(manual, null)
                setManual('')
              }
            }}
          >
            <Camera className="h-4 w-4 shrink-0 text-muted-foreground" />
            <input
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              inputMode="numeric"
              placeholder="Ou digite o número da etiqueta (ex.: 54320993)"
              aria-label="Número da etiqueta"
              className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm"
            />
            <button type="submit" className="h-10 rounded-lg bg-muted px-3 text-sm font-bold cursor-pointer">
              OK
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
