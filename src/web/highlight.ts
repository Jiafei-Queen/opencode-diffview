const KEYWORDS = new Set([
  "abstract", "and", "as", "assert", "async", "await", "begin", "break", "case", "catch", "chan",
  "class", "const", "continue", "debugger", "declare", "default", "defer", "def", "del", "delete",
  "do", "done", "echo", "elif", "else", "end", "enum", "esac", "except", "export", "extends", "fallthrough",
  "false", "final", "finally", "fi", "fn", "for", "from", "func", "function", "go", "if", "implements",
  "impl", "import", "in", "include", "instanceof", "interface", "is", "lambda", "let", "local", "loop",
  "match", "mod", "module", "mut", "namespace", "new", "nil", "None", "not", "null", "object", "of", "or",
  "override", "package", "pass", "private", "protected", "pub", "public", "raise", "range", "readonly",
  "require", "return", "select", "static", "struct", "super", "switch", "synchronized", "template", "then",
  "this", "throw", "throws", "trait", "true", "try", "type", "typeof", "undefined", "unless", "until",
  "use", "using", "var", "virtual", "void", "where", "while", "with", "yield", "False", "True", "elif",
])

const TYPES = new Set([
  "Any", "Array", "BigInt", "Boolean", "Box", "Date", "Dict", "Error", "Function", "List", "Map",
  "Number", "Object", "Option", "Optional", "Promise", "Record", "RegExp", "Result", "Set", "String",
  "Symbol", "Tuple", "Vec", "any", "bool", "boolean", "byte", "char", "double", "f32", "f64", "float",
  "i16", "i32", "i64", "i8", "int", "isize", "long", "never", "number", "object", "short", "str", "string",
  "u16", "u32", "u64", "u8", "unknown", "usize",
])

const JS_EXTENSIONS: Record<string, string> = {
  js: "js", jsx: "js", ts: "js", tsx: "js", mjs: "js", cjs: "js", mts: "js", cts: "js",
  json: "json", jsonc: "json",
  py: "py", pyi: "py",
  rb: "hash", rake: "hash", gemspec: "hash",
  sh: "hash", bash: "hash", zsh: "hash", ksh: "hash", yaml: "hash", yml: "hash", toml: "hash",
  ini: "hash", conf: "hash", dockerfile: "hash", makefile: "hash", mk: "hash", tf: "hash", hcl: "hash",
  css: "css", scss: "css", sass: "css", less: "css",
  html: "markup", htm: "markup", xml: "markup", svg: "markup", xsl: "markup", vue: "markup", svelte: "markup",
  md: "markdown", markdown: "markdown",
  sql: "sql", lua: "lua",
  go: "c", rs: "c", java: "c", kt: "c", kts: "c", swift: "c", c: "c", h: "c", cc: "c", cpp: "c",
  cxx: "c", hpp: "c", cs: "c", php: "c", scala: "c", dart: "c", zig: "c", groovy: "c", m: "c",
  ex: "hash", exs: "hash", jl: "hash", r: "hash", ps1: "hash", nix: "hash",
  patch: "plain", diff: "plain", txt: "plain", lock: "plain",
}

export function languageForFile(file: string) {
  const name = file.split("/").pop()?.toLowerCase() ?? ""
  if (name === "dockerfile" || name === "makefile") return "hash"
  const dot = name.lastIndexOf(".")
  if (dot === -1) return "plain"
  const extension = name.slice(dot + 1)
  return JS_EXTENSIONS[extension] ?? "plain"
}

export function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function span(kind: string, text: string) {
  return `<span class="tok-${kind}">${escapeHtml(text)}</span>`
}

function isIdentifierStart(char: string) {
  return /[A-Za-z_$]/.test(char)
}

function isIdentifierPart(char: string) {
  return /[A-Za-z0-9_$]/.test(char)
}

const OPERATORS = /^[+\-*/%=<>!&|^~?]+/
const PUNCTUATION = /^[()[\]{}.,;:]/

export function highlightLine(text: string, language: string): string {
  switch (language) {
    case "plain":
      return escapeHtml(text)
    case "json":
      return highlightJson(text)
    case "css":
      return highlightCss(text)
    case "markup":
      return highlightMarkup(text)
    case "markdown":
      return highlightMarkdown(text)
    default:
      return highlightCode(text, language)
  }
}

function highlightJson(text: string) {
  let out = ""
  let index = 0
  while (index < text.length) {
    const char = text[index]!
    if (char === '"') {
      const end = readString(text, index, '"')
      const rest = text.slice(end)
      const key = /^\s*:/.test(rest)
      out += `<span class="tok-${key ? "variable" : "string"}">${escapeHtml(text.slice(index, end))}</span>`
      index = end
      continue
    }
    const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(index))
    if (number) {
      out += span("number", number[0])
      index += number[0].length
      continue
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(index))
    if (word) {
      out += ["true", "false", "null"].includes(word[0]) ? span("keyword", word[0]) : escapeHtml(word[0])
      index += word[0].length
      continue
    }
    if (/[{}[\],:]/.test(char)) {
      out += span("punctuation", char)
      index++
      continue
    }
    out += escapeHtml(char)
    index++
  }
  return out
}

function highlightCss(text: string) {
  let out = ""
  let index = 0
  while (index < text.length) {
    const rest = text.slice(index)
    if (rest.startsWith("/*")) {
      out += span("comment", rest)
      break
    }
    const char = rest[0]!
    if (char === '"' || char === "'") {
      const end = readString(text, index, char)
      out += span("string", text.slice(index, end))
      index = end
      continue
    }
    const property = /^([A-Za-z-]+)(?=\s*:)/.exec(rest)
    if (property) {
      out += span("function", property[1]!)
      index += property[1]!.length
      continue
    }
    const value = /^(#[0-9a-fA-F]{3,8}|\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|deg|fr)?)/.exec(rest)
    if (value) {
      out += span("number", value[0])
      index += value[0].length
      continue
    }
    const atRule = /^@[A-Za-z-]+/.exec(rest)
    if (atRule) {
      out += span("keyword", atRule[0])
      index += atRule[0].length
      continue
    }
    const word = /^[A-Za-z_-][A-Za-z0-9_-]*/.exec(rest)
    if (word) {
      out += escapeHtml(word[0])
      index += word[0].length
      continue
    }
    if (/[{}();:,]/.test(char)) {
      out += span("punctuation", char)
      index++
      continue
    }
    out += escapeHtml(char)
    index++
  }
  return out
}

function highlightMarkup(text: string) {
  if (text.trimStart().startsWith("<!--")) return span("comment", text)
  let out = ""
  let index = 0
  let inTag = false
  while (index < text.length) {
    const char = text[index]!
    if (!inTag) {
      if (char === "<") {
        inTag = true
        out += span("punctuation", "<")
        index++
        const closing = text[index] === "/" ? (index++, "/") : ""
        if (closing) out += span("punctuation", closing)
        const tag = /^[A-Za-z][A-Za-z0-9:-]*/.exec(text.slice(index))
        if (tag) {
          out += span("function", tag[0])
          index += tag[0].length
        }
        continue
      }
      out += escapeHtml(char)
      index++
      continue
    }
    if (char === ">") {
      out += span("punctuation", ">")
      inTag = false
      index++
      continue
    }
    const rest = text.slice(index)
    const string = /^(?:"[^"]*"|'[^']*')/.exec(rest)
    if (string) {
      out += span("string", string[0])
      index += string[0].length
      continue
    }
    const attribute = /^[A-Za-z_:][A-Za-z0-9_:.-]*/.exec(rest)
    if (attribute) {
      out += span("variable", attribute[0])
      index += attribute[0].length
      continue
    }
    if (char === "=") {
      out += span("operator", char)
      index++
      continue
    }
    if (char === "/") {
      out += span("punctuation", char)
      index++
      continue
    }
    out += escapeHtml(char)
    index++
  }
  return out
}

function highlightMarkdown(text: string) {
  let out = ""
  let index = 0
  const heading = /^(\s*#{1,6}\s+)(.*)$/.exec(text)
  if (heading) {
    out += span("keyword", heading[1]!)
    out += highlightInlineCode(heading[2]!)
    return out
  }
  if (/^\s*([-*+]|\d+\.)\s+/.test(text)) {
    const marker = /^\s*([-*+]|\d+\.)\s+/.exec(text)!
    out += span("operator", marker[0])
    index = marker[0].length
  }
  out += highlightInlineCode(text.slice(index))
  return out
}

function highlightInlineCode(text: string) {
  let out = ""
  let index = 0
  while (index < text.length) {
    const rest = text.slice(index)
    if (rest.startsWith("`")) {
      const end = text.indexOf("`", index + 1)
      if (end === -1) {
        out += escapeHtml(rest)
        break
      }
      out += span("string", text.slice(index, end + 1))
      index = end + 1
      continue
    }
    const link = /^\[([^\]]+)\]\(([^)]+)\)/.exec(rest)
    if (link) {
      out += span("function", link[1]!)
      out += span("string", link[2]!)
      index += link[0].length
      continue
    }
    out += escapeHtml(rest[0]!)
    index++
  }
  return out
}

function highlightCode(text: string, language: string) {
  const blockComments = language !== "hash" && language !== "sql" && language !== "lua"
  let out = ""
  let index = 0
  while (index < text.length) {
    const rest = text.slice(index)
    if (blockComments && rest.startsWith("/*")) {
      out += span("comment", rest)
      break
    }
    if ((language === "js" || language === "c") && rest.startsWith("//")) {
      out += span("comment", rest)
      break
    }
    if ((language === "py" || language === "hash") && rest[0] === "#") {
      out += span("comment", rest)
      break
    }
    if ((language === "sql" || language === "lua") && rest.startsWith("--")) {
      out += span("comment", rest)
      break
    }
    const char = rest[0]!
    if (char === '"' || char === "'" || (char === "`" && language === "js")) {
      const end = readString(text, index, char)
      out += span("string", text.slice(index, end))
      index = end
      continue
    }
    if ((language === "hash") && char === "$") {
      const variable = /^\$[A-Za-z_][A-Za-z0-9_]*/.exec(rest)
      if (variable) {
        out += span("variable", variable[0])
        index += variable[0].length
        continue
      }
    }
    const number = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[a-zA-Z_]*/.exec(rest)
    if (number) {
      out += span("number", number[0])
      index += number[0].length
      continue
    }
    if (isIdentifierStart(char)) {
      let end = index + 1
      while (end < text.length && isIdentifierPart(text[end]!)) end++
      const word = text.slice(index, end)
      let next = end
      while (next < text.length && text[next] === " ") next++
      if (KEYWORDS.has(word)) out += span("keyword", word)
      else if (TYPES.has(word)) out += span("type", word)
      else if (text[next] === "(") out += span("function", word)
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && language !== "hash") out += span("type", word)
      else out += escapeHtml(word)
      index = end
      continue
    }
    const operator = OPERATORS.exec(rest)
    if (operator) {
      out += span("operator", operator[0])
      index += operator[0].length
      continue
    }
    const punctuation = PUNCTUATION.exec(rest)
    if (punctuation) {
      out += span("punctuation", punctuation[0])
      index += punctuation[0].length
      continue
    }
    out += escapeHtml(char)
    index++
  }
  return out
}

function readString(text: string, start: number, quote: string) {
  let index = start + 1
  while (index < text.length) {
    const char = text[index]!
    if (char === "\\") {
      index += 2
      continue
    }
    if (char === quote) return index + 1
    index++
  }
  return text.length
}
