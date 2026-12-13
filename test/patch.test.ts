import { describe, expect, test } from "bun:test"
import { countPatch, fileFromPatchChunk, parsePatch } from "../src/provider/patch"
import { splitAddedPatch, splitHunkPatch, splitPatchHunks, patchRows } from "../src/util/diff"
import { ADDED_PATCH, MODIFIED_PATCH } from "./fixtures"

describe("patch provider", () => {
  test("normalizes modified and added files", () => {
    expect(parsePatch(MODIFIED_PATCH + ADDED_PATCH)).toEqual([
      { file: "src/hello.ts", patch: MODIFIED_PATCH, additions: 2, deletions: 1, status: "modified" },
      { file: "new.txt", patch: ADDED_PATCH, additions: 2, deletions: 0, status: "added" },
    ])
  })

  test("parses a generic unified patch", () => {
    const patch = MODIFIED_PATCH.slice(MODIFIED_PATCH.indexOf("--- "))
    expect(parsePatch(patch)[0]?.file).toBe("src/hello.ts")
  })

  test("recognizes generic additions and deletions through dev null", () => {
    const added = ADDED_PATCH.slice(ADDED_PATCH.indexOf("--- "))
    const deleted = added.replace("--- /dev/null", "--- a/new.txt").replace("+++ b/new.txt", "+++ /dev/null")
    expect(parsePatch(added)[0]?.status).toBe("added")
    expect(parsePatch(deleted)[0]?.status).toBe("deleted")
  })

  test("handles quoted paths and does not count file headers", () => {
    const patch = MODIFIED_PATCH.replaceAll("src/hello.ts", "src/hello world.ts")
    expect(fileFromPatchChunk(patch)).toBe("src/hello world.ts")
    expect(countPatch(patch)).toEqual({ additions: 2, deletions: 1 })
  })

  test("splits multiple hunks with a shared file prefix", () => {
    const patch = MODIFIED_PATCH + "@@ -10 +10,2 @@\n-old\n+new\n+last\n"
    const hunks = splitPatchHunks(patch)
    expect(hunks).toHaveLength(2)
    expect(hunks[1]?.patch).toContain("diff --git")
    expect(hunks[1]?.header).toBe("@@ -10 +10,2 @@")
  })

  test("splits full-file additions into valid patches", () => {
    const patch = `diff --git a/a.txt b/a.txt\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,3 @@\n+a\n+b\n+c`
    expect(splitAddedPatch(patch, 2)?.map((chunk) => chunk.patch)).toEqual([
      "diff --git a/a.txt b/a.txt\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,2 @@\n+a\n+b",
      "diff --git a/a.txt b/a.txt\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +3,1 @@\n+c",
    ])
  })

  test("splits a hunk at a content line and recomputes both headers", () => {
    const patch = `diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -10,4 +10,5 @@ fn main\n context\n-old\n+new\n+extra\n tail\n`
    const split = splitHunkPatch(patch, 4)!
    expect(split.before).toBe(
      "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -10,2 +10,3 @@ fn main\n context\n-old\n+new\n+extra",
    )
    expect(split.after).toBe(
      "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -12,1 +13,1 @@ fn main\n tail",
    )
  })

  test("returns the whole hunk when the card sits at the end", () => {
    const patch = `diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n`
    expect(splitHunkPatch(patch, 99)).toEqual({ before: patch })
  })

  test("counts unified rows separately from split rows", () => {
    const patch = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1,4 +1,4 @@
 context a
-old b
-old c
+new b
+new c
 context d
`
    // Unified shows both removed and added lines; split pairs them.
    expect(patchRows(patch, true)).toBe(6)
    expect(patchRows(patch)).toBe(4)
  })
})
