import { expect, test } from "bun:test"
import type { Comment } from "../src/model"
import {
  DEFAULT_COMMENT_FORMAT,
  commentValues,
  formatComments,
  parseCommentTemplate,
  renderTemplate,
} from "../src/comment/format"

function comment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: "c1",
    anchor: { file: "src/a.ts", hunkIndex: 0, side: "new", startLine: 169, endLine: 171 },
    fields: { level: "P1", COMMENT: "Do not add the full CoT." },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  }
}

test("parses reserved keys and derives custom fields in template order", () => {
  const parsed = parseCommentTemplate([
    "### [{{level}}] {{FILE}}#L{{LINE_RANGE}}",
    "{{owner}} / {{level}}",
    "> {{COMMENT}}",
  ].join("\n"))
  expect(parsed.missingBody).toBe(false)
  expect(parsed.fields).toEqual(["level", "owner"])
})

test("falls back to the default template when COMMENT is missing", () => {
  const parsed = parseCommentTemplate("### {{FILE}}#L{{LINE_RANGE}}")
  expect(parsed.missingBody).toBe(true)
  expect(parsed.source).toBe(DEFAULT_COMMENT_FORMAT)
  expect(parsed.fields).toEqual(["level"])
})

test("treats uppercase unknown keys as custom fields", () => {
  const parsed = parseCommentTemplate("{{LEVEL}} {{level}}\n> {{COMMENT}}")
  expect(parsed.fields).toEqual(["LEVEL", "level"])
})

test("formats one comment with derived and custom values", () => {
  const format = parseCommentTemplate(DEFAULT_COMMENT_FORMAT)
  const text = formatComments(format, [comment()])
  expect(text).toBe([
    "### [P1] src/a.ts#L169-171",
    "> Do not add the full CoT.",
  ].join("\n"))
})

test("quotes every line of a multiline body", () => {
  const format = parseCommentTemplate(DEFAULT_COMMENT_FORMAT)
  const text = formatComments(format, [comment({ fields: { level: "P2", COMMENT: "first\nsecond" } })])
  expect(text).toBe([
    "### [P2] src/a.ts#L169-171",
    "> first",
    "> second",
  ].join("\n"))
})

test("separates and orders comments by file order then line", () => {
  const format = parseCommentTemplate(DEFAULT_COMMENT_FORMAT)
  const text = formatComments(format, [
    comment({ id: "b", anchor: { file: "b.ts", hunkIndex: 0, side: "new", startLine: 5, endLine: 5 } }),
    comment({ id: "a", anchor: { file: "a.ts", hunkIndex: 0, side: "new", startLine: 9, endLine: 9 } }),
  ], { fileOrder: ["a.ts", "b.ts"] })
  expect(text.split("\n\n")).toHaveLength(2)
  expect(text.indexOf("a.ts#L9")).toBeLessThan(text.indexOf("b.ts#L5"))
})

test("renders empty reserved values and leaves unknown placeholders alone", () => {
  expect(commentValues(comment())).toMatchObject({
    FILE: "src/a.ts",
    START_LINE: "169",
    END_LINE: "171",
    LINE_RANGE: "169-171",
    SIDE: "new",
    SOURCE: "",
    BASE: "",
    DETAIL: "",
    level: "P1",
  })
  expect(renderTemplate("{{FILE}} {{MISSING}}", { FILE: "a.ts" })).toBe("a.ts {{MISSING}}")
})

test("does not expand placeholders inside the comment body", () => {
  const format = parseCommentTemplate(DEFAULT_COMMENT_FORMAT)
  const text = formatComments(format, [comment({ fields: { level: "P1", COMMENT: "see {{FILE}}" } })])
  expect(text).toContain("> see {{FILE}}")
})
