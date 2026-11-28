import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { auth } from '@/lib/auth'
import { getProducts } from '@/app/actions/products'
import {
  getTodaySummary,
  getMonthSummary,
  getAllTimeSummary,
  getRecentMovements,
  getAllSales,
  getAllReturns,
  getCashClosures,
} from '@/app/actions/sales'
import { getCashState } from '@/app/actions/cash'
import { Dashboard } from '@/components/dashboard'

export default async function HomePage() {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) redirect('/sign-in')

  const [products, summary, monthSummary, allTimeSummary, movements, allSales, allReturns, cashClosures, cashState] = await Promise.all([
    getProducts(),
    getTodaySummary(),
    getMonthSummary(),
    getAllTimeSummary(),
    getRecentMovements(20),
    getAllSales(),
    getAllReturns(),
    getCashClosures(),
    getCashState(),
  ])

  return (
    <Dashboard
      userName={session.user.name}
      products={products}
      summary={summary}
      monthSummary={monthSummary}
      allTimeSummary={allTimeSummary}
      movements={movements}
      allSales={allSales}
      allReturns={allReturns}
      cashClosures={cashClosures}
      cashState={cashState}
    />
  )
}
