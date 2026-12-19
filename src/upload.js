import { CHUNK } from './swarm.js'

// Direct peers and ticket rooms use the same gate. Check the identity of the
// file again after pacing, before reading bytes into memory.
export function uploadReader(library, replicas, authorize) {
  return async ({ id, index } = {}, signal) => {
    const owner = library.seeds.has(id) ? library : replicas
    const current = () =>
      owner === library
        ? library.seeds.has(id) && library.books.get(id)
        : replicas.books().find((book) => book.id === id)
    const book = current()
    if (
      !book ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= book.parts.length ||
      signal?.aborted
    )
      throw Error('Piece unavailable')
    const size = Math.min(CHUNK, book.size - index * CHUNK)
    await authorize(size, signal)
    if (signal?.aborted || current() !== book) throw Error('Piece withdrawn')
    const data = await owner.readPiece({ id, index })
    if (signal?.aborted || current() !== book || data.length !== size)
      throw Error('Piece withdrawn')
    return data
  }
}
