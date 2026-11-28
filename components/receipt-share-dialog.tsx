'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Share2, Download, Loader2, Receipt } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { formatBRL } from '@/lib/constants'
import {
  generateReceiptPDF,
  receiptFileName,
  receiptMessage,
  shareReceipt,
  downloadBlob,
  type ReceiptData,
} from '@/components/receipt-generator'

/**
 * Re-sends the receipt of a past sale. The PDF is prepared when the window opens, so the
 * "Enviar" tap can open the phone's share sheet right away (phones require that).
 */
export function ReceiptShareDialog({
  data,
  phone = null,
  onOpenChange,
}: {
  data: ReceiptData | null
  onOpenChange: (open: boolean) => void
  /** WhatsApp da cliente (opcional): no PC abre direto a conversa dela. */
  phone?: string | null
}) {
  const [blob, setBlob] = useState<Blob | null>(null)
  const [sharing, setSharing] = useState(false)

  useEffect(() => {
    setBlob(null)
    if (!data) return
    let cancelled = false
    generateReceiptPDF(data)
      .then((b) => {
        if (!cancelled) setBlob(b)
      })
      .catch(() => toast.error('Não foi possível gerar o comprovante.'))
    return () => {
      cancelled = true
    }
  }, [data])

  async function handleSend() {
    if (!data || !blob) return
    setSharing(true)
    try {
      const result = await shareReceipt(blob, receiptFileName(data.date), receiptMessage(data), phone)
      if (result === 'fallback') toast.info('PDF baixado. Anexe o arquivo na conversa do WhatsApp que abriu.')
    } catch {
      toast.error('Não foi possível enviar o comprovante.')
    } finally {
      setSharing(false)
    }
  }

  return (
    <Dialog open={data !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Receipt className="h-5 w-5" />
            </div>
            <div>
              <DialogTitle>Comprovante</DialogTitle>
              <DialogDescription>
                {data ? `${data.customerName || 'Cliente balcão'} · ${formatBRL(data.total)}` : ''}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="grid gap-2 sm:grid-cols-2">
          <Button
            type="button"
            onClick={handleSend}
            disabled={!blob || sharing}
            className="h-11 gap-2 bg-emerald-600 font-bold text-white hover:bg-emerald-700"
          >
            {blob && !sharing ? <Share2 className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />}
            Enviar comprovante
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!blob}
            onClick={() => data && blob && downloadBlob(blob, receiptFileName(data.date))}
            className="h-11 gap-2 font-bold"
          >
            <Download className="h-4 w-4" />
            Baixar PDF
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Mostra os valores como foram registrados (com desconto, se houve). Não é documento fiscal.
        </p>
      </DialogContent>
    </Dialog>
  )
}
