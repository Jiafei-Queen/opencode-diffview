export type Keymap = "opencode" | "vim"

export function isKeymap(value: unknown): value is Keymap {
  return value === "opencode" || value === "vim"
}
