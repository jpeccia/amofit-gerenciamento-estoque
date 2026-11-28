import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { auth } from '@/lib/auth'
import { getProducts } from '@/app/actions/products'
import { getAllSales } from '@/app/actions/sales'
import { getCustomerPhones } from '@/app/actions/customers'
import { AppShell } from '@/components/app-shell'
import { ExchangeFlow } from '@/components/exchange-flow'

export default async function TrocaPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) redirect('/sign-in')
  const { id } = await params
  const saleId = Number(id)
  if (!Number.isInteger(saleId) || saleId <= 0) redirect('/vendas')

  const [sales, products, phones] = await Promise.all([getAllSales(), getProducts(), getCustomerPhones()])
  const anchor = sales.find((s) => s.id === saleId)
  if (!anchor) redirect('/vendas')
  const rows = anchor.saleGroupId ? sales.filter((s) => s.saleGroupId === anchor.saleGroupId) : [anchor]

  return (
    <AppShell active="vendas" hideBottomNav>
      <ExchangeFlow saleRows={rows} products={products} phones={phones} />
    </AppShell>
  )
}
