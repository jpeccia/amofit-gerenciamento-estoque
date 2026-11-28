import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { auth } from '@/lib/auth'
import { getTodaySummary, getRecentMovements, getCashClosures } from '@/app/actions/sales'
import { getCashState } from '@/app/actions/cash'
import { CashScreen } from '@/components/cash-screen'

export default async function CaixaPage({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string }>
}) {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) redirect('/sign-in')
  const { aba } = await searchParams

  const [summary, cashState, movements, cashClosures] = await Promise.all([
    getTodaySummary(),
    getCashState(),
    getRecentMovements(80),
    getCashClosures(),
  ])

  return (
    <CashScreen
      summary={summary}
      cashState={cashState}
      todayMovements={movements}
      cashClosures={cashClosures}
      initialTab={aba === 'historico' ? 'historico' : 'hoje'}
    />
  )
}
