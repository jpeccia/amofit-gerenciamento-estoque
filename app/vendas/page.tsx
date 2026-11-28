import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { auth } from '@/lib/auth'
import { getProducts } from '@/app/actions/products'
import { getAllSales } from '@/app/actions/sales'
import { getExchanges, getStoreCredits } from '@/app/actions/credits'
import { getCustomerPhones } from '@/app/actions/customers'
import { AppShell } from '@/components/app-shell'
import { SalesPanel } from '@/components/sales-panel'

export default async function VendasPage({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string }>
}) {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) redirect('/sign-in')
  const { aba } = await searchParams
  const tab = aba === 'fiados' ? 'fiados' : aba === 'vales' ? 'vales' : 'vendas'

  const [sales, products, credits, exchanges, phones] = await Promise.all([
    getAllSales(),
    getProducts(),
    getStoreCredits(),
    getExchanges(),
    getCustomerPhones(),
  ])

  return (
    <AppShell active={tab === 'fiados' ? 'fiados' : 'vendas'}>
      <SalesPanel sales={sales} products={products} credits={credits} exchanges={exchanges} phones={phones} initialTab={tab} />
    </AppShell>
  )
}
