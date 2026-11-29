import { openSync } from "node:fs"
import { ReadStream } from "node:tty"
import { dlopen, ptr } from "bun:ffi"

const GENERIC_READ = 0x80000000
const GENERIC_WRITE = 0x40000000
const FILE_SHARE_READ_WRITE = 0x3
const OPEN_EXISTING = 3
const ENABLE_PROCESSED_INPUT = 0x0001
const ENABLE_LINE_INPUT = 0x0002
const ENABLE_ECHO_INPUT = 0x0004
const ENABLE_WINDOW_INPUT = 0x0008
const ENABLE_MOUSE_INPUT = 0x0010
const ENABLE_VIRTUAL_TERMINAL_INPUT = 0x0200

/**
 * Console input for piped stdin on Windows. Bun's tty.ReadStream cannot
 * setRawMode on a non-zero fd (its Windows path needs a native handle that
 * fs-backed streams never get), so raw mode is applied through SetConsoleMode
 * on a separately opened read/write CONIN$ handle. Console mode flags belong
 * to the shared input buffer, so they also govern reads on the stream's fd.
 */
export function openConsoleInput(): ReadStream {
  const fd = openSync("CONIN$", "r+")
  const stream = new ReadStream(fd)
  const k32 = dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "ptr" },
    GetConsoleMode: { args: ["ptr", "ptr"], returns: "i32" },
    SetConsoleMode: { args: ["ptr", "u32"], returns: "i32" },
    CloseHandle: { args: ["ptr"], returns: "i32" },
  })
  const name = Buffer.from("CONIN$\0", "utf16le")
  const handle = k32.symbols.CreateFileW(ptr(name), GENERIC_READ | GENERIC_WRITE,
    FILE_SHARE_READ_WRITE, 0, OPEN_EXISTING, 0, 0)
  const mode = new Uint32Array(1)
  if (k32.symbols.GetConsoleMode(handle, ptr(mode)) === 0) {
    k32.symbols.CloseHandle(handle)
    stream.destroy()
    throw new Error("Could not open the console for interactive input.")
  }
  const original = mode[0]!
  const apply = (raw: boolean) => {
    const next = raw
      ? (original & ~(ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT))
        | ENABLE_WINDOW_INPUT | ENABLE_MOUSE_INPUT | ENABLE_VIRTUAL_TERMINAL_INPUT
      : original
    if (k32.symbols.SetConsoleMode(handle, next) === 0) {
      throw new Error("Could not set the console input mode.")
    }
  }
  stream.setRawMode = (flag: boolean) => {
    apply(flag)
    stream.isRaw = flag
    return stream
  }
  stream.once("close", () => {
    k32.symbols.SetConsoleMode(handle, original)
    k32.symbols.CloseHandle(handle)
  })
  return stream
}