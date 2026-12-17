import binary from './screen.generated.js'

export class BlockedFile extends Error {}
let compiled
export async function screen(name, bytes) {
  try {
    compiled ??= WebAssembly.compile(Uint8Array.from(atob(binary), (c) => c.charCodeAt(0)))
    // One short-lived instance per file keeps rejected bytes out of the next scan.
    const { memory, reserve, check } = new WebAssembly.Instance(await compiled).exports
    const label = new TextEncoder().encode(name)
    const length = label.length + bytes.length
    const start = reserve(length)
    if (start) {
      const input = new Uint8Array(memory.buffer, start, length)
      input.set(label)
      input.set(bytes, label.length)
      if (check(label.length)) return
    }
  } catch {
    // Unsupported WebAssembly, corrupt module or a trap must never bypass screening.
  }
  throw new BlockedFile('File blocked by content checks')
}
