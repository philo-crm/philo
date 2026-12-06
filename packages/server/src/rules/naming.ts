import { asc, eq } from 'drizzle-orm'
import type { Db } from '../db/index.ts'
import { stageRules } from '../db/schema.ts'

// What a rule names among a funnel's fields — ADR-0016. Kept apart from the
// rest of the rules code, which reaches into leads and fields, so the fields
// service can ask without an import cycle.

/**
 * The rules of a funnel whose answer conditions name a field — or, with
 * `options`, name any of those option values of it. A field, or an option, a
 * rule names cannot be removed until the rule is changed.
 */
export function rulesNamingField(db: Pick<Db, 'select'>, funnelId: number, key: string, options?: readonly string[]): number[] {
  const rows = db
    .select({ id: stageRules.id, answers: stageRules.answers })
    .from(stageRules)
    .where(eq(stageRules.pipelineId, funnelId))
    .orderBy(asc(stageRules.id))
    .all()
  return rows.filter((row) => answersOf(row.answers).some((answer) => names(answer, key, options))).map((row) => row.id)
}

function answersOf(raw: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function names(answer: unknown, key: string, options: readonly string[] | undefined): boolean {
  if (typeof answer !== 'object' || answer === null) return false
  const { field, value } = answer as { field?: unknown; value?: unknown }
  if (field !== key) return false
  if (options === undefined) return true
  return Array.isArray(value) && value.some((item) => typeof item === 'string' && options.includes(item))
}
