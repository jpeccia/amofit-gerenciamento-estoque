/**
 * Vale-troca: helpers used by the server actions (not a 'use server' file).
 * Restoring a credit is best-effort: it never throws, so undoing a sale never breaks.
 */
import { and, eq, isNull, sql } from 'drizzle-orm'
import { db, exchangeSchemaReady } from '@/lib/db'
import { storeCredits, storeCreditUses } from '@/lib/db/schema'

/** "AMO-4821": short code the shop reads out loud or types to find the credit. */
export function generateCreditCode(): string {
  return `AMO-${Math.floor(1000 + Math.random() * 9000)}`
}

/** Gives back the balance of every credit used by a sale that was undone. */
export async function restoreCreditUses(userId: string, saleGroupId: string | null | undefined): Promise<void> {
  if (!saleGroupId) return
  try {
    if (!(await exchangeSchemaReady)) return
    const uses = await db
      .select()
      .from(storeCreditUses)
      .where(and(eq(storeCreditUses.userId, userId), eq(storeCreditUses.saleGroupId, saleGroupId), isNull(storeCreditUses.deletedAt)))
    for (const use of uses) {
      await db.transaction(async (tx) => {
        await tx.update(storeCreditUses).set({ deletedAt: new Date() }).where(eq(storeCreditUses.id, use.id))
        await tx
          .update(storeCredits)
          .set({ balance: sql`${storeCredits.balance} + ${use.amount}`, status: 'ativo' })
          .where(and(eq(storeCredits.id, use.creditId), eq(storeCredits.userId, userId)))
      })
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        service_name: 'store-credit',
        message: 'Falha ao devolver o saldo do vale da venda desfeita',
        error: err instanceof Error ? err.message : String(err),
      })
    )
  }
}
