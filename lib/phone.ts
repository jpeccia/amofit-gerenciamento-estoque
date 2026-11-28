/**
 * Telefone (WhatsApp) da cliente, no formato do Brasil. Funções puras.
 * Guardamos só os dígitos com o 55 na frente ("5511987654321").
 */

/** "(11) 98765-4321" → "5511987654321". Devolve null quando não parece um celular/fixo do Brasil. */
export function normalizePhoneBR(input: string | null | undefined): string | null {
  let d = String(input || '').replace(/\D/g, '')
  if (!d) return null
  if (d.startsWith('00')) d = d.slice(2)
  if (d.startsWith('0')) d = d.slice(1) // 0 + DDD
  if (d.length === 10 || d.length === 11) d = `55${d}`
  if (!(d.startsWith('55') && (d.length === 12 || d.length === 13))) return null
  return d
}

/** "5511987654321" → "(11) 98765-4321" */
export function formatPhoneBR(phone: string | null | undefined): string {
  const d = String(phone || '').replace(/\D/g, '')
  const local = d.startsWith('55') && d.length >= 12 ? d.slice(2) : d
  if (local.length === 11) return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`
  if (local.length === 10) return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`
  return phone || ''
}

/** Link do WhatsApp: com número abre a conversa da cliente; sem número, a pessoa escolhe o contato. */
export function whatsappUrl(phone: string | null | undefined, text: string): string {
  const p = normalizePhoneBR(phone)
  return p
    ? `https://wa.me/${p}?text=${encodeURIComponent(text)}`
    : `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`
}
