'use client'

import jsPDF from 'jspdf'
import autoTable from 'jspdf-autotable'
import { formatBRL, type Movement, type Product, type CashClosure } from '@/lib/constants'
import type { AnalysisReport } from '@/lib/analytics'

/**
 * Formats a Date to a full Brazilian date/time string.
 *
 * @param date The date to format.
 * @returns The formatted string in DD/MM/YYYY HH:MM format.
 */
function formatFullDate(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(date))
}

/**
 * Formats a Date to a short Brazilian date string.
 *
 * @param date The date to format.
 * @returns The formatted string in DD/MM/YYYY format.
 */
function formatShortDate(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(date))
}

const PURPLE: [number, number, number] = [107, 33, 168]
const PURPLE_LIGHT: [number, number, number] = [245, 238, 255]
const AMBER: [number, number, number] = [217, 119, 6]
const GREEN: [number, number, number] = [16, 185, 129]
const GRAY: [number, number, number] = [100, 116, 139]
const WHITE: [number, number, number] = [255, 255, 255]
const DARK: [number, number, number] = [30, 41, 59]

/**
 * Formats a number to a BRL-compatible CSV value using comma as decimal separator.
 *
 * @param value The numeric value to format.
 * @returns The formatted monetary string.
 */
function csvMoney(value: number): string {
  return value.toFixed(2).replace('.', ',')
}

/**
 * Flattens grouped sales into individual sale item rows for export.
 *
 * @param sales The array of sale movements (may contain grouped sales with items).
 * @returns An array of individual sale item rows.
 */
function flattenSalesForExport(sales: Movement[]): Movement[] {
  const result: Movement[] = []
  for (const m of sales) {
    const items = (m as any).items as Movement[] | undefined
    if (items && items.length > 0) {
      for (const item of items) {
        result.push(item)
      }
    } else {
      result.push(m)
    }
  }
  return result
}

/**
 * Generates and downloads a comprehensive CSV report containing all sales
 * and current stock data, formatted for Brazilian Excel/Sheets compatibility.
 *
 * @param allSales All sale movements from the database.
 * @param products Current product inventory.
 */
export function generateFullCSV(
  allSales: Movement[],
  products: Product[]
): void {
  const now = formatFullDate(new Date())
  const salesItems = flattenSalesForExport(allSales)

  const totalRevenue = salesItems.reduce((s, m) => s + Number(m.total), 0)
  const totalReceived = salesItems.reduce((s, m) => s + Number(m.amountPaid || 0), 0)
  const totalPending = totalRevenue - totalReceived
  const totalStockValue = products.reduce((s, p) => s + Number(p.price) * p.quantity, 0)
  const totalStockUnits = products.reduce((s, p) => s + p.quantity, 0)

  const lines: string[] = []

  const addLine = (cols: string[]) => {
    lines.push(cols.map(c => `"${String(c).replace(/"/g, '""')}"`).join(';'))
  }

  const addEmpty = () => lines.push('')

  addLine(['AMÔFIT — Relatório Geral Completo'])
  addLine([`Gerado em: ${now}`])
  addEmpty()

  addLine(['═══ RESUMO FINANCEIRO ═══'])
  addLine(['Métrica', 'Valor'])
  addLine(['Total Faturado', `R$ ${csvMoney(totalRevenue)}`])
  addLine(['Total Recebido', `R$ ${csvMoney(totalReceived)}`])
  addLine(['Total Pendente (Fiado)', `R$ ${csvMoney(totalPending)}`])
  addLine(['Total de Vendas', String(new Set(salesItems.map(m => m.saleGroupId || `single-${m.id}`)).size)])
  addLine(['Total de Itens Vendidos (linhas)', String(salesItems.length)])
  addLine(['Capital Investido em Estoque', `R$ ${csvMoney(totalStockValue)}`])
  addLine(['Total Peças em Estoque', String(totalStockUnits)])
  addEmpty()

  addLine(['═══ HISTÓRICO COMPLETO DE VENDAS ═══'])
  addLine([
    'Data da Venda', 'Data do Ultimo Pagamento', 'Cliente', 'Ref / SKU', 'Produto', 'Categoria',
    'Tamanho', 'Cor', 'Qtd', 'Valor Unit. (R$)', 'Total (R$)',
    'Valor Pago (R$)', 'Valor Pendente (R$)', 'Método', 'Parcelas', 'Status',
  ])

  for (const item of salesItems) {
    const total = Number(item.total)
    const paid = Number(item.amountPaid || 0)
    addLine([
      formatFullDate(item.createdAt),
      item.paidAt ? formatFullDate(item.paidAt) : '—',
      item.customerName || '—',
      item.sku || '—',
      item.productName,
      item.category,
      item.size,
      item.color || '—',
      String(item.quantity),
      csvMoney(Number(item.unitPrice)),
      csvMoney(total),
      csvMoney(paid),
      csvMoney(total - paid),
      item.paymentMethod,
      String(item.installments || 1),
      item.paymentStatus === 'pending' ? 'Pendente' : 'Pago',
    ])
  }

  addLine([
    'TOTAL', '', '', '', '', '', '', '', '',
    `R$ ${csvMoney(totalRevenue)}`,
    `R$ ${csvMoney(totalReceived)}`,
    `R$ ${csvMoney(totalPending)}`,
    '', '', '', '',
  ])

  addEmpty()

  addLine(['═══ FIADOS PENDENTES (A RECEBER) ═══'])
  addLine(['Cliente', 'Produto', 'Tamanho', 'Data da Venda', 'Data Ultima Amortizacao', 'Total (R$)', 'Pago (R$)', 'Restante (R$)'])

  const pendingSales = salesItems.filter(s => s.paymentStatus === 'pending')
  for (const s of pendingSales) {
    const total = Number(s.total)
    const paid = Number(s.amountPaid || 0)
    addLine([
      s.customerName || '—',
      s.productName,
      s.size,
      formatFullDate(s.createdAt),
      s.paidAt ? formatFullDate(s.paidAt) : '—',
      csvMoney(total),
      csvMoney(paid),
      csvMoney(total - paid),
    ])
  }

  const pendingTotal = pendingSales.reduce((s, m) => s + Number(m.total) - Number(m.amountPaid || 0), 0)
  addLine(['TOTAL A RECEBER', '', '', '', '', '', '', `R$ ${csvMoney(pendingTotal)}`])

  addEmpty()

  addLine(['═══ INVENTÁRIO DE ESTOQUE ATUAL ═══'])
  addLine(['Produto', 'Categoria', 'Tamanho', 'Cores', 'Ref / SKU', 'Qtd Em Estoque', 'Preço Unit. (R$)', 'Valor Total Estoque (R$)'])

  for (const p of products) {
    addLine([
      p.name,
      p.category,
      p.size,
      p.colors || '—',
      p.sku || '—',
      String(p.quantity),
      csvMoney(Number(p.price)),
      csvMoney(Number(p.price) * p.quantity),
    ])
  }

  addLine([
    'TOTAL ESTOQUE', '', '', '', '',
    String(totalStockUnits),
    '',
    `R$ ${csvMoney(totalStockValue)}`,
  ])

  const csvContent = lines.join('\n')
  const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.setAttribute('href', url)
  link.setAttribute('download', `relatorio_amofit_${new Date().toISOString().slice(0, 10)}.csv`)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

/**
 * Generates and downloads a beautifully designed PDF report containing executive summary,
 * detailed metrics, pending payments, complete sales history, stock inventory, and business recommendations.
 *
 * @param allSales All sale movements from the database.
 * @param products Current product inventory.
 */
export function generateReportPDF(
  allSales: Movement[],
  products: Product[],
  returns?: Movement[]
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const salesItems = flattenSalesForExport(allSales)
  const now = formatFullDate(new Date())

  const totalRevenue = salesItems.reduce((s, m) => s + Number(m.total), 0)
  const totalReceived = salesItems.reduce((s, m) => s + Number(m.amountPaid || 0), 0)
  const totalPending = totalRevenue - totalReceived
  const totalStockValue = products.reduce((s, p) => s + Number(p.price) * p.quantity, 0)
  const totalStockUnits = products.reduce((s, p) => s + p.quantity, 0)
  // Uma venda pode ter vários itens (mesmo saleGroupId): conta vendas, não linhas de item
  const saleGroups = new Set<string>()
  for (const m of salesItems) saleGroups.add(m.saleGroupId || `single-${m.id}`)
  const salesCount = saleGroups.size
  const averageTicket = salesCount > 0 ? totalRevenue / salesCount : 0
  const totalItemsSold = salesItems.reduce((s, m) => s + m.quantity, 0)

  const returnsOnly = returns ?? allSales.filter(m => m.type === 'return')
  const totalReturnedUnits = returnsOnly.reduce((s, r) => s + r.quantity, 0)
  const returnRate = totalItemsSold > 0 ? (totalReturnedUnits / totalItemsSold) * 100 : 0

  const currentStockUnits = totalStockUnits
  const sellThroughRate = (totalItemsSold + currentStockUnits) > 0
    ? (totalItemsSold / (totalItemsSold + currentStockUnits)) * 100
    : 0

  const pendingSales = salesItems.filter(s => s.paymentStatus === 'pending')
  const uniquePendingCustomers = new Set(pendingSales.map(s => s.customerName).filter(Boolean))

  let yPos = 0

  // --- HEADER BANNER ---
  doc.setFillColor(...PURPLE)
  doc.rect(0, 0, pageWidth, 38, 'F')

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.setTextColor(...WHITE)
  doc.text('AMÔFIT', 14, 18)

  doc.setFontSize(10)
  doc.setFont('helvetica', 'normal')
  doc.text('RELATÓRIO EXECUTIVO DE VENDAS & ESTOQUE', 14, 26)

  doc.setFontSize(8)
  doc.setTextColor(230, 220, 250)
  doc.text(`Data de Emissão: ${now}`, pageWidth - 14, 26, { align: 'right' })

  yPos = 48

  // Section Header Helper
  const addSectionHeader = (title: string, y: number): number => {
    doc.setFillColor(...PURPLE_LIGHT)
    doc.roundedRect(14, y - 4, pageWidth - 28, 9, 2, 2, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...PURPLE)
    doc.text(title.toUpperCase(), 18, y + 2)
    return y + 10
  }

  // --- 1. VISÃO GERAL EXECUTIVA ---
  yPos = addSectionHeader('1. Visao Geral Executiva (Resumo de Indicadores)', yPos)

  const summaryKpis = [
    ['Total Faturado', formatBRL(totalRevenue)],
    ['Total Recebido no Caixa', formatBRL(totalReceived)],
    ['Total Pendente (Fiados a Receber)', formatBRL(totalPending)],
    ['Quantidade Total de Vendas', `${salesCount} vendas`],
    ['Total de Peças Vendidas', `${totalItemsSold} unidades`],
    ['Ticket Médio por Venda', formatBRL(averageTicket)],
    ['Capital Investido em Estoque', formatBRL(totalStockValue)],
    ['Total de Peças no Estoque', `${totalStockUnits} peças em arara`],
    ['Taxa de Giro de Estoque', `${sellThroughRate.toFixed(1)}%`],
    ['Clientes com Fiado Pendente', `${uniquePendingCustomers.size} clientes`],
  ]

  autoTable(doc, {
    startY: yPos,
    head: [['Indicador de Negocio', 'Valor / Metrica']],
    body: summaryKpis,
    theme: 'grid',
    margin: { left: 14, right: 14 },
    headStyles: {
      fillColor: PURPLE,
      textColor: WHITE,
      fontStyle: 'bold',
      fontSize: 8.5,
    },
    bodyStyles: { fontSize: 8.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 80 },
      1: { halign: 'right', fontStyle: 'bold' },
    },
  })

  yPos = (doc as any).lastAutoTable.finalY + 8

  // --- 2. INSIGHTS ESTRATÉGICOS & PERFORMANCE ---
  if (yPos > 230) {
    doc.addPage()
    yPos = 20
  }

  yPos = addSectionHeader('2. Insights Estrategicos e Desempenho de Produtos', yPos)

  const productCounts: Record<string, number> = {}
  const categoryRevenue: Record<string, number> = {}
  const sizeCounts: Record<string, number> = {}
  const methodRevenue: Record<string, number> = {}

  for (const s of salesItems) {
    productCounts[s.productName] = (productCounts[s.productName] || 0) + s.quantity
    categoryRevenue[s.category] = (categoryRevenue[s.category] || 0) + Number(s.total)
    sizeCounts[s.size] = (sizeCounts[s.size] || 0) + s.quantity
    methodRevenue[s.paymentMethod] = (methodRevenue[s.paymentMethod] || 0) + Number(s.total)
  }

  const topProduct = Object.entries(productCounts).sort((a, b) => b[1] - a[1])[0]
  const topCategory = Object.entries(categoryRevenue).sort((a, b) => b[1] - a[1])[0]
  const topSize = Object.entries(sizeCounts).sort((a, b) => b[1] - a[1])[0]
  const topMethod = Object.entries(methodRevenue).sort((a, b) => b[1] - a[1])[0]

  // Sem giro: produto (modelo + tamanho) com estoque e nenhuma venda daquele produto
  const soldProductIds = new Set(salesItems.map(s => s.productId).filter((id): id is number => !!id))
  const deadStockProducts = products
    .filter(p => p.quantity > 0 && !soldProductIds.has(p.id))
    .sort((a, b) => b.quantity - a.quantity)

  const insightsRows: string[][] = []

  if (topProduct) {
    insightsRows.push(['Produto Campeao de Vendas', `${topProduct[0]} (${topProduct[1]} unidades vendidas)`])
  }
  if (topCategory) {
    insightsRows.push(['Categoria Lider em Receita', `${topCategory[0]} (${formatBRL(topCategory[1])} faturados)`])
  }
  if (topSize) {
    insightsRows.push(['Tamanho Mais Procurado', `Grade ${topSize[0]} (${topSize[1]} unidades vendidas)`])
  }
  if (topMethod) {
    const pct = totalRevenue > 0 ? ((topMethod[1] / totalRevenue) * 100).toFixed(0) : '0'
    insightsRows.push(['Forma de Pagamento Preferida', `${topMethod[0]} (${formatBRL(topMethod[1])} - ${pct}% do total)`])
  }
  insightsRows.push(['Giro de Estoque (Sell-Through)', `${sellThroughRate.toFixed(1)}% do estoque total comercializado`])
  // Só mostra a taxa de devolução quando os retornos foram informados (senão daria sempre 0%)
  if (returns) {
    insightsRows.push(['Taxa de Devolucao / Retornos', `${returnRate.toFixed(1)}% (${totalReturnedUnits} devolucoes registradas)`])
  }
  insightsRows.push(['Itens Sem Giro (Estoque Parado)', deadStockProducts.length > 0
    ? `${deadStockProducts.length} produtos parados (Ex: ${deadStockProducts[0].name} ${deadStockProducts[0].size})`
    : 'Nenhum item parado'
  ])

  autoTable(doc, {
    startY: yPos,
    head: [['Destaque Estrategico', 'Analise de Desempenho']],
    body: insightsRows,
    theme: 'grid',
    margin: { left: 14, right: 14 },
    headStyles: {
      fillColor: PURPLE,
      textColor: WHITE,
      fontStyle: 'bold',
      fontSize: 8.5,
    },
    bodyStyles: { fontSize: 8, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 70 },
      1: { fontStyle: 'normal' },
    },
  })

  yPos = (doc as any).lastAutoTable.finalY + 8

  // --- 3. FIADOS PENDENTES E REPASSES A RECEBER ---
  if (pendingSales.length > 0) {
    if (yPos > 220) {
      doc.addPage()
      yPos = 20
    }

    yPos = addSectionHeader('3. Controle de Fiados e Contas a Receber', yPos)

    const customerDebts: Record<string, { items: string[], total: number, paid: number }> = {}
    for (const s of pendingSales) {
      const name = s.customerName || 'Cliente nao identificado'
      if (!customerDebts[name]) {
        customerDebts[name] = { items: [], total: 0, paid: 0 }
      }
      customerDebts[name].items.push(`${s.productName} (${s.size})`)
      customerDebts[name].total += Number(s.total)
      customerDebts[name].paid += Number(s.amountPaid || 0)
    }

    const debtRows = Object.entries(customerDebts)
      .sort((a, b) => (b[1].total - b[1].paid) - (a[1].total - a[1].paid))
      .map(([name, data]) => [
        name,
        data.items.join(', '),
        formatBRL(data.total),
        formatBRL(data.paid),
        formatBRL(data.total - data.paid),
      ])

    autoTable(doc, {
      startY: yPos,
      head: [['Nome do Cliente', 'Produtos Adquiridos', 'Valor Total', 'Valor Pago', 'Saldo Restante']],
      body: debtRows,
      theme: 'striped',
      margin: { left: 14, right: 14 },
      headStyles: {
        fillColor: AMBER,
        textColor: WHITE,
        fontStyle: 'bold',
        fontSize: 8,
      },
      bodyStyles: { fontSize: 7.5, textColor: DARK },
      alternateRowStyles: { fillColor: [255, 251, 242] },
      columnStyles: {
        0: { cellWidth: 38, fontStyle: 'bold' },
        1: { cellWidth: 62 },
        2: { cellWidth: 26, halign: 'right' },
        3: { cellWidth: 26, halign: 'right' },
        4: { cellWidth: 30, halign: 'right', fontStyle: 'bold', textColor: [180, 80, 0] },
      },
    })

    yPos = (doc as any).lastAutoTable.finalY + 4
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(180, 80, 0)
    doc.text(`TOTAL PENDENTE A RECEBER: ${formatBRL(totalPending)}`, pageWidth - 14, yPos, { align: 'right' })
    yPos += 8
  }

  // --- 4. HISTÓRICO DE VENDAS ---
  if (yPos > 220) {
    doc.addPage()
    yPos = 20
  }

  yPos = addSectionHeader('4. Historico Completo de Vendas Registradas', yPos)

  const salesRows = salesItems.map(item => {
    const total = Number(item.total)
    return [
      formatShortDate(item.createdAt),
      item.customerName || '—',
      item.productName,
      item.size,
      String(item.quantity),
      formatBRL(total),
      item.paymentMethod,
      item.paymentStatus === 'pending' ? 'Pendente' : 'Pago',
    ]
  })

  autoTable(doc, {
    startY: yPos,
    head: [['Data', 'Cliente', 'Produto', 'Tam', 'Qtd', 'Total', 'Forma Pagto', 'Status']],
    body: salesRows,
    theme: 'striped',
    margin: { left: 14, right: 14 },
    headStyles: {
      fillColor: PURPLE,
      textColor: WHITE,
      fontStyle: 'bold',
      fontSize: 8,
    },
    bodyStyles: { fontSize: 7.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: {
      0: { cellWidth: 22 },
      1: { cellWidth: 28 },
      2: { cellWidth: 44 },
      3: { cellWidth: 12, halign: 'center' },
      4: { cellWidth: 10, halign: 'center' },
      5: { cellWidth: 24, halign: 'right' },
      6: { cellWidth: 24, halign: 'center' },
      7: { cellWidth: 18, halign: 'center' },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 7) {
        const val = data.cell.raw as string
        if (val === 'Pendente') {
          data.cell.styles.textColor = [180, 80, 0]
          data.cell.styles.fontStyle = 'bold'
        } else {
          data.cell.styles.textColor = [0, 130, 70]
        }
      }
    },
  })

  yPos = (doc as any).lastAutoTable.finalY + 4
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8.5)
  doc.setTextColor(...PURPLE)
  doc.text(`TOTAL DE VENDAS: ${salesCount} | FATURAMENTO TOTAL: ${formatBRL(totalRevenue)}`, pageWidth - 14, yPos, { align: 'right' })
  yPos += 8

  // --- 5. INVENTÁRIO DE ESTOQUE ATUAL ---
  if (yPos > 220) {
    doc.addPage()
    yPos = 20
  }

  yPos = addSectionHeader('5. Inventario de Estoque Atual', yPos)

  const stockRows = products.map(p => [
    p.name,
    p.category,
    p.size,
    p.colors || '—',
    p.sku || '—',
    String(p.quantity),
    formatBRL(Number(p.price)),
    formatBRL(Number(p.price) * p.quantity),
  ])

  autoTable(doc, {
    startY: yPos,
    head: [['Produto', 'Categoria', 'Tam', 'Cores', 'Ref / SKU', 'Qtd', 'Preco Unit.', 'Valor Total']],
    body: stockRows,
    theme: 'striped',
    margin: { left: 14, right: 14 },
    headStyles: {
      fillColor: PURPLE,
      textColor: WHITE,
      fontStyle: 'bold',
      fontSize: 8,
    },
    bodyStyles: { fontSize: 7.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: {
      0: { cellWidth: 36 },
      1: { cellWidth: 22 },
      2: { cellWidth: 10, halign: 'center' },
      3: { cellWidth: 24 },
      4: { cellWidth: 22 },
      5: { cellWidth: 12, halign: 'center' },
      6: { cellWidth: 26, halign: 'right' },
      7: { cellWidth: 30, halign: 'right', fontStyle: 'bold' },
    },
  })

  yPos = (doc as any).lastAutoTable.finalY + 4
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8.5)
  doc.setTextColor(...PURPLE)
  doc.text(
    `TOTAL EM ESTOQUE: ${totalStockUnits} peças | CAPITAL INVESTIDO: ${formatBRL(totalStockValue)}`,
    pageWidth - 14,
    yPos,
    { align: 'right' }
  )

  // --- FOOTER FOR ALL PAGES ---
  const totalPages = doc.getNumberOfPages()
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(...GRAY)
    doc.text(
      `AMÔFIT — SE AME. SE MOVA. — Página ${i} de ${totalPages}`,
      pageWidth / 2,
      doc.internal.pageSize.getHeight() - 7,
      { align: 'center' }
    )
  }

  doc.save(`relatorio_amofit_${new Date().toISOString().slice(0, 10)}.pdf`)
}

/**
 * Generates and downloads a PDF receipt for a registered cash closure session.
 *
 * @param closure The cash closure record containing financial aggregates and snapshot.
 */
export function generateCashClosurePDF(closure: CashClosure): void {
  const doc = new jsPDF()
  const pageWidth = doc.internal.pageSize.getWidth()
  const nowStr = formatFullDate(new Date(closure.closedAt))

  doc.setFillColor(...PURPLE)
  doc.rect(0, 0, pageWidth, 34, 'F')

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.setTextColor(...WHITE)
  doc.text('AMÔFIT', 14, 16)

  doc.setFontSize(10)
  doc.setFont('helvetica', 'normal')
  doc.text('COMPROVANTE DE FECHAMENTO DE CAIXA', 14, 24)

  doc.setFontSize(8)
  doc.setTextColor(230, 220, 250)
  doc.text(`Fechado em: ${nowStr}`, pageWidth - 14, 24, { align: 'right' })

  let yPos = 44

  const summaryData = [
    ['Total de Vendas do Dia', formatBRL(Number(closure.totalSales))],
    ['Total de Compras / Custos', formatBRL(Number(closure.totalPurchases))],
    ['Saldo Líquido / Lucro do Dia', formatBRL(Number(closure.netBalance))],
    ['Recebido via Pix', formatBRL(Number(closure.totalPix))],
    ['Recebido via Cartão', formatBRL(Number(closure.totalCard))],
    ['Recebido em Dinheiro', formatBRL(Number(closure.totalCash))],
    ['Total Pendente (Fiados do Dia)', formatBRL(Number(closure.totalPending))],
    ['Quantidade de Vendas', `${closure.salesCount} vendas`],
    ['Total de Peças Vendidas', `${closure.itemsSold} peças`],
    ['Observações', closure.notes || 'Nenhuma observação registrada'],
  ]

  autoTable(doc, {
    startY: yPos,
    head: [['Resumo Financeiro do Caixa', 'Valor']],
    body: summaryData,
    theme: 'grid',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 9 },
    bodyStyles: { fontSize: 8.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 90 },
      1: { halign: 'right', fontStyle: 'bold' },
    },
  })

  let salesList: Movement[] = []
  try {
    salesList = JSON.parse(closure.salesSnapshot || '[]')
  } catch {
    salesList = []
  }

  yPos = (doc as any).lastAutoTable.finalY + 12

  if (salesList.length > 0) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.setTextColor(...PURPLE)
    doc.text('HISTÓRICO DE VENDAS REGISTRADAS NO DIA', 14, yPos)
    yPos += 4

    const salesTableData = salesList.map((s) => [
      formatFullDate(new Date(s.createdAt)),
      s.customerName || 'Cliente Balcão',
      s.productName,
      s.size,
      String(s.quantity),
      formatBRL(Number(s.unitPrice)),
      formatBRL(Number(s.total)),
      s.paymentMethod,
      s.paymentStatus === 'paid' ? 'Pago' : 'Pendente',
    ])

    autoTable(doc, {
      startY: yPos,
      head: [['Data/Hora', 'Cliente', 'Produto', 'Tam', 'Qtd', 'Unitário', 'Total', 'Pagamento', 'Status']],
      body: salesTableData,
      theme: 'striped',
      margin: { left: 14, right: 14 },
      headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8 },
      bodyStyles: { fontSize: 7.5, textColor: DARK },
      alternateRowStyles: { fillColor: [250, 246, 255] },
    })
  }

  const dateSlug = new Date(closure.closedAt).toISOString().slice(0, 10)
  doc.save(`fechamento_caixa_${dateSlug}_id${closure.id}.pdf`)
}

/**
 * Generates and downloads a dedicated Product Inventory and Stock Count PDF.
 * Highlights category quantity subtotals (e.g. 20 pieces of sets) and itemized lists.
 *
 * @param products Collection of products to include in inventory report.
 * @param filterCategory Optional category filter label applied.
 */
export function generateProductsInventoryPDF(
  products: Product[],
  filterCategory?: string
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const now = formatFullDate(new Date())

  const totalUnits = products.reduce((sum, p) => sum + p.quantity, 0)
  const totalValue = products.reduce((sum, p) => sum + Number(p.price) * p.quantity, 0)
  const totalCost = products.reduce(
    (sum, p) => sum + (p.costPrice ? Number(p.costPrice) * p.quantity : 0),
    0
  )

  doc.setFillColor(...PURPLE)
  doc.rect(0, 0, pageWidth, 36, 'F')

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.setTextColor(...WHITE)
  doc.text('AMÔFIT', 14, 16)

  doc.setFontSize(10)
  doc.setFont('helvetica', 'normal')
  const titleText = filterCategory
    ? `INVENTÁRIO DE ESTOQUE — CATEGORIA: ${filterCategory.toUpperCase()}`
    : 'RELATÓRIO DE INVENTÁRIO & CONTAGEM DE ESTOQUE'
  doc.text(titleText, 14, 24)

  doc.setFontSize(8)
  doc.setTextColor(230, 220, 250)
  doc.text(`Data de Emissão: ${now}`, pageWidth - 14, 24, { align: 'right' })

  let yPos = 46

  const categoryMap = new Map<string, { qty: number; value: number; cost: number; count: number }>()
  for (const p of products) {
    const entry = categoryMap.get(p.category) || { qty: 0, value: 0, cost: 0, count: 0 }
    entry.qty += p.quantity
    entry.value += Number(p.price) * p.quantity
    entry.cost += (p.costPrice ? Number(p.costPrice) : 0) * p.quantity
    entry.count += 1
    categoryMap.set(p.category, entry)
  }

  const categoryRows = Array.from(categoryMap.entries())
    .sort((a, b) => b[1].qty - a[1].qty)
    .map(([cat, data]) => {
      const pct = totalUnits > 0 ? ((data.qty / totalUnits) * 100).toFixed(1) : '0.0'
      return [
        cat,
        `${data.qty} peças`,
        `${data.count} modelos`,
        formatBRL(data.value),
        data.cost > 0 ? formatBRL(data.cost) : '—',
        `${pct}%`,
      ]
    })

  categoryRows.push([
    'TOTAL GERAL',
    `${totalUnits} peças`,
    `${products.length} itens`,
    formatBRL(totalValue),
    totalCost > 0 ? formatBRL(totalCost) : '—',
    '100%',
  ])

  doc.setFillColor(...PURPLE_LIGHT)
  doc.roundedRect(14, yPos - 4, pageWidth - 28, 9, 2, 2, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(...PURPLE)
  doc.text('1. QUANTIDADE DE PEÇAS POR CATEGORIA (RESUMO DE ARARA)', 18, yPos + 2)
  yPos += 8

  autoTable(doc, {
    startY: yPos,
    head: [['Categoria', 'Qtd em Estoque', 'Variedade', 'Valor Venda (R$)', 'Custo Total (R$)', '% Estoque']],
    body: categoryRows,
    theme: 'grid',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 7.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 40 },
      1: { fontStyle: 'bold', halign: 'right', cellWidth: 30 },
      2: { halign: 'center', cellWidth: 26 },
      3: { halign: 'right', cellWidth: 32 },
      4: { halign: 'right', cellWidth: 32 },
      5: { halign: 'center', cellWidth: 22 },
    },
    didParseCell: (data) => {
      if (data.row.index === categoryRows.length - 1) {
        data.cell.styles.fontStyle = 'bold'
        data.cell.styles.fillColor = [240, 230, 255]
      }
    },
  })

  yPos = (doc as any).lastAutoTable.finalY + 8

  const sizeMap = new Map<string, number>()
  for (const p of products) {
    sizeMap.set(p.size, (sizeMap.get(p.size) || 0) + p.quantity)
  }

  const sizeHeaders = Array.from(sizeMap.keys())
  const sizeValues = sizeHeaders.map((sz) => `${sizeMap.get(sz)} un.`)

  if (yPos > 240) {
    doc.addPage()
    yPos = 20
  }

  doc.setFillColor(...PURPLE_LIGHT)
  doc.roundedRect(14, yPos - 4, pageWidth - 28, 9, 2, 2, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(...PURPLE)
  doc.text('2. DISTRIBUIÇÃO FÍSICA POR GRADE DE TAMANHO', 18, yPos + 2)
  yPos += 8

  autoTable(doc, {
    startY: yPos,
    head: [sizeHeaders],
    body: [sizeValues],
    theme: 'grid',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8, halign: 'center' },
    bodyStyles: { fontSize: 8, textColor: DARK, fontStyle: 'bold', halign: 'center' },
  })

  yPos = (doc as any).lastAutoTable.finalY + 8

  if (yPos > 210) {
    doc.addPage()
    yPos = 20
  }

  doc.setFillColor(...PURPLE_LIGHT)
  doc.roundedRect(14, yPos - 4, pageWidth - 28, 9, 2, 2, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(...PURPLE)
  doc.text('3. DETALHAMENTO DE ITENS (CONFERÊNCIA DE ESTOQUE)', 18, yPos + 2)
  yPos += 8

  const itemRows = products.map((p) => [
    p.name,
    p.category,
    p.size,
    p.colors || '—',
    p.sku || '—',
    `${p.quantity} un.`,
    formatBRL(Number(p.price)),
    formatBRL(Number(p.price) * p.quantity),
  ])

  autoTable(doc, {
    startY: yPos,
    head: [['Produto', 'Categoria', 'Tam', 'Cores', 'SKU', 'Qtd Estoque', 'Preço Unit.', 'Total']],
    body: itemRows,
    theme: 'striped',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 7, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: {
      0: { cellWidth: 42 },
      1: { cellWidth: 26 },
      2: { cellWidth: 12, halign: 'center' },
      3: { cellWidth: 26 },
      4: { cellWidth: 20 },
      5: { cellWidth: 18, halign: 'right', fontStyle: 'bold' },
      6: { cellWidth: 20, halign: 'right' },
      7: { cellWidth: 20, halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 5) {
        const p = products[data.row.index]
        if (p && p.quantity < 3) {
          data.cell.styles.textColor = [180, 80, 0]
        }
      }
    },
  })

  const totalPages = doc.getNumberOfPages()
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(...GRAY)
    doc.text(
      `AMÔFIT — SE AME. SE MOVA. — Inventário de Estoque — Página ${i} de ${totalPages}`,
      pageWidth / 2,
      doc.internal.pageSize.getHeight() - 7,
      { align: 'center' }
    )
  }

  const fileSlug = filterCategory
    ? `inventario_estoque_${filterCategory.toLowerCase()}_${new Date().toISOString().slice(0, 10)}`
    : `inventario_estoque_amofit_${new Date().toISOString().slice(0, 10)}`
  doc.save(`${fileSlug}.pdf`)
}

/**
 * Generates and downloads a monthly sales report PDF for the given reference month.
 * Covers every sale in the calendar month (by createdAt), independent of cash closures,
 * with KPIs, payment breakdown, day-by-day totals, top products and the full sales list.
 *
 * @param allSales All sale movements (type 'sale') from the database.
 * @param reference Any date inside the target month (defaults to the current month).
 */
export function generateMonthlyReportPDF(
  allSales: Movement[],
  reference: Date = new Date()
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()

  const monthStart = new Date(reference.getFullYear(), reference.getMonth(), 1)
  const monthEnd = new Date(reference.getFullYear(), reference.getMonth() + 1, 1)
  const monthLabel = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric',
  }).format(monthStart)
  const monthTitle = monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1)

  const items = flattenSalesForExport(allSales).filter((m) => {
    if (m.type !== 'sale') return false
    const t = new Date(m.createdAt).getTime()
    return t >= monthStart.getTime() && t < monthEnd.getTime()
  })

  const totalRevenue = items.reduce((s, m) => s + Number(m.total), 0)
  const totalReceived = items.reduce((s, m) => s + Number(m.amountPaid || 0), 0)
  const totalPending = totalRevenue - totalReceived
  const itemsSold = items.reduce((s, m) => s + m.quantity, 0)

  const saleGroups = new Set<string>()
  for (const m of items) saleGroups.add(m.saleGroupId || `single-${m.id}`)
  const salesCount = saleGroups.size
  const averageTicket = salesCount > 0 ? totalRevenue / salesCount : 0

  const payment: Record<string, number> = { Pix: 0, 'Cartão': 0, Dinheiro: 0 }
  for (const m of items) {
    if (payment[m.paymentMethod] !== undefined) payment[m.paymentMethod] += Number(m.total)
  }

  // --- HEADER ---
  doc.setFillColor(...PURPLE)
  doc.rect(0, 0, pageWidth, 38, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.setTextColor(...WHITE)
  doc.text('AMÔFIT', 14, 18)
  doc.setFontSize(10)
  doc.setFont('helvetica', 'normal')
  doc.text(`RELATÓRIO MENSAL DE VENDAS — ${monthTitle.toUpperCase()}`, 14, 26)
  doc.setFontSize(8)
  doc.setTextColor(230, 220, 250)
  doc.text(`Emitido em: ${formatFullDate(new Date())}`, pageWidth - 14, 26, { align: 'right' })

  let yPos = 48

  const addSectionHeader = (title: string, y: number): number => {
    doc.setFillColor(...PURPLE_LIGHT)
    doc.roundedRect(14, y - 4, pageWidth - 28, 9, 2, 2, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...PURPLE)
    doc.text(title.toUpperCase(), 18, y + 2)
    return y + 10
  }

  // --- 1. KPIs DO MÊS ---
  yPos = addSectionHeader(`1. Resumo do mes (${monthTitle})`, yPos)
  autoTable(doc, {
    startY: yPos,
    head: [['Indicador', 'Valor']],
    body: [
      ['Total Faturado no Mês', formatBRL(totalRevenue)],
      ['Total Recebido', formatBRL(totalReceived)],
      ['Total Pendente (Fiados)', formatBRL(totalPending)],
      ['Quantidade de Vendas', `${salesCount} vendas`],
      ['Total de Peças Vendidas', `${itemsSold} peças`],
      ['Ticket Médio por Venda', formatBRL(averageTicket)],
    ],
    theme: 'grid',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 90 }, 1: { halign: 'right', fontStyle: 'bold' } },
  })
  yPos = (doc as any).lastAutoTable.finalY + 8

  // --- 2. DIVISÃO POR PAGAMENTO ---
  yPos = addSectionHeader('2. Divisao por forma de pagamento', yPos)
  autoTable(doc, {
    startY: yPos,
    head: [['Forma de Pagamento', 'Total', '% do Faturamento']],
    body: [
      ['Pix', formatBRL(payment.Pix), totalRevenue > 0 ? `${((payment.Pix / totalRevenue) * 100).toFixed(1)}%` : '0%'],
      ['Cartão', formatBRL(payment['Cartão']), totalRevenue > 0 ? `${((payment['Cartão'] / totalRevenue) * 100).toFixed(1)}%` : '0%'],
      ['Dinheiro', formatBRL(payment.Dinheiro), totalRevenue > 0 ? `${((payment.Dinheiro / totalRevenue) * 100).toFixed(1)}%` : '0%'],
    ],
    theme: 'grid',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: { 0: { fontStyle: 'bold' }, 1: { halign: 'right' }, 2: { halign: 'right' } },
  })
  yPos = (doc as any).lastAutoTable.finalY + 8

  // --- 3. VENDAS POR DIA ---
  const byDay = new Map<string, { revenue: number; qty: number }>()
  for (const m of items) {
    const key = formatShortDate(m.createdAt)
    const entry = byDay.get(key) || { revenue: 0, qty: 0 }
    entry.revenue += Number(m.total)
    entry.qty += m.quantity
    byDay.set(key, entry)
  }
  const dayRows = Array.from(byDay.entries())
    .sort((a, b) => {
      const [da] = a[0].split('/')
      const [dbb] = b[0].split('/')
      return Number(da) - Number(dbb)
    })
    .map(([day, d]) => [day, `${d.qty} peças`, formatBRL(d.revenue)])

  if (yPos > 220) {
    doc.addPage()
    yPos = 20
  }
  yPos = addSectionHeader('3. Vendas por dia', yPos)
  autoTable(doc, {
    startY: yPos,
    head: [['Dia', 'Peças', 'Faturamento']],
    body: dayRows.length > 0 ? dayRows : [['—', '0 peças', formatBRL(0)]],
    theme: 'striped',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 7.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: { 0: { cellWidth: 40 }, 1: { halign: 'center' }, 2: { halign: 'right', fontStyle: 'bold' } },
  })
  yPos = (doc as any).lastAutoTable.finalY + 8

  // --- 4. PRODUTOS MAIS VENDIDOS ---
  const productCounts: Record<string, { qty: number; revenue: number }> = {}
  for (const m of items) {
    const e = productCounts[m.productName] || { qty: 0, revenue: 0 }
    e.qty += m.quantity
    e.revenue += Number(m.total)
    productCounts[m.productName] = e
  }
  const topRows = Object.entries(productCounts)
    .sort((a, b) => b[1].qty - a[1].qty)
    .slice(0, 10)
    .map(([name, d]) => [name, `${d.qty} un.`, formatBRL(d.revenue)])

  if (yPos > 220) {
    doc.addPage()
    yPos = 20
  }
  yPos = addSectionHeader('4. Produtos mais vendidos no mes', yPos)
  autoTable(doc, {
    startY: yPos,
    head: [['Produto', 'Qtd Vendida', 'Faturamento']],
    body: topRows.length > 0 ? topRows : [['—', '0 un.', formatBRL(0)]],
    theme: 'striped',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 7.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: { 0: { cellWidth: 100 }, 1: { halign: 'center' }, 2: { halign: 'right', fontStyle: 'bold' } },
  })
  yPos = (doc as any).lastAutoTable.finalY + 8

  // --- 5. HISTÓRICO DE VENDAS DO MÊS ---
  if (yPos > 220) {
    doc.addPage()
    yPos = 20
  }
  yPos = addSectionHeader('5. Historico de vendas do mes', yPos)
  const salesRows = items
    .slice()
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
    .map((item) => [
      formatShortDate(item.createdAt),
      item.customerName || '—',
      item.productName,
      item.size,
      String(item.quantity),
      formatBRL(Number(item.total)),
      item.paymentMethod,
      item.paymentStatus === 'pending' ? 'Pendente' : 'Pago',
    ])
  autoTable(doc, {
    startY: yPos,
    head: [['Data', 'Cliente', 'Produto', 'Tam', 'Qtd', 'Total', 'Pagto', 'Status']],
    body: salesRows.length > 0 ? salesRows : [['—', '—', 'Sem vendas no mês', '—', '0', formatBRL(0), '—', '—']],
    theme: 'striped',
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 7.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] },
    columnStyles: {
      0: { cellWidth: 22 },
      1: { cellWidth: 28 },
      2: { cellWidth: 44 },
      3: { cellWidth: 12, halign: 'center' },
      4: { cellWidth: 10, halign: 'center' },
      5: { cellWidth: 24, halign: 'right' },
      6: { cellWidth: 24, halign: 'center' },
      7: { cellWidth: 18, halign: 'center' },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 7) {
        const val = data.cell.raw as string
        if (val === 'Pendente') {
          data.cell.styles.textColor = [180, 80, 0]
          data.cell.styles.fontStyle = 'bold'
        } else if (val === 'Pago') {
          data.cell.styles.textColor = [0, 130, 70]
        }
      }
    },
  })
  yPos = (doc as any).lastAutoTable.finalY + 4
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8.5)
  doc.setTextColor(...PURPLE)
  doc.text(
    `TOTAL DO MÊS: ${salesCount} vendas | FATURAMENTO: ${formatBRL(totalRevenue)}`,
    pageWidth - 14,
    yPos,
    { align: 'right' }
  )

  const totalPages = doc.getNumberOfPages()
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(...GRAY)
    doc.text(
      `AMÔFIT — SE AME. SE MOVA. — Relatório Mensal — Página ${i} de ${totalPages}`,
      pageWidth / 2,
      doc.internal.pageSize.getHeight() - 7,
      { align: 'center' }
    )
  }

  const slug = `${monthStart.getFullYear()}-${String(monthStart.getMonth() + 1).padStart(2, '0')}`
  doc.save(`relatorio_mensal_amofit_${slug}.pdf`)
}

/** File-name friendly slug from a period title ("Novembro de 2026 (até 27/11)" -> "novembro-de-2026-ate-27-11"). */
function periodSlug(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Generates the PDF of the "Relatórios e análise" screen for the selected period:
 * the same KPIs, comparison, chart buckets, top products, payments and open fiados,
 * plus the list of sales of the period.
 *
 * @param report The analysis computed for the screen.
 */
export function generateAnalysisPDF(report: AnalysisReport): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const hasCompare = report.compareLabel !== null

  doc.setFillColor(...PURPLE)
  doc.rect(0, 0, pageWidth, 38, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.setTextColor(...WHITE)
  doc.text('AMÔFIT', 14, 18)
  doc.setFontSize(10)
  doc.setFont('helvetica', 'normal')
  doc.text(`RELATÓRIO DE VENDAS — ${report.periodTitle.toUpperCase()}`, 14, 26)
  doc.setFontSize(8)
  doc.setTextColor(230, 220, 250)
  doc.text(
    hasCompare ? `Comparado com: ${report.compareLabel}` : 'Sem comparação',
    14,
    32
  )
  doc.text(`Emitido em: ${formatFullDate(new Date())}`, pageWidth - 14, 26, { align: 'right' })

  let yPos = 48
  const section = (title: string) => {
    if (yPos > 235) {
      doc.addPage()
      yPos = 20
    }
    doc.setFillColor(...PURPLE_LIGHT)
    doc.roundedRect(14, yPos - 4, pageWidth - 28, 9, 2, 2, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...PURPLE)
    doc.text(title.toUpperCase(), 18, yPos + 2)
    yPos += 10
  }
  const after = (gap = 8) => {
    yPos = (doc as any).lastAutoTable.finalY + gap
  }
  const baseTable = {
    theme: 'grid' as const,
    margin: { left: 14, right: 14 },
    headStyles: { fillColor: PURPLE, textColor: WHITE, fontStyle: 'bold' as const, fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5, textColor: DARK },
    alternateRowStyles: { fillColor: [250, 246, 255] as [number, number, number] },
  }

  // 1. Números principais
  section('1. Numeros do periodo')
  autoTable(doc, {
    ...baseTable,
    startY: yPos,
    head: [hasCompare ? ['Indicador', 'Valor', `Variacao vs ${report.compareLabel}`] : ['Indicador', 'Valor']],
    body: report.kpis.map((k) => (hasCompare ? [k.label, k.value, k.delta ?? '—'] : [k.label, k.value])),
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 70 }, 1: { halign: 'right', fontStyle: 'bold' }, 2: { halign: 'right' } },
  })
  after()

  // 2. Vendas ao longo do período
  section('2. Vendas ao longo do periodo')
  autoTable(doc, {
    ...baseTable,
    theme: 'striped',
    startY: yPos,
    head: [hasCompare ? ['Trecho', 'Periodo atual', report.compareLabel ?? '', 'Variacao'] : ['Trecho', 'Vendas']],
    body: report.buckets.map((b) => {
      if (!hasCompare) return [b.label, formatBRL(b.cur)]
      const prev = b.prev ?? 0
      const delta = prev > 0 ? `${(((b.cur - prev) / prev) * 100).toFixed(1).replace('.', ',')}%` : '—'
      return [b.label, formatBRL(b.cur), formatBRL(prev), delta]
    }),
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
  })
  after()

  // 3. Mais vendidos
  section('3. Mais vendidos')
  autoTable(doc, {
    ...baseTable,
    theme: 'striped',
    startY: yPos,
    head: [['#', 'Produto', 'Pecas', 'Faturamento']],
    body:
      report.top.length > 0
        ? report.top.map((t, i) => [String(i + 1), t.name, `${t.qty} un.`, formatBRL(t.revenue)])
        : [['—', 'Sem vendas no periodo', '0', formatBRL(0)]],
    columnStyles: { 0: { cellWidth: 10, halign: 'center' }, 2: { halign: 'center' }, 3: { halign: 'right', fontStyle: 'bold' } },
  })
  after()

  // 4. Formas de pagamento
  section('4. Formas de pagamento')
  autoTable(doc, {
    ...baseTable,
    startY: yPos,
    head: [['Forma', 'Total', '% do faturamento']],
    body: report.payments.map((p) => [p.method, formatBRL(p.value), `${p.pct.toFixed(1).replace('.', ',')}%`]),
    columnStyles: { 0: { fontStyle: 'bold' }, 1: { halign: 'right' }, 2: { halign: 'right' } },
  })
  after()

  // 5. Fiados em aberto (todos, não só do período)
  section('5. Fiados em aberto (todos, nao so do periodo)')
  autoTable(doc, {
    ...baseTable,
    theme: 'striped',
    startY: yPos,
    head: [['Cliente', 'Em aberto desde', 'Valor em aberto']],
    headStyles: { ...baseTable.headStyles, fillColor: AMBER },
    body:
      report.fiados.rows.length > 0
        ? report.fiados.rows.map((r) => [r.name, formatShortDate(r.since), formatBRL(r.remaining)])
        : [['Nenhum fiado em aberto', '—', formatBRL(0)]],
    columnStyles: { 2: { halign: 'right', fontStyle: 'bold', textColor: [180, 80, 0] } },
  })
  after(4)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8.5)
  doc.setTextColor(180, 80, 0)
  doc.text(
    `TOTAL A RECEBER: ${formatBRL(report.fiados.total)} (${report.fiados.clients} clientes)`,
    pageWidth - 14,
    yPos,
    { align: 'right' }
  )
  yPos += 10

  // 6. Lista de vendas do período
  section('6. Vendas do periodo')
  const rows = report.sales
    .filter((s) => s.type === 'sale')
    .slice()
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
    .map((s) => [
      formatShortDate(s.createdAt),
      s.customerName || '—',
      s.productName,
      s.size,
      s.color || '—',
      String(s.quantity),
      formatBRL(Number(s.total)),
      s.paymentMethod,
      s.paymentStatus === 'pending' ? 'Pendente' : 'Pago',
    ])
  autoTable(doc, {
    ...baseTable,
    theme: 'striped',
    startY: yPos,
    head: [['Data', 'Cliente', 'Produto', 'Tam', 'Cor', 'Qtd', 'Total', 'Pagto', 'Status']],
    body: rows.length > 0 ? rows : [['—', '—', 'Sem vendas no periodo', '—', '—', '0', formatBRL(0), '—', '—']],
    bodyStyles: { fontSize: 7.5, textColor: DARK },
    headStyles: { ...baseTable.headStyles, fontSize: 8 },
    columnStyles: {
      0: { cellWidth: 20 },
      1: { cellWidth: 24 },
      2: { cellWidth: 38 },
      3: { cellWidth: 10, halign: 'center' },
      4: { cellWidth: 18 },
      5: { cellWidth: 10, halign: 'center' },
      6: { cellWidth: 22, halign: 'right' },
      7: { cellWidth: 20, halign: 'center' },
      8: { cellWidth: 20, halign: 'center' },
    },
  })

  const totalPages = doc.getNumberOfPages()
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(...GRAY)
    doc.text(
      `AMÔFIT — SE AME. SE MOVA. — ${report.periodTitle} — Página ${i} de ${totalPages}`,
      pageWidth / 2,
      doc.internal.pageSize.getHeight() - 7,
      { align: 'center' }
    )
  }

  doc.save(`relatorio_amofit_${periodSlug(report.periodTitle)}.pdf`)
}

/**
 * Generates a CSV (Excel-friendly, ";" separated) with the same numbers as the screen
 * for the selected period, followed by every sale of the period.
 *
 * @param report The analysis computed for the screen.
 */
export function generateAnalysisCSV(report: AnalysisReport): void {
  const lines: string[] = []
  const add = (cols: string[]) => lines.push(cols.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';'))
  const hasCompare = report.compareLabel !== null

  add([`AMÔFIT — Relatório de vendas — ${report.periodTitle}`])
  add([`Gerado em: ${formatFullDate(new Date())}`])
  if (hasCompare) add([`Comparado com: ${report.compareLabel}`])
  lines.push('')

  add(['═══ NÚMEROS DO PERÍODO ═══'])
  add(hasCompare ? ['Indicador', 'Valor', 'Variação'] : ['Indicador', 'Valor'])
  for (const k of report.kpis) add(hasCompare ? [k.label, k.value, k.delta ?? '—'] : [k.label, k.value])
  lines.push('')

  add(['═══ VENDAS AO LONGO DO PERÍODO ═══'])
  add(hasCompare ? ['Trecho', 'Período atual (R$)', `${report.compareLabel} (R$)`] : ['Trecho', 'Vendas (R$)'])
  for (const b of report.buckets) add(hasCompare ? [b.label, csvMoney(b.cur), csvMoney(b.prev ?? 0)] : [b.label, csvMoney(b.cur)])
  lines.push('')

  add(['═══ MAIS VENDIDOS ═══'])
  add(['Produto', 'Peças', 'Faturamento (R$)'])
  for (const t of report.top) add([t.name, String(t.qty), csvMoney(t.revenue)])
  lines.push('')

  add(['═══ FORMAS DE PAGAMENTO ═══'])
  add(['Forma', 'Total (R$)', '%'])
  for (const p of report.payments) add([p.method, csvMoney(p.value), p.pct.toFixed(1).replace('.', ',')])
  lines.push('')

  add(['═══ FIADOS EM ABERTO (TODOS) ═══'])
  add(['Cliente', 'Em aberto desde', 'Valor em aberto (R$)'])
  for (const r of report.fiados.rows) add([r.name, formatShortDate(r.since), csvMoney(r.remaining)])
  add(['TOTAL', '', csvMoney(report.fiados.total)])
  lines.push('')

  add(['═══ VENDAS DO PERÍODO ═══'])
  add(['Data', 'Cliente', 'Ref / SKU', 'Produto', 'Categoria', 'Tamanho', 'Cor', 'Qtd', 'Valor Unit. (R$)', 'Total (R$)', 'Pago (R$)', 'Método', 'Parcelas', 'Status'])
  for (const s of report.sales) {
    if (s.type !== 'sale') continue
    add([
      formatFullDate(s.createdAt),
      s.customerName || '—',
      s.sku || '—',
      s.productName,
      s.category,
      s.size,
      s.color || '—',
      String(s.quantity),
      csvMoney(Number(s.unitPrice)),
      csvMoney(Number(s.total)),
      csvMoney(Number(s.amountPaid || 0)),
      s.paymentMethod,
      String(s.installments || 1),
      s.paymentStatus === 'pending' ? 'Pendente' : 'Pago',
    ])
  }

  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.setAttribute('href', url)
  link.setAttribute('download', `relatorio_amofit_${periodSlug(report.periodTitle)}.csv`)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
