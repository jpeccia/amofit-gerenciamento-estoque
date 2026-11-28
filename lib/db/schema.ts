import {
  pgTable,
  text,
  timestamp,
  boolean,
  serial,
  integer,
  numeric,
  index,
} from 'drizzle-orm/pg-core'

// --- Better Auth required tables -------------------------------------------
// Column names are camelCase to match Better Auth's defaults. Do not rename.

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('emailVerified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
})

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expiresAt').notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
})

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  accessTokenExpiresAt: timestamp('accessTokenExpiresAt'),
  refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt'),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
})

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expiresAt').notNull(),
  createdAt: timestamp('createdAt').defaultNow(),
  updatedAt: timestamp('updatedAt').defaultNow(),
})

// --- App tables ------------------------------------------------------------

export const products = pgTable('products', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  name: text('name').notNull(),
  category: text('category').notNull(),
  size: text('size').notNull(),
  quantity: integer('quantity').notNull().default(0),
  price: numeric('price', { precision: 10, scale: 2 }).notNull().default('0'),
  costPrice: numeric('costPrice', { precision: 10, scale: 2 }),
  colors: text('colors'),
  sku: text('sku'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
}, (table) => [
  index('products_user_id_idx').on(table.userId),
])

export const sales = pgTable('sales', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  productId: integer('productId'),
  productName: text('productName').notNull(),
  category: text('category').notNull(),
  size: text('size').notNull(),
  quantity: integer('quantity').notNull().default(1),
  unitPrice: numeric('unitPrice', { precision: 10, scale: 2 })
    .notNull()
    .default('0'),
  unitCost: numeric('unitCost', { precision: 10, scale: 2 }),
  total: numeric('total', { precision: 10, scale: 2 }).notNull().default('0'),
  paymentMethod: text('paymentMethod').notNull(),
  type: text('type').notNull().default('sale'),
  color: text('color'),
  installments: integer('installments').notNull().default(1),
  paymentStatus: text('paymentStatus').notNull().default('paid'),
  customerName: text('customerName'),
  sku: text('sku'),
  amountPaid: numeric('amountPaid', { precision: 10, scale: 2 })
    .notNull()
    .default('0.00'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  saleGroupId: text('saleGroupId'),
  deletedAt: timestamp('deletedAt'),
  paidAt: timestamp('paidAt'),
  cashClosureId: integer('cashClosureId'),
  cashClosedAt: timestamp('cashClosedAt'),
}, (table) => [
  index('sales_user_id_idx').on(table.userId),
  index('sales_created_at_idx').on(table.createdAt),
  index('sales_cash_closure_id_idx').on(table.cashClosureId),
])

export const cashClosures = pgTable('cash_closures', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  closedAt: timestamp('closedAt').notNull().defaultNow(),
  openingDate: timestamp('openingDate').notNull().defaultNow(),
  closingDate: timestamp('closingDate').notNull().defaultNow(),
  totalSales: numeric('totalSales', { precision: 10, scale: 2 }).notNull().default('0.00'),
  totalPurchases: numeric('totalPurchases', { precision: 10, scale: 2 }).notNull().default('0.00'),
  netBalance: numeric('netBalance', { precision: 10, scale: 2 }).notNull().default('0.00'),
  totalCash: numeric('totalCash', { precision: 10, scale: 2 }).notNull().default('0.00'),
  totalPix: numeric('totalPix', { precision: 10, scale: 2 }).notNull().default('0.00'),
  totalCard: numeric('totalCard', { precision: 10, scale: 2 }).notNull().default('0.00'),
  totalPending: numeric('totalPending', { precision: 10, scale: 2 }).notNull().default('0.00'),
  itemsSold: integer('itemsSold').notNull().default(0),
  salesCount: integer('salesCount').notNull().default(0),
  salesSnapshot: text('salesSnapshot').notNull().default('[]'),
  notes: text('notes'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  // Caixa novo (todas opcionais: fechamentos antigos ficam sem esses dados)
  sessionId: integer('sessionId'),
  openingAmount: numeric('openingAmount', { precision: 10, scale: 2 }),
  cashIn: numeric('cashIn', { precision: 10, scale: 2 }),
  cashOut: numeric('cashOut', { precision: 10, scale: 2 }),
  fiadoReceived: numeric('fiadoReceived', { precision: 10, scale: 2 }),
  expectedCash: numeric('expectedCash', { precision: 10, scale: 2 }),
  countedCash: numeric('countedCash', { precision: 10, scale: 2 }),
  cashDifference: numeric('cashDifference', { precision: 10, scale: 2 }),
  grossProfit: numeric('grossProfit', { precision: 10, scale: 2 }),
  countDetail: text('countDetail'),
  checks: text('checks'),
}, (table) => [
  index('cash_closures_user_id_idx').on(table.userId),
  index('cash_closures_closed_at_idx').on(table.closedAt),
])

/** Um caixa aberto (do "Abrir caixa" até o fechamento). */
export const cashSessions = pgTable('cash_sessions', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  openedAt: timestamp('openedAt').notNull().defaultNow(),
  openingAmount: numeric('openingAmount', { precision: 10, scale: 2 }).notNull().default('0.00'),
  openedByName: text('openedByName'),
  status: text('status').notNull().default('open'),
  closedAt: timestamp('closedAt'),
  closureId: integer('closureId'),
}, (table) => [
  index('cash_sessions_user_id_idx').on(table.userId),
])

/** Dinheiro que entra ou sai da gaveta sem ser venda ("Colocar dinheiro" / "Retirar dinheiro"). */
export const cashMovements = pgTable('cash_movements', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  sessionId: integer('sessionId').notNull(),
  type: text('type').notNull(), // 'colocar' | 'retirar'
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  reason: text('reason'),
  createdByName: text('createdByName'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
}, (table) => [
  index('cash_movements_session_idx').on(table.sessionId),
])

/**
 * Dinheiro efetivamente recebido, com a forma de pagamento: na venda paga e em cada
 * recebimento de fiado. É o que a gaveta e a conferência de Pix/cartão usam.
 */
export const salePayments = pgTable('sale_payments', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  saleId: integer('saleId'),
  saleGroupId: text('saleGroupId'),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  method: text('method').notNull(),
  kind: text('kind').notNull(), // 'venda' | 'fiado' | 'ajuste'
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  deletedAt: timestamp('deletedAt'),
}, (table) => [
  index('sale_payments_user_created_idx').on(table.userId, table.createdAt),
  index('sale_payments_group_idx').on(table.saleGroupId),
])

/** Vale-troca: crédito da cliente gerado numa troca/devolução, usado depois como pagamento. */
export const storeCredits = pgTable('store_credits', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  code: text('code').notNull(),
  customerName: text('customerName').notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  balance: numeric('balance', { precision: 10, scale: 2 }).notNull(),
  expiresAt: timestamp('expiresAt'),
  status: text('status').notNull().default('ativo'), // 'ativo' | 'usado' | 'cancelado'
  originSaleGroupId: text('originSaleGroupId'),
  exchangeId: integer('exchangeId'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  deletedAt: timestamp('deletedAt'),
}, (table) => [
  index('store_credits_user_idx').on(table.userId),
])

/** Cada uso de um vale numa venda (para devolver o saldo se a venda for desfeita). */
export const storeCreditUses = pgTable('store_credit_uses', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  creditId: integer('creditId').notNull(),
  saleGroupId: text('saleGroupId').notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  deletedAt: timestamp('deletedAt'),
}, (table) => [
  index('store_credit_uses_group_idx').on(table.saleGroupId),
])

/** Código de barras da etiqueta (do fornecedor) → peça e cor. Aprende na hora da venda. */
export const productBarcodes = pgTable('product_barcodes', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  code: text('code').notNull(),
  productId: integer('productId').notNull(),
  color: text('color'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
}, (table) => [
  index('product_barcodes_user_idx').on(table.userId),
])

/** Configurações da loja (chave Pix, meta do mês…), iguais em todos os aparelhos. */
export const storeSettings = pgTable('store_settings', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  key: text('key').notNull(),
  value: text('value').notNull(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
}, (table) => [
  index('store_settings_user_idx').on(table.userId),
])

/** Contato da cliente (o app não tem cadastro: a cliente é o nome nas vendas). */
export const customerContacts = pgTable('customer_contacts', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  /** Nome sem acento e em minúsculas (como a busca de clientes compara). */
  nameKey: text('nameKey').notNull(),
  name: text('name').notNull(),
  phone: text('phone'),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
}, (table) => [
  index('customer_contacts_user_idx').on(table.userId),
])

/** Registro de cada troca/devolução feita a partir de uma venda. */
export const saleExchanges = pgTable('sale_exchanges', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  originSaleGroupId: text('originSaleGroupId').notNull(),
  customerName: text('customerName'),
  returnedValue: numeric('returnedValue', { precision: 10, scale: 2 }).notNull(),
  takenValue: numeric('takenValue', { precision: 10, scale: 2 }).notNull(),
  difference: numeric('difference', { precision: 10, scale: 2 }).notNull(),
  settleMethod: text('settleMethod'),
  creditId: integer('creditId'),
  detail: text('detail').notNull().default('{}'),
  createdByName: text('createdByName'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  /** Quando a troca foi desfeita (null = vale). */
  undoneAt: timestamp('undoneAt'),
}, (table) => [
  index('sale_exchanges_user_idx').on(table.userId),
  index('sale_exchanges_group_idx').on(table.originSaleGroupId),
])
