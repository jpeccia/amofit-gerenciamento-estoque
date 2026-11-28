'use client'

import jsPDF from 'jspdf'
import { formatBRL } from '@/lib/constants'
import { getStorePixConfig } from '@/lib/pix-config'
import { whatsappUrl } from '@/lib/phone'

export interface ReceiptItem {
  name: string
  size?: string
  color?: string
  qty: number
  /** Preço por unidade (de tabela, numa venda nova; o cobrado, numa venda antiga). */
  unitPrice: number
  /** Total gravado da linha (vendas antigas). Quando ausente, usa unitPrice × qty. */
  lineTotal?: number
}

export interface ReceiptData {
  date: Date
  customerName?: string
  items: ReceiptItem[]
  subtotal: number
  discount: number
  total: number
  paymentMethod: string
  installments: number
  /** Venda fiada (pagamento pendente). */
  pending: boolean
  /** Quanto do fiado já foi pago (para mostrar o que falta). */
  amountPaid?: number
  /** Dinheiro: valor recebido e troco, quando informados. */
  cashReceived?: number | null
  change?: number | null
  /** Parte paga com vale-troca. */
  storeCredit?: { code: string; amount: number } | null
  /** Pagamento dividido (ou entrada do fiado): quanto foi em cada forma. */
  payments?: { method: string; amount: number }[] | null
}

const PAGE_WIDTH = 80
const MARGIN = 5
const CONTENT = PAGE_WIDTH - MARGIN * 2
const PURPLE: [number, number, number] = [74, 35, 130]
const DARK: [number, number, number] = [30, 30, 40]
const GRAY: [number, number, number] = [110, 110, 120]

/**
 * formatBRL usa espaço não separável depois de "R$", e o jsPDF mede esse caractere com
 * largura diferente da que desenha (valores alinhados à direita ficavam fora da margem).
 */
function brl(value: number): string {
  return formatBRL(value).replace(/ /g, ' ')
}

/** "maria clara souza" -> "Maria Clara Souza" */
function titleCase(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((w) => (w.length > 2 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ')
}

let logoCache: { dataUrl: string; ratio: number } | null = null

/** Loads /logoamofit.jpeg once as a data URL (and its height/width ratio). */
async function loadLogo(): Promise<{ dataUrl: string; ratio: number } | null> {
  if (logoCache) return logoCache
  try {
    const res = await fetch('/logoamofit.jpeg')
    if (!res.ok) return null
    const blob = await res.blob()
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
    const ratio = await new Promise<number>((resolve) => {
      const img = new Image()
      img.onload = () => resolve(img.naturalWidth > 0 ? img.naturalHeight / img.naturalWidth : 1)
      img.onerror = () => resolve(1)
      img.src = dataUrl
    })
    logoCache = { dataUrl, ratio }
    return logoCache
  } catch {
    return null
  }
}

function fmtDateTime(d: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d)
}

/**
 * Lays out the receipt. With draw=false it only measures, returning the final height,
 * so the PDF page can be created with exactly the right length.
 */
function layout(doc: jsPDF, data: ReceiptData, logo: { dataUrl: string; ratio: number } | null, draw: boolean): number {
  let y = 6
  const center = PAGE_WIDTH / 2
  const right = PAGE_WIDTH - MARGIN

  const text = (value: string | string[], x: number, opts?: { align?: 'left' | 'center' | 'right' }) => {
    if (draw) doc.text(value, x, y, opts)
  }
  const font = (style: 'normal' | 'bold', size: number, color: [number, number, number] = DARK) => {
    doc.setFont('helvetica', style)
    doc.setFontSize(size)
    if (draw) doc.setTextColor(...color)
  }
  const divider = () => {
    y += 1.5
    if (draw) {
      doc.setDrawColor(200, 200, 205)
      doc.setLineDashPattern([0.8, 0.8], 0)
      doc.line(MARGIN, y, right, y)
      doc.setLineDashPattern([], 0)
    }
    y += 4
  }
  const row = (label: string, value: string, style: 'normal' | 'bold' = 'normal', size = 8.5, color: [number, number, number] = DARK) => {
    font(style, size, color)
    text(label, MARGIN)
    text(value, right, { align: 'right' })
    y += size * 0.5 + 1.2
  }

  // Logo
  if (logo) {
    const w = 34
    const h = w * logo.ratio
    if (draw) doc.addImage(logo.dataUrl, 'JPEG', center - w / 2, y, w, h)
    y += h + 3
  } else {
    font('bold', 16, PURPLE)
    y += 4
    text('AMÔFIT', center, { align: 'center' })
    y += 5
  }

  font('bold', 9.5, PURPLE)
  text('COMPROVANTE DE COMPRA', center, { align: 'center' })
  y += 4.5
  font('normal', 7.5, GRAY)
  text(fmtDateTime(data.date), center, { align: 'center' })
  y += 3

  if (data.customerName) {
    y += 1.5
    font('normal', 8, DARK)
    const lines = doc.splitTextToSize(`Cliente: ${titleCase(data.customerName)}`, CONTENT)
    text(lines, center, { align: 'center' })
    y += lines.length * 3.6
  }

  divider()

  // Itens
  for (const item of data.items) {
    const lineTotal = item.lineTotal ?? item.unitPrice * item.qty
    font('bold', 8.5, DARK)
    const priceText = brl(lineTotal)
    const priceWidth = doc.getTextWidth(priceText) + 2
    const nameLines = doc.splitTextToSize(`${item.qty}x ${item.name}`, CONTENT - priceWidth)
    text(nameLines, MARGIN)
    text(priceText, right, { align: 'right' })
    y += nameLines.length * 3.8
    const details = [item.size ? `Tam. ${item.size}` : '', item.color || '', item.qty > 1 ? `${brl(item.unitPrice)} cada` : '']
      .filter(Boolean)
      .join(' · ')
    if (details) {
      font('normal', 7, GRAY)
      const detailLines = doc.splitTextToSize(details, CONTENT)
      text(detailLines, MARGIN)
      y += detailLines.length * 3.2
    }
    y += 1.6
  }

  divider()

  // Totais
  if (data.discount > 0) {
    row('Subtotal', brl(data.subtotal))
    row('Desconto', `- ${brl(data.discount)}`, 'normal', 8.5, [16, 130, 80])
  }
  y += 0.5
  row('TOTAL', brl(data.total), 'bold', 12, PURPLE)
  y += 1

  const credit = data.storeCredit && data.storeCredit.amount > 0 ? data.storeCredit : null
  const rest = credit ? Math.max(0, data.total - credit.amount) : data.total
  if (credit) row(`Vale-troca ${credit.code}`, `- ${brl(credit.amount)}`, 'normal', 8)
  const payment =
    credit && rest <= 0
      ? 'Vale-troca'
      : data.installments > 1
        ? `${data.paymentMethod} em ${data.installments}x de ${brl(rest / data.installments)}`
        : credit
          ? `${data.paymentMethod} (${brl(rest)})`
          : data.paymentMethod
  const split = data.payments && data.payments.length > 0 ? data.payments : null
  if (split) {
    for (const p of split) {
      const label = p.method === 'Cartão' && data.installments > 1 ? `Cartão (${data.installments}x)` : p.method
      row(data.pending ? `Entrada no ${label}` : label, brl(p.amount), 'normal', 8)
    }
  } else {
    row('Pagamento', payment, 'normal', 8)
  }
  if (data.cashReceived != null && data.change != null) {
    row('Recebido', brl(data.cashReceived), 'normal', 8)
    row('Troco', brl(data.change), 'bold', 8.5)
  }

  if (data.pending) {
    divider()
    font('bold', 8.5, [180, 90, 0])
    text('Compra fiada', center, { align: 'center' })
    y += 4
    const paid = Math.max(0, data.amountPaid || 0)
    if (paid > 0) {
      font('normal', 7.5, GRAY)
      text(`Já pago: ${brl(paid)}`, center, { align: 'center' })
      y += 3.8
    }
    font('normal', 8, DARK)
    text(`Valor em aberto: ${brl(Math.max(0, data.total - paid))}`, center, { align: 'center' })
    y += 4
    const pix = getStorePixConfig()
    if (pix.key) {
      font('normal', 7.5, GRAY)
      text(`Pix (${pix.type}) para pagamento:`, center, { align: 'center' })
      y += 3.6
      font('bold', 8, DARK)
      const keyLines = doc.splitTextToSize(pix.key, CONTENT)
      text(keyLines, center, { align: 'center' })
      y += keyLines.length * 3.8
      if (pix.beneficiary) {
        font('normal', 7, GRAY)
        text(pix.beneficiary, center, { align: 'center' })
        y += 3.4
      }
    }
  }

  divider()
  font('bold', 8.5, PURPLE)
  text('Obrigada pela preferência!', center, { align: 'center' })
  y += 4
  font('bold', 7.5, GRAY)
  text('— SE AME. SE MOVA. —', center, { align: 'center' })
  y += 4.5
  font('normal', 6.5, GRAY)
  text('Este comprovante não é documento fiscal.', center, { align: 'center' })
  y += 4

  return y
}

/**
 * Generates the customer receipt as a narrow (80 mm) PDF with the AMÔFIT logo.
 */
export async function generateReceiptPDF(data: ReceiptData): Promise<Blob> {
  const logo = await loadLogo()
  const measure = new jsPDF({ unit: 'mm', format: [PAGE_WIDTH, 1000] })
  const height = Math.ceil(layout(measure, data, logo, false))
  const doc = new jsPDF({ unit: 'mm', format: [PAGE_WIDTH, Math.max(height, 90)] })
  layout(doc, data, logo, true)
  return doc.output('blob')
}

export function receiptFileName(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `comprovante-amofit-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}h${pad(date.getMinutes())}.pdf`
}

export function receiptMessage(data: ReceiptData): string {
  const first = data.customerName?.trim().split(' ')[0]
  const hello = first ? `Olá, ${first.charAt(0).toUpperCase()}${first.slice(1)}!` : 'Olá!'
  return `${hello} Segue o comprovante da sua compra na AMÔFIT: ${brl(data.total)}. Obrigada pela preferência! 💜`
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Sends the receipt: on phones that support sharing files, opens the share sheet
 * (WhatsApp, etc.) with the PDF attached. Otherwise downloads the PDF and opens
 * WhatsApp with a ready message so the file can be attached.
 */
export async function shareReceipt(
  blob: Blob,
  fileName: string,
  message: string,
  /** WhatsApp da cliente: no PC (sem compartilhar arquivo) abre direto a conversa dela. */
  phone?: string | null
): Promise<'shared' | 'fallback'> {
  const file = new File([blob], fileName, { type: 'application/pdf' })
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean }
  if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], text: message, title: 'Comprovante AMÔFIT' })
      return 'shared'
    } catch (err) {
      // Cancelado pela pessoa: não faz mais nada
      if (err instanceof Error && err.name === 'AbortError') return 'shared'
    }
  }
  downloadBlob(blob, fileName)
  window.open(whatsappUrl(phone, message), '_blank')
  return 'fallback'
}

// ---- Vale-troca ---------------------------------------------------------------

export interface CreditVoucherData {
  code: string
  customerName: string
  /** Saldo do vale (o que ela ainda pode usar). */
  balance: number
  /** Valor original, quando já usou parte. */
  amount?: number
  expiresAt: Date | string | null
  createdAt?: Date | string
}

function fmtDay(d: Date | string): string {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(d))
}

/** Vale-troca em PDF (80 mm, mesmo estilo do comprovante), para mandar à cliente. */
export async function generateCreditPDF(data: CreditVoucherData): Promise<Blob> {
  const logo = await loadLogo()
  const logoH = logo ? Math.min(28, 40 * logo.ratio) : 0
  const doc = new jsPDF({ unit: 'mm', format: [PAGE_WIDTH, 112 + logoH] })
  const center = PAGE_WIDTH / 2
  let y = 6
  if (logo) {
    const w = logoH / logo.ratio
    doc.addImage(logo.dataUrl, 'JPEG', center - w / 2, y, w, logoH)
    y += logoH + 4
  } else {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(16)
    doc.setTextColor(...PURPLE)
    doc.text('AMÔFIT', center, y + 6, { align: 'center' })
    y += 12
  }

  // Cartão do vale
  doc.setFillColor(...PURPLE)
  doc.roundedRect(MARGIN, y, CONTENT, 62, 4, 4, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)
  doc.text('VALE-TROCA', center, y + 8, { align: 'center' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)
  doc.text(titleCase(data.customerName), center, y + 16, { align: 'center' })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(24)
  doc.text(brl(data.balance), center, y + 29, { align: 'center' })
  if (data.amount && data.amount > data.balance + 0.004) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.text(`saldo de um vale de ${brl(data.amount)}`, center, y + 35, { align: 'center' })
  }
  doc.setDrawColor(200, 180, 235)
  doc.setLineDashPattern([1, 1], 0)
  doc.line(MARGIN + 5, y + 40, PAGE_WIDTH - MARGIN - 5, y + 40)
  doc.setLineDashPattern([], 0)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.5)
  doc.text('Código', MARGIN + 6, y + 47)
  doc.text('Válido até', PAGE_WIDTH - MARGIN - 6, y + 47, { align: 'right' })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(12)
  doc.text(data.code, MARGIN + 6, y + 54)
  doc.text(data.expiresAt ? fmtDay(data.expiresAt) : '-', PAGE_WIDTH - MARGIN - 6, y + 54, { align: 'right' })
  y += 70

  doc.setTextColor(...DARK)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  const lines = doc.splitTextToSize('Apresente o código ou diga o seu nome na próxima compra. Pode usar o vale inteiro ou só uma parte; o que sobrar continua no vale.', CONTENT)
  doc.text(lines, center, y, { align: 'center' })
  y += lines.length * 3.6 + 3
  if (data.createdAt) {
    doc.setTextColor(...GRAY)
    doc.setFontSize(7)
    doc.text(`Emitido em ${fmtDay(data.createdAt)}`, center, y, { align: 'center' })
    y += 4
  }
  doc.setTextColor(...PURPLE)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  doc.text('— SE AME. SE MOVA. —', center, y + 2, { align: 'center' })
  return doc.output('blob')
}

export function creditFileName(code: string): string {
  return `vale-troca-amofit-${code}.pdf`
}

export function creditMessage(data: CreditVoucherData): string {
  const first = data.customerName.trim().split(' ')[0]
  const name = first ? `${first.charAt(0).toUpperCase()}${first.slice(1)}` : ''
  return (
    `Olá${name ? `, ${name}` : ''}! 💜 Segue o seu vale-troca da AMÔFIT: ${brl(data.balance)}, código ${data.code}` +
    (data.expiresAt ? `, válido até ${fmtDay(data.expiresAt)}` : '') +
    '. É só falar o código ou o seu nome na próxima compra.'
  )
}

/** Comprovante em texto, para abrir já escrito na conversa do WhatsApp da cliente. */
export function receiptText(data: ReceiptData): string {
  const first = data.customerName?.trim().split(' ')[0]
  const hello = first ? `Olá, ${first.charAt(0).toUpperCase()}${first.slice(1)}! 💜` : 'Olá! 💜'
  const when = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(data.date)
  const lines: string[] = [hello, '', `*Comprovante da sua compra na AMÔFIT* (${when})`]
  for (const i of data.items) {
    const total = i.lineTotal ?? i.unitPrice * i.qty
    lines.push(`• ${i.qty}x ${i.name} ${i.size}${i.color ? ` (${i.color})` : ''}: ${brl(total)}`)
  }
  if (data.discount > 0) lines.push(`Desconto: - ${brl(data.discount)}`)
  lines.push(`*Total: ${brl(data.total)}*`)
  if (data.storeCredit && data.storeCredit.amount > 0) lines.push(`Vale-troca ${data.storeCredit.code}: - ${brl(data.storeCredit.amount)}`)
  if (data.payments && data.payments.length > 0) {
    for (const p of data.payments) lines.push(`${data.pending ? 'Entrada no ' : ''}${p.method}: ${brl(p.amount)}`)
  } else if (!data.pending) {
    lines.push(
      `Pagamento: ${data.paymentMethod}${data.installments > 1 ? ` em ${data.installments}x de ${brl(data.total / data.installments)}` : ''}`
    )
  }
  if (data.change != null && data.change > 0) lines.push(`Troco: ${brl(data.change)}`)
  if (data.pending) {
    const open = Math.max(0, data.total - (data.amountPaid || 0))
    lines.push(
      `Fica em aberto: *${brl(open)}*${data.installments > 1 ? ` (${data.installments}x de ${brl(open / data.installments)} no ${data.paymentMethod})` : ''}`
    )
  }
  lines.push('', 'Obrigada pela preferência!', '— SE AME. SE MOVA. —')
  return lines.join('\n')
}
