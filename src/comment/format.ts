import type { Comment } from "../model"

/**
 * Reserved placeholders are filled by the viewer. Any other placeholder is a
 * user field derived from the template, so editing the template edits the form.
 */
export const RESERVED_COMMENT_KEYS = [
  "FILE",
  "START_LINE",
  "END_LINE",
  "LINE_RANGE",
  "SIDE",
  "COMMENT",
  "SOURCE",
  "BASE",
  "DETAIL",
  "CREATED_AT",
] as const

export const COMMENT_BODY_KEY = "COMMENT"

export const DEFAULT_COMMENT_FORMAT = [
  "### [{{level}}] {{FILE}}#L{{LINE_RANGE}}",
  "> {{COMMENT}}",
].join("\n")

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g
const COMMENT_PLACEHOLDER = /\{\{\s*COMMENT\s*\}\}/

export type CommentTemplate = {
  readonly source: string
  /** Custom fields in template order. Does not include `COMMENT`. */
  readonly fields: readonly string[]
  /** The user template lacked a `COMMENT` placeholder and was replaced. */
  readonly missingBody: boolean
}

export type CommentFormatContext = {
  readonly source?: string
  readonly base?: string
  readonly detail?: string
  readonly fileOrder?: readonly string[]
}

export function parseCommentTemplate(input: string | undefined): CommentTemplate {
  const missingBody = input === undefined || !COMMENT_PLACEHOLDER.test(input)
  if (missingBody) {
    return {
      source: DEFAULT_COMMENT_FORMAT,
      fields: customFields(DEFAULT_COMMENT_FORMAT),
      missingBody: input !== undefined,
    }
  }
  return { source: input!, fields: customFields(input!), missingBody: false }
}

export function customFields(source: string): string[] {
  const fields: string[] = []
  for (const match of source.matchAll(PLACEHOLDER)) {
    const key = match[1]!
    if (key === COMMENT_BODY_KEY || isReserved(key) || fields.includes(key)) continue
    fields.push(key)
  }
  return fields
}

export function isReserved(key: string) {
  return (RESERVED_COMMENT_KEYS as readonly string[]).includes(key)
}

export function lineRange(start: number, end: number) {
  return start === end ? String(start) : `${start}-${end}`
}

export function formatComments(
  template: CommentTemplate,
  comments: readonly Comment[],
  context: CommentFormatContext = {},
): string {
  const order = context.fileOrder ?? []
  const rank = (file: string) => {
    const index = order.indexOf(file)
    return index === -1 ? order.length : index
  }
  const sorted = [...comments].sort((left, right) =>
    rank(left.anchor.file) - rank(right.anchor.file)
    || left.anchor.startLine - right.anchor.startLine
    || left.anchor.endLine - right.anchor.endLine
    || left.createdAt.localeCompare(right.createdAt))
  return sorted.map((comment) => formatComment(template, comment, context)).join("\n\n")
}

export function formatComment(
  template: CommentTemplate,
  comment: Comment,
  context: CommentFormatContext = {},
): string {
  return renderTemplate(template.source, commentValues(comment, context))
}

export function commentValues(comment: Comment, context: CommentFormatContext = {}): Record<string, string> {
  const { anchor, fields } = comment
  return {
    FILE: anchor.file,
    START_LINE: String(anchor.startLine),
    END_LINE: String(anchor.endLine),
    LINE_RANGE: lineRange(anchor.startLine, anchor.endLine),
    SIDE: anchor.side,
    COMMENT: fields[COMMENT_BODY_KEY] ?? "",
    SOURCE: context.source ?? "",
    BASE: context.base ?? "",
    DETAIL: context.detail ?? "",
    CREATED_AT: comment.createdAt,
    ...fields,
  }
}

/** `> {{COMMENT}}` must prefix every line so the whole body stays in the quote. */
export function renderTemplate(source: string, values: Readonly<Record<string, string>>): string {
  return source.split("\n").map((line) => renderLine(line, values)).join("\n")
}

function renderLine(line: string, values: Readonly<Record<string, string>>): string {
  // Replace fields first and COMMENT last. String.replace never rescans the
  // replacement text, so a body that mentions `{{FILE}}` stays literal.
  const fields = line.replace(PLACEHOLDER, (whole, key: string) =>
    key === COMMENT_BODY_KEY ? whole : values[key] ?? whole)
  const match = COMMENT_PLACEHOLDER.exec(fields)
  if (!match) return fields
  const prefix = fields.slice(0, match.index)
  const body = values[COMMENT_BODY_KEY] ?? ""
  const replacement = /^\s*>/.test(prefix) ? body.replace(/\n/g, `\n${prefix}`) : body
  return fields.replace(new RegExp(COMMENT_PLACEHOLDER.source, "g"), replacement)
}

export function commentPreview(comment: Comment, max = 60) {
  const body = (comment.fields[COMMENT_BODY_KEY] ?? "").replace(/\s+/g, " ").trim()
  return body.length > max ? `${body.slice(0, max - 1)}…` : body
}

export function commentLabel(comment: Comment) {
  return `${comment.anchor.file}:L${lineRange(comment.anchor.startLine, comment.anchor.endLine)}`
}
