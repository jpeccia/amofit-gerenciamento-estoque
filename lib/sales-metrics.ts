import type { Summary } from '@/lib/constants'

export interface MovementMetricRecord {
  id: number
  productId: number | null
  type: string
  total: string
  quantity: number
  unitCost: string | null
  paymentMethod: string
  paymentStatus: string
  amountPaid: string | null
  saleGroupId: string | null
}

/**
 * Pure calculation function that determines monetary, inventory, and payment metrics.
 * Shared by the home summaries and the cash register closing, so both use the same math.
 *
 * @param records Collection of movement records.
 * @param costMap Mapping of product IDs to unit cost prices.
 * @returns Summary metrics aggregate.
 */
export function computeMetricsFromMovements(
  records: MovementMetricRecord[],
  costMap: Map<number, number>
): Summary {
  const uniqueSaleGroups = new Set<string>()
  let totalSales = 0
  let countSales = 0
  let countReturns = 0
  let itemsSold = 0
  let totalPending = 0
  let costOfSold = 0
  let restockPurchases = 0
  const paymentBreakdown = { Pix: 0, 'Cartão': 0, Dinheiro: 0 }

  for (const m of records) {
    const unitC = m.unitCost ? Number(m.unitCost) : (m.productId ? costMap.get(m.productId) ?? 0 : 0)
    if (m.type === 'sale') {
      const val = Number(m.total)
      totalSales += val
      itemsSold += m.quantity
      costOfSold += unitC * m.quantity
      if (m.paymentStatus === 'pending') {
        totalPending += val - Number(m.amountPaid || 0)
      }
      if (m.paymentMethod === 'Pix') {
        paymentBreakdown.Pix += val
      } else if (m.paymentMethod === 'Cartão') {
        paymentBreakdown['Cartão'] += val
      } else if (m.paymentMethod === 'Dinheiro') {
        paymentBreakdown.Dinheiro += val
      }
      const groupKey = m.saleGroupId || `single-${m.id}`
      if (!uniqueSaleGroups.has(groupKey)) {
        uniqueSaleGroups.add(groupKey)
        countSales += 1
      }
    } else if (m.type === 'return') {
      countReturns += 1
    } else if (m.type === 'restock') {
      restockPurchases += unitC * m.quantity
    }
  }

  const totalPurchases = costOfSold + restockPurchases
  const netProfit = totalSales - totalPurchases

  return {
    totalSales,
    totalPurchases,
    netProfit,
    countSales,
    countReturns,
    itemsSold,
    totalPending,
    paymentBreakdown,
    costOfSold,
    restockPurchases,
  }
}
