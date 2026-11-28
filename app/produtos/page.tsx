import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { auth } from '@/lib/auth'
import { getProducts } from '@/app/actions/products'
import { getAllSales } from '@/app/actions/sales'
import { getBarcodeMap } from '@/app/actions/barcodes'
import { AppShell } from '@/components/app-shell'
import { ProductsPanel } from '@/components/products-panel'

export default async function ProdutosPage({
  searchParams,
}: {
  searchParams: Promise<{ alerta?: string; focar?: string }>
}) {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) redirect('/sign-in')
  const { alerta, focar } = await searchParams

  const [products, sales, barcodes] = await Promise.all([getProducts(), getAllSales(), getBarcodeMap()])
  const initialAlert =
    alerta === 'acabando' || alerta === 'esgotados' || alerta === 'semvenda' ? alerta : 'todos'

  return (
    <AppShell active="estoque">
      <ProductsPanel products={products} sales={sales} initialAlert={initialAlert} focusSearch={focar === 'busca'} barcodes={barcodes} />
    </AppShell>
  )
}
