import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"
import type { BunPlugin } from "bun"
import path from "node:path"
import { buildWeb } from "./build-web"

const TARGETS = new Set([
  "darwin-arm64", "darwin-x64",
  "linux-arm64", "linux-x64", "linux-arm64-musl", "linux-x64-musl",
  "windows-arm64", "windows-x64",
])
const args = Bun.argv.slice(2)
const compile = args.includes("--compile")
const targetIndex = args.indexOf("--target")
const inlineTarget = args.find((arg) => arg.startsWith("--target="))?.slice("--target=".length)
const requestedTarget = inlineTarget ?? (targetIndex === -1 ? undefined : args[targetIndex + 1])
if (targetIndex !== -1 && !requestedTarget) throw new Error("--target requires a value.")
if (requestedTarget && !TARGETS.has(requestedTarget)) {
  throw new Error(`Unsupported target: ${requestedTarget}. Choose one of ${[...TARGETS].join(", ")}.`)
}
if (requestedTarget && !compile) throw new Error("--target requires --compile.")

const outdir = path.resolve(import.meta.dir, "../dist")
const target = requestedTarget ?? `${process.platform}-${process.arch}`
const windows = requestedTarget?.startsWith("windows") ?? process.platform === "win32"
const executable = windows ? "ocdiff.exe" : "ocdiff"
const output = requestedTarget ? path.join(outdir, requestedTarget) : outdir
const linux = target.startsWith("linux")
const musl = target.endsWith("-musl") || (linux && !requestedTarget && isMuslHost())
const arch = target.split("-")[1] as "arm64" | "x64"
const compileTarget = musl && !target.endsWith("-musl") ? `${target}-musl` : target
const plugins: BunPlugin[] = [createSolidTransformPlugin()]
// OpenTUI picks its native library at runtime from OPENTUI_LIBC. Without a
// build-time value both the glibc and musl packages are embedded, so pin the
// target's libc and stub the other package.
const libcDefine = compile && linux
  ? { define: { "process.env.OPENTUI_LIBC": JSON.stringify(musl ? "musl" : "glibc") } }
  : {}
if (compile && linux) plugins.push(dropOtherLibcPackage(arch, musl))
await buildWeb()
const result = await Bun.build({
  entrypoints: [path.resolve(import.meta.dir, "../src/index.ts")],
  plugins,
  format: "esm",
  target: "bun",
  minify: true,
  sourcemap: compile ? "none" : "external",
  ...libcDefine,
  ...(compile ? {
    compile: {
      autoloadBunfig: false,
      autoloadDotenv: false,
      autoloadTsconfig: false,
      autoloadPackageJson: false,
      target: `bun-${compileTarget.replace(/^windows/, "win32")}` as Bun.Build.CompileTarget,
      outfile: path.join(output, executable),
      execArgv: ["--smol", "--no-warnings", "--"],
    },
  } : { outdir }),
})
if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}
console.log(compile ? `Built ${path.join(output, executable)}` : "Built dist/index.js")

function isMuslHost() {
  if (process.platform !== "linux") return false
  try {
    const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } }
    return !report.header?.glibcVersionRuntime
  } catch {
    return false
  }
}

function dropOtherLibcPackage(arch: "arm64" | "x64", musl: boolean): BunPlugin {
  const filter = new RegExp(`^@opentui/core-linux-${arch}${musl ? "" : "-musl"}$`)
  return {
    name: "drop-unused-opentui-libc",
    setup(build) {
      build.onResolve({ filter }, (args) => ({ path: args.path, namespace: "opentui-libc-stub" }))
      build.onLoad({ filter: /.*/, namespace: "opentui-libc-stub" }, () => ({
        contents: 'export default ""',
        loader: "js",
      }))
    },
  }
}
