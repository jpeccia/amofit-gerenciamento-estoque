import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { auth } from '@/lib/auth'
import { getProducts } from '@/app/actions/products'
import {
  getTodaySummary,
  getMonthSummary,
  getRecentMovements,
  getAllSales,
  getCashClosures,
} from '@/app/actions/sales'
import { Dashboard } from '@/components/dashboard'

export default async function HomePage() {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) redirect('/sign-in')

  const [products, summary, monthSummary, movements, allSales, cashClosures] = await Promise.all([
    getProducts(),
    getTodaySummary(),
    getMonthSummary(),
    getRecentMovements(20),
    getAllSales(),
    getCashClosures(),
  ])

  return (
    <Dashboard
      userName={session.user.name}
      products={products}
      summary={summary}
      monthSummary={monthSummary}
      movements={movements}
      allSales={allSales}
      cashClosures={cashClosures}
    />
  )
}
