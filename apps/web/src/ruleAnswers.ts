import type { AnswerCondition, ChecklistItem, FieldAnswerOp, FieldDefinition, FieldType } from './api.ts'

// How the rule editor names a rule's answer conditions — ADR-0016. The server
// checks every condition; this only decides which choices to offer and how a
// condition reads back as words.

/** The operators each field type takes, in the order the editor offers them. */
const OPS_BY_TYPE: Record<FieldType, readonly FieldAnswerOp[]> = {
  text: ['eq', 'set', 'empty'],
  number: ['lt', 'lte', 'eq', 'gte', 'gt', 'set', 'empty'],
  date: ['before', 'onOrBefore', 'eq', 'onOrAfter', 'after', 'set', 'empty'],
  boolean: ['eq', 'set', 'empty'],
  select: ['in', 'set', 'empty'],
  multi_select: ['includes', 'set', 'empty'],
}

export function opsFor(type: FieldType): readonly FieldAnswerOp[] {
  return OPS_BY_TYPE[type]
}

/** The operator as the editor's menu and the rule sentence say it. */
export function opLabel(op: FieldAnswerOp, type: FieldType): string {
  switch (op) {
    case 'set':
      return 'has an answer'
    case 'empty':
      return 'has no answer'
    case 'eq':
      return type === 'date' ? 'is on' : 'is'
    case 'gt':
      return 'is over'
    case 'gte':
      return 'is at least'
    case 'lt':
      return 'is under'
    case 'lte':
      return 'is at most'
    case 'before':
      return 'is before'
    case 'onOrBefore':
      return 'is on or before'
    case 'after':
      return 'is after'
    case 'onOrAfter':
      return 'is on or after'
    case 'in':
      return 'is any of'
    case 'includes':
      return 'includes any of'
  }
}

export const CHECKLIST_STATUS_LABELS = { pass: 'passed', flag: 'flagged', pending: 'not finished' } as const
export const ITEM_RESULT_LABELS = { pass: 'passed', flag: 'flagged', unknown: 'not answered' } as const

function optionLabel(field: FieldDefinition, value: string): string {
  return field.options.find((option) => option.value === value)?.label ?? value
}

function orList(values: readonly string[]): string {
  if (values.length <= 1) return values[0] ?? ''
  return `${values.slice(0, -1).join(', ')} or ${values.at(-1)}`
}

/** One condition in words: "Years of experience is under 2", "the checklist is flagged". */
export function describeAnswer(answer: AnswerCondition, fields: readonly FieldDefinition[], items: readonly ChecklistItem[]): string {
  if ('checklist' in answer) return `the checklist is ${CHECKLIST_STATUS_LABELS[answer.checklist]}`
  if ('check' in answer) {
    const item = items.find((candidate) => candidate.key === answer.check)
    return `“${item?.question ?? answer.check}” is ${ITEM_RESULT_LABELS[answer.result]}`
  }
  const field = fields.find((candidate) => candidate.key === answer.field)
  if (field === undefined) return `${answer.field} ${answer.op}`
  const op = opLabel(answer.op, field.type)
  const value = answer.value
  if (value === undefined) return `${field.label} ${op}`
  if (Array.isArray(value)) return `${field.label} ${op} ${orList(value.map((item) => optionLabel(field, item)))}`
  if (typeof value === 'boolean') return `${field.label} ${op} ${value ? 'yes' : 'no'}`
  if (typeof value === 'number') return `${field.label} ${op} ${value.toLocaleString('en-US')}`
  return `${field.label} ${op} ${field.type === 'text' ? `“${value}”` : value}`
}

/** Several conditions joined: "a, b and c". */
export function describeAnswers(answers: readonly AnswerCondition[], fields: readonly FieldDefinition[], items: readonly ChecklistItem[]): string {
  const parts = answers.map((answer) => describeAnswer(answer, fields, items))
  if (parts.length <= 1) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}
