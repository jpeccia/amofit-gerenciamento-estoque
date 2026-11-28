/**
 * Etiqueta do fornecedor → peça cadastrada. Funções puras (testáveis sem câmera).
 *
 * Exemplo de etiqueta (texto lido):
 *   MACAQUITO FASCINATION
 *   COR: AZUL ESCURO
 *   REF:4306 TAM: P
 *   54320993
 */
import { normalizeName } from '@/lib/customers'

export interface TagInfo {
  name: string | null
  color: string | null
  ref: string | null
  size: string | null
  /** Número impresso embaixo das barras (o mesmo do código de barras), quando dá para ler. */
  code?: string | null
}

export interface MatchProduct {
  id: number
  name: string
  size: string
  sku?: string | null
  colors?: string | null
  quantity: number
  price: string
}

export interface TagMatch {
  product: MatchProduct
  /** Cor da peça que mais combina com a da etiqueta (ou a da etiqueta, se a peça não tem cores). */
  color: string | null
  score: number
  refOk: boolean
  sizeOk: boolean
  colorOk: boolean
}

const SIZE_WORDS = ['PP', 'P', 'M', 'G', 'GG', 'G1', 'G2', 'G3', 'G4', 'U', 'UN', 'UNICO', 'ÚNICO']

const titleCase = (s: string) =>
  s
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')

/** Lê nome, cor, referência e tamanho do texto da etiqueta (tolerante a erros de leitura). */
export function parseTagText(raw: string): TagInfo {
  const text = raw.replace(/\r/g, '')
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const flat = lines.join(' ')

  const ref = flat.match(/R\s*E\s*F\s*[:.;\-]?\s*([A-Z0-9][A-Z0-9.\-]{1,15})/i)?.[1]?.replace(/[.\-]$/, '') ?? null
  const sizeRaw = flat.match(/T\s*A\s*M\s*[:.;\-]?\s*([A-Z0-9]{1,6})/i)?.[1]?.toUpperCase() ?? null
  const size = sizeRaw && SIZE_WORDS.includes(sizeRaw) ? (sizeRaw.startsWith('UN') || sizeRaw === 'ÚNICO' ? 'U' : sizeRaw) : sizeRaw

  let color: string | null = null
  for (const l of lines) {
    const m = l.match(/C\s*O\s*R\s*[:.;\-]?\s*(.+)$/i)
    if (m) {
      color = titleCase(m[1].replace(/\s*(REF|TAM)\b.*$/i, '').replace(/[^A-Za-zÀ-ú/ ]/g, '').trim()) || null
      break
    }
  }

  // Nome: a linha de letras antes da cor/referência (a mais "cheia" de letras)
  let name: string | null = null
  for (const l of lines) {
    if (/\b(COR|REF|TAM)\b/i.test(l)) break
    const letters = l.replace(/[^A-Za-zÀ-ú ]/g, '').trim()
    if (letters.length >= 4 && letters.length >= l.length * 0.6) {
      name = titleCase(letters)
      break
    }
  }
  // Número embaixo das barras: uma linha só de dígitos (6 a 14), de preferência a última
  let code: string | null = null
  for (const l of lines) {
    if (/\b(REF|TAM|COR)\b/i.test(l)) continue
    const digits = l.replace(/[\s|.,'"`]/g, '')
    const m = digits.match(/^[^0-9]{0,2}(\d{6,14})[^0-9]{0,2}$/)
    if (m) code = m[1]
  }
  return { name, color, ref, size, code }
}

const words = (s: string) => normalizeName(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1)

/** Tipo da peça: aparece em muitos nomes e não diferencia um modelo do outro. */
const GENERIC = new Set([
  'top', 'conjunto', 'legging', 'calca', 'short', 'shorts', 'bermuda', 'camiseta', 'macaquito', 'macacao', 'regata',
  'jaqueta', 'casaco', 'blusa', 'blusao', 'cropped', 'body', 'saia', 'baby', 'look', 'meia', 'bone', 'de', 'com',
])

/** Quanto dois textos se parecem (0 a 1), pelas palavras em comum (sem contar o tipo da peça). */
export function similarity(a: string, b: string): number {
  const strip = (ws: string[]) => {
    const specific = ws.filter((w) => !GENERIC.has(w))
    return specific.length > 0 ? specific : ws
  }
  const wa = strip(words(a))
  const wb = strip(words(b))
  if (wa.length === 0 || wb.length === 0) return 0
  const setB = new Set(wb)
  let common = 0
  for (const w of wa) if (setB.has(w) || wb.some((x) => x.startsWith(w) || w.startsWith(x))) common++
  return common / Math.max(wa.length, wb.length)
}

function bestColor(tagColor: string | null, colors: string | null | undefined): { color: string | null; ok: boolean } {
  const list = (colors || '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
  // Cor não lida: não dá ponto para nenhuma peça (antes favorecia quem tinha uma cor só)
  if (!tagColor) return { color: list[0] || null, ok: false }
  if (list.length === 0) return { color: tagColor, ok: true }
  let best = list[0]
  let bestScore = -1
  for (const c of list) {
    const sc = normalizeName(c) === normalizeName(tagColor) ? 2 : similarity(c, tagColor)
    if (sc > bestScore) {
      bestScore = sc
      best = c
    }
  }
  return { color: bestScore >= 1 ? best : bestScore > 0 ? best : null, ok: bestScore >= 1 }
}

const cleanRef = (s: string | null | undefined) => (s ? s.toUpperCase().replace(/[^A-Z0-9]/g, '') : '')

/**
 * Peças que combinam com a etiqueta, da mais provável para a menos.
 * Referência + tamanho iguais pesam mais; nome parecido ajuda quando não há referência.
 */
export function matchTag(tag: TagInfo, products: MatchProduct[], limit = 5): TagMatch[] {
  const ref = cleanRef(tag.ref)
  const out: TagMatch[] = []
  for (const p of products) {
    const refOk = !!ref && cleanRef(p.sku) === ref
    const sizeOk = !!tag.size && p.size.toUpperCase() === tag.size
    const nameSim = tag.name ? similarity(tag.name, p.name) : 0
    if (!refOk && nameSim < 0.5) continue
    const c = bestColor(tag.color, p.colors)
    const score = (refOk ? 6 : 0) + (sizeOk ? 3 : 0) + nameSim * 2 + (c.ok ? 1 : 0)
    out.push({ product: p, color: c.color, score, refOk, sizeOk, colorOk: c.ok })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}
