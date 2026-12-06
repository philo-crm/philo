import { sql, type SQL } from 'drizzle-orm'
import { leads } from '../db/schema.ts'
import { checkValue, MAX_SELECT_OPTIONS, type FieldDefinition, type FieldType } from '../fields/service.ts'

// Answer conditions on stage rules — ADR-0016. A rule may test the lead's
// typed field values as well as (or instead of) time. Every condition must
// hold. Conditions are checked against the rule's funnel when the rule is
// written; when it runs, a stored value that does not fit its field never
// satisfies a comparison, because the move happens with no person looking.

/** At most this many answer conditions on one rule. */
export const MAX_RULE_ANSWERS = 10

export const FIELD_ANSWER_OPS = [
  'set',
  'empty',
  'eq',
  'gt',
  'gte',
  'lt',
  'lte',
  'before',
  'onOrBefore',
  'after',
  'onOrAfter',
  'in',
  'includes',
] as const
export type FieldAnswerOp = (typeof FIELD_ANSWER_OPS)[number]

/** One condition on a typed field. `value` is absent for `set` and `empty`. */
export interface FieldAnswer {
  field: string
  op: FieldAnswerOp
  value?: string | number | boolean | string[]
}

export type AnswerCondition = FieldAnswer

/** The operators each field type takes, beside `set` and `empty`, which every type takes. */
const OPS_BY_TYPE: Record<FieldType, readonly FieldAnswerOp[]> = {
  text: ['eq'],
  number: ['eq', 'gt', 'gte', 'lt', 'lte'],
  date: ['eq', 'before', 'onOrBefore', 'after', 'onOrAfter'],
  boolean: ['eq'],
  select: ['in'],
  multi_select: ['includes'],
}

/** Which operators a field of this type takes, `set` and `empty` included. */
export function opsFor(type: FieldType): FieldAnswerOp[] {
  return ['set', 'empty', ...OPS_BY_TYPE[type]]
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

/** A non-empty list of distinct current option values, as `in` and `includes` take. */
function optionList(field: FieldDefinition, raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const values: unknown[] = raw
  if (values.length === 0 || values.length > MAX_SELECT_OPTIONS) return undefined
  if (!values.every((value) => typeof value === 'string' && field.options.some((option) => option.value === value))) return undefined
  const unique = [...new Set(values as string[])]
  return unique.length === values.length ? unique : undefined
}

/** One condition, checked against the funnel's fields, in its stored form; undefined when it does not fit. */
function parseOne(raw: unknown, fields: ReadonlyMap<string, FieldDefinition>): AnswerCondition | undefined {
  if (!isRecord(raw)) return undefined
  const keys = Object.keys(raw)
  if (!keys.every((key) => key === 'field' || key === 'op' || key === 'value')) return undefined
  const field = typeof raw['field'] === 'string' ? fields.get(raw['field']) : undefined
  if (field === undefined) return undefined
  const op = raw['op']
  if (typeof op !== 'string' || !opsFor(field.type).includes(op as FieldAnswerOp)) return undefined
  if (op === 'set' || op === 'empty') {
    return raw['value'] === undefined ? { field: field.key, op } : undefined
  }
  if (op === 'in' || op === 'includes') {
    const values = optionList(field, raw['value'])
    return values === undefined ? undefined : { field: field.key, op, value: values }
  }
  // A comparison takes one value the field itself would accept. A blank text
  // is "clear" to checkValue, so it is no value to compare with either.
  const value = checkValue(field, raw['value'])
  if (value === undefined || value === null || Array.isArray(value)) return undefined
  return { field: field.key, op: op as FieldAnswerOp, value }
}

/**
 * A rule's answer conditions as sent, checked against its funnel's fields.
 * Undefined when the list, or any condition in it, does not fit.
 */
export function parseAnswers(raw: unknown, fields: readonly FieldDefinition[]): AnswerCondition[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const list: unknown[] = raw
  if (list.length > MAX_RULE_ANSWERS) return undefined
  const byKey = new Map(fields.map((field) => [field.key, field]))
  const parsed: AnswerCondition[] = []
  for (const item of list) {
    const condition = parseOne(item, byKey)
    if (condition === undefined) return undefined
    parsed.push(condition)
  }
  return parsed
}

/** Answers as stored. The service wrote them, so this only drops what is not an object. */
export function readAnswers(raw: string): AnswerCondition[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is AnswerCondition => isRecord(item) && typeof item['field'] === 'string') : []
  } catch {
    return []
  }
}

/** The option values an `in` or `includes` condition names. */
function optionsNamed(condition: AnswerCondition): string[] {
  return Array.isArray(condition.value) ? condition.value : []
}

const COMPARE: Partial<Record<FieldAnswerOp, SQL>> = {
  eq: sql.raw('='),
  gt: sql.raw('>'),
  gte: sql.raw('>='),
  lt: sql.raw('<'),
  lte: sql.raw('<='),
  before: sql.raw('<'),
  onOrBefore: sql.raw('<='),
  after: sql.raw('>'),
  onOrAfter: sql.raw('>='),
}

/**
 * The SQL for one condition over `leads.field_values`. Paths are slugs
 * (FIELD_KEY_PATTERN) but still bound, never spliced. A field the funnel no
 * longer defines matches nothing; the service refuses to delete one a rule
 * names, so that is only a safety net.
 */
export function answerSql(condition: AnswerCondition, fields: ReadonlyMap<string, FieldDefinition>): SQL {
  const field = fields.get(condition.field)
  if (field === undefined) return sql`0`
  const at = `$.${field.key}`
  const path = sql`json_extract(${leads.fieldValues}, ${at})`
  const kind = sql`json_type(${leads.fieldValues}, ${at})`
  // No value: the key is missing or null, or holds a blank string or an empty list.
  const empty = sql`(coalesce(${kind}, 'null') = 'null' OR (${kind} = 'text' AND trim(${path}) = '') OR (${kind} = 'array' AND json_array_length(${leads.fieldValues}, ${at}) = 0))`
  switch (condition.op) {
    case 'empty':
      return empty
    case 'set':
      return sql`NOT ${empty}`
    case 'in':
    case 'includes': {
      const values = sql.join(
        optionsNamed(condition).map((value) => sql`${value}`),
        sql`, `,
      )
      return condition.op === 'in'
        ? sql`(${kind} = 'text' AND ${path} IN (${values}))`
        : sql`(${kind} = 'array' AND EXISTS (SELECT 1 FROM json_each(${leads.fieldValues}, ${at}) WHERE type = 'text' AND value IN (${values})))`
    }
    default: {
      const op = COMPARE[condition.op]!
      const value = condition.value
      switch (field.type) {
        case 'number':
          return typeof value === 'number' ? sql`(${kind} IN ('integer', 'real') AND ${path} ${op} ${value})` : sql`0`
        case 'date':
          return typeof value === 'string'
            ? sql`(${kind} = 'text' AND ${path} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND ${path} ${op} ${value})`
            : sql`0`
        case 'boolean':
          // json_extract hands back a JSON boolean as 1 or 0.
          return typeof value === 'boolean' ? sql`(${kind} IN ('true', 'false') AND ${path} = ${value ? 1 : 0})` : sql`0`
        case 'text':
          return typeof value === 'string' ? sql`(${kind} = 'text' AND ${path} = ${value})` : sql`0`
        default:
          return sql`0`
      }
    }
  }
}
