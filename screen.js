import binary from './screen.generated.js'

export class BlockedFile extends Error {}
let compiled

// Self-contained so the standalone HTML can run the same check in a worker.
function inspect(module, name, bytes) {
  const { memory, reserve, check } = new WebAssembly.Instance(module).exports
  const label = new TextEncoder().encode(name)
  const length = label.length + bytes.length
  const start = reserve(length)
  if (!start) return false
  const input = new Uint8Array(memory.buffer, start, length)
  input.set(label)
  input.set(bytes, label.length)
  return !!check(label.length)
}

// Transfer ownership both ways. A structured clone of a 250 MiB buffer would
// double its footprint before the worker even starts checking the document.
async function inspectLarge(name, bytes) {
  const script =
    'onmessage=async({data:{binary,name,bytes}})=>{try{const module=await WebAssembly.compile(binary);if((' +
    inspect.toString() +
    ')(module,name,bytes)){postMessage(bytes,[bytes.buffer]);return}}catch{}postMessage(null)}'
  const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }))
  let worker
  try {
    worker = new Worker(url)
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data)
      worker.onerror = worker.onmessageerror = reject
      worker.postMessage({ binary: decode(), name, bytes }, [bytes.buffer])
    })
  } finally {
    worker?.terminate()
    URL.revokeObjectURL(url)
  }
}

const decode = () => Uint8Array.from(atob(binary), (c) => c.charCodeAt(0))

export async function screen(name, bytes) {
  try {
    if (bytes.length > 20 * 1024 * 1024 && typeof Worker === 'function') {
      const checked = await inspectLarge(name, bytes)
      if (checked) return checked
    } else {
      compiled ??= WebAssembly.compile(decode())
      if (inspect(await compiled, name, bytes)) return bytes
    }
  } catch {
    // Unsupported WebAssembly, corrupt module or a trap must never bypass screening.
  }
  throw new BlockedFile('File blocked by content checks')
}
