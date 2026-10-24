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

export const db = drizzle(pool, { schema })
