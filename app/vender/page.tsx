import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { auth } from '@/lib/auth'
import { getProducts } from '@/app/actions/products'
import { getStoreCredits } from '@/app/actions/credits'
import { getCustomers } from '@/app/actions/sales'
import { getBarcodeMap } from '@/app/actions/barcodes'
import { AppShell } from '@/components/app-shell'
import { SaleScreen } from '@/components/sale-screen'

export default async function VenderPage({
  searchParams,
}: {
  searchParams: Promise<{ vale?: string }>
}) {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) redirect('/sign-in')
  const { vale } = await searchParams

  const [products, credits, customers, barcodes] = await Promise.all([
    getProducts(),
    getStoreCredits(),
    getCustomers(),
    getBarcodeMap(),
  ])
  const initialCreditId = vale && /^\d+$/.test(vale) ? Number(vale) : null

  return (
    <AppShell active="vender" hideBottomNav>
      <SaleScreen products={products} credits={credits} customers={customers} barcodes={barcodes} initialCreditId={initialCreditId} />
    </AppShell>
  )
}
