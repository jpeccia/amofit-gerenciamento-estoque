import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
})

// Asynchronously ensure the new saleGroupId column exists in PostgreSQL and retroactively group old sales
pool
  .query('ALTER TABLE sales ADD COLUMN IF NOT EXISTS "saleGroupId" TEXT;')
  .then(() => {
    return pool.query('ALTER TABLE sales ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP;')
  })
  .then(() => {
    return pool.query('ALTER TABLE sales ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP;')
  })
  .then(() => {
    return pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS "costPrice" NUMERIC(10, 2);')
  })
  .then(() => {
    return pool.query('ALTER TABLE sales ADD COLUMN IF NOT EXISTS "unitCost" NUMERIC(10, 2);')
  })
  .then(() => {
    return pool.query(`
      WITH grouped_sales AS (
        SELECT 
          "userId", 
          "createdAt", 
          "customerName", 
          "paymentMethod", 
          md5("userId" || "createdAt"::text || COALESCE("customerName", '') || "paymentMethod") AS generated_group_id
        FROM sales
        WHERE "saleGroupId" IS NULL AND "type" = 'sale'
      )
      UPDATE sales s
      SET "saleGroupId" = gs.generated_group_id
      FROM grouped_sales gs
      WHERE s."userId" = gs."userId"
        AND s."createdAt" = gs."createdAt"
        AND COALESCE(s."customerName", '') = COALESCE(gs."customerName", '')
        AND s."paymentMethod" = gs."paymentMethod"
        AND s."saleGroupId" IS NULL
        AND s."type" = 'sale';
    `)
  })
  .then(() => {
    return pool.query(`
      CREATE TABLE IF NOT EXISTS cash_closures (
        id SERIAL PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "closedAt" TIMESTAMP NOT NULL DEFAULT NOW(),
        "openingDate" TIMESTAMP NOT NULL DEFAULT NOW(),
        "closingDate" TIMESTAMP NOT NULL DEFAULT NOW(),
        "totalSales" NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
        "totalPurchases" NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
        "netBalance" NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
        "totalCash" NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
        "totalPix" NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
        "totalCard" NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
        "totalPending" NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
        "itemsSold" INTEGER NOT NULL DEFAULT 0,
        "salesCount" INTEGER NOT NULL DEFAULT 0,
        "salesSnapshot" TEXT NOT NULL DEFAULT '[]',
        "notes" TEXT,
        "createdAt" TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS cash_closures_user_id_idx ON cash_closures ("userId");
      CREATE INDEX IF NOT EXISTS cash_closures_closed_at_idx ON cash_closures ("closedAt");
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS "cashClosureId" INTEGER;
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS "cashClosedAt" TIMESTAMP;
    `)
  })
  .catch((err) => {
    console.error('Falha ao rodar schema check / migrações retroativas:', err)
  })

// Caixa novo: abertura, dinheiro colocado/retirado e pagamentos recebidos.
// Corrente separada da de cima (uma falha lá não impede esta) e só com adições.
export const cashSchemaReady = pool
  .query(`
    CREATE TABLE IF NOT EXISTS cash_sessions (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "openedAt" TIMESTAMP NOT NULL DEFAULT NOW(),
      "openingAmount" NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
      "openedByName" TEXT,
      "status" TEXT NOT NULL DEFAULT 'open',
      "closedAt" TIMESTAMP,
      "closureId" INTEGER
    );
    CREATE INDEX IF NOT EXISTS cash_sessions_user_id_idx ON cash_sessions ("userId");

    CREATE TABLE IF NOT EXISTS cash_movements (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "sessionId" INTEGER NOT NULL,
      "type" TEXT NOT NULL,
      "amount" NUMERIC(10, 2) NOT NULL,
      "reason" TEXT,
      "createdByName" TEXT,
      "createdAt" TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS cash_movements_session_idx ON cash_movements ("sessionId");

    CREATE TABLE IF NOT EXISTS sale_payments (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "saleId" INTEGER,
      "saleGroupId" TEXT,
      "amount" NUMERIC(10, 2) NOT NULL,
      "method" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "createdAt" TIMESTAMP NOT NULL DEFAULT NOW(),
      "deletedAt" TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS sale_payments_user_created_idx ON sale_payments ("userId", "createdAt");
    CREATE INDEX IF NOT EXISTS sale_payments_group_idx ON sale_payments ("saleGroupId");
  `)
  .then(() =>
    pool.query(`
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "sessionId" INTEGER;
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "openingAmount" NUMERIC(10, 2);
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "cashIn" NUMERIC(10, 2);
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "cashOut" NUMERIC(10, 2);
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "fiadoReceived" NUMERIC(10, 2);
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "expectedCash" NUMERIC(10, 2);
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "countedCash" NUMERIC(10, 2);
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "cashDifference" NUMERIC(10, 2);
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "grossProfit" NUMERIC(10, 2);
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "countDetail" TEXT;
      ALTER TABLE cash_closures ADD COLUMN IF NOT EXISTS "checks" TEXT;
    `)
  )
  .then(() => true)
  .catch((err) => {
    console.error('Falha ao preparar as tabelas do caixa novo:', err)
    return false
  })

// Trocas e vale-troca: só tabelas novas (nada muda nas que já existem).
export const exchangeSchemaReady = pool
  .query(`
    CREATE TABLE IF NOT EXISTS store_credits (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "code" TEXT NOT NULL,
      "customerName" TEXT NOT NULL,
      "amount" NUMERIC(10, 2) NOT NULL,
      "balance" NUMERIC(10, 2) NOT NULL,
      "expiresAt" TIMESTAMP,
      "status" TEXT NOT NULL DEFAULT 'ativo',
      "originSaleGroupId" TEXT,
      "exchangeId" INTEGER,
      "createdAt" TIMESTAMP NOT NULL DEFAULT NOW(),
      "deletedAt" TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS store_credits_user_idx ON store_credits ("userId");

    CREATE TABLE IF NOT EXISTS store_credit_uses (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "creditId" INTEGER NOT NULL,
      "saleGroupId" TEXT NOT NULL,
      "amount" NUMERIC(10, 2) NOT NULL,
      "createdAt" TIMESTAMP NOT NULL DEFAULT NOW(),
      "deletedAt" TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS store_credit_uses_group_idx ON store_credit_uses ("saleGroupId");

    CREATE TABLE IF NOT EXISTS sale_exchanges (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "originSaleGroupId" TEXT NOT NULL,
      "customerName" TEXT,
      "returnedValue" NUMERIC(10, 2) NOT NULL,
      "takenValue" NUMERIC(10, 2) NOT NULL,
      "difference" NUMERIC(10, 2) NOT NULL,
      "settleMethod" TEXT,
      "creditId" INTEGER,
      "detail" TEXT NOT NULL DEFAULT '{}',
      "createdByName" TEXT,
      "createdAt" TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS sale_exchanges_user_idx ON sale_exchanges ("userId");
    CREATE INDEX IF NOT EXISTS sale_exchanges_group_idx ON sale_exchanges ("originSaleGroupId");
    ALTER TABLE sale_exchanges ADD COLUMN IF NOT EXISTS "undoneAt" TIMESTAMP;
  `)
  .then(() => true)
  .catch((err) => {
    console.error('Falha ao preparar as tabelas de troca e vale:', err)
    return false
  })

// Telefone das clientes: tabela nova (nada muda nas que já existem).
export const contactsSchemaReady = pool
  .query(`
    CREATE TABLE IF NOT EXISTS customer_contacts (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "nameKey" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "phone" TEXT,
      "updatedAt" TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS customer_contacts_user_idx ON customer_contacts ("userId");
    CREATE UNIQUE INDEX IF NOT EXISTS customer_contacts_user_name_uq ON customer_contacts ("userId", "nameKey");
  `)
  .then(() => true)
  .catch((err) => {
    console.error('Falha ao preparar a tabela de contatos:', err)
    return false
  })

// Configurações da loja (Pix, meta): tabela nova (nada muda nas que já existem).
export const settingsSchemaReady = pool
  .query(`
    CREATE TABLE IF NOT EXISTS store_settings (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "key" TEXT NOT NULL,
      "value" TEXT NOT NULL,
      "updatedAt" TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS store_settings_user_idx ON store_settings ("userId");
    CREATE UNIQUE INDEX IF NOT EXISTS store_settings_user_key_uq ON store_settings ("userId", "key");
  `)
  .then(() => true)
  .catch((err) => {
    console.error('Falha ao preparar a tabela de configurações:', err)
    return false
  })

// Códigos de barras das etiquetas: tabela nova (nada muda nas que já existem).
export const barcodesSchemaReady = pool
  .query(`
    CREATE TABLE IF NOT EXISTS product_barcodes (
      id SERIAL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "code" TEXT NOT NULL,
      "productId" INTEGER NOT NULL,
      "color" TEXT,
      "createdAt" TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS product_barcodes_user_idx ON product_barcodes ("userId");
    CREATE UNIQUE INDEX IF NOT EXISTS product_barcodes_user_code_uq ON product_barcodes ("userId", "code");
  `)
  .then(() => true)
  .catch((err) => {
    console.error('Falha ao preparar a tabela de códigos de barras:', err)
    return false
  })

export const db = drizzle(pool, { schema })
