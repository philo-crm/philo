import { and, eq, or } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { leadMessages } from '../db/schema.ts'

/**
 * Erasure — ADR-0019: a lead asking to be forgotten is not kept in the queue
 * either. Called with the lead's address before its row goes.
 */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export function deleteUnmatchedFrom(db: Db | Tx, email: string | null): void {
  if (email === null || email.trim() === '') return
  db.delete(leadMessages)
    .where(
      and(
        eq(leadMessages.status, 'unmatched'),
        or(eq(leadMessages.fromAddr, email.trim().toLowerCase()), eq(leadMessages.fromAddr, email.trim())),
      ),
    )
    .run()
}
