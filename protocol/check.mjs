// Portable UPP exercises. No project modules or network needed.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const vector = (name) =>
  JSON.parse(readFileSync(new URL('./vectors/' + name + '.json', import.meta.url)))
export function exercises() {
  const { cases, title } = vector('unified')
  const host = vector('host')
  const ids = ['A', 'B', 'C', 'D'].map((c) => c.repeat(20))
  return {
    offers: cases.map((c) => c.offer),
    title,
    slots: ['vụ', '三語本', '📚ab'].map((gram) => [gram, host.summary.id]),
    holders: ids,
    reduced: [ids[2]],
    counters: [
      [0, 1],
      [18, 255],
      [1023, 4],
    ],
    frames: host.pieceFramesHex,
  }
}

function hash(s) {
  let h = 2166136261
  for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  return (h ^ (h >>> 13)) >>> 0
}

function reference(q) {
  const masks = q.holders.map(() => '')
  for (let n = 0; n < 64; n++) {
    const ranked = q.holders
      .map((id) => {
        const u = hash(id + ':' + n) / 4294967296
        return { id, weight: q.reduced.includes(id) ? u * u : u }
      })
      .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
    const chosen = ranked.slice(0, 2).map((c) => c.id)
    q.holders.forEach((id, i) => (masks[i] += Number(chosen.includes(id))))
  }
  const frames = q.frames.map((s) => Buffer.from(s, 'hex'))
  const data = Buffer.concat(
    frames.map((b, i) => {
      assert.equal(b.readUInt32BE(0), 5)
      assert.equal(b[4], Number(i === frames.length - 1))
      return b.subarray(5)
    }),
  )
  return {
    operations: q.offers.map((o) =>
      o.upp === 1 ? ['lookup', 'lookup'] : ['find', o.textSearch === 1 ? 'search2' : 'search'],
    ),
    folded: q.title.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd'),
    slots: q.slots.map(([gram, digest]) => (hash(gram) ^ hash(digest)) & 63),
    masks,
    packed: Buffer.from([1, ...q.counters.flatMap(([i, v]) => [i >>> 8, i & 255, v])]).toString(
      'hex',
    ),
    sha256: createHash('sha256').update(data).digest('hex'),
  }
}

export function check(report) {
  const expected = reference(exercises())
  const { cases, query } = vector('unified')
  assert.deepEqual(
    expected.operations,
    cases.map((c) => [c.room, c.native]),
  )
  assert.equal(expected.folded, query)
  assert.equal(expected.sha256, vector('host').summary.id)
  assert.deepEqual(report, expected)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const q = exercises()
  const mode = process.argv[2]
  if (mode === '--allocation') {
    const expected = vector('allocation').map((row) => row.pick)
    assert.deepEqual(JSON.parse(readFileSync(0, 'utf8')), expected)
    console.log('UPP allocation examples match')
  } else if (mode === '--input') console.log(JSON.stringify(q))
  else if (mode === '--example') console.log(JSON.stringify(reference(q)))
  else {
    check(mode ? JSON.parse(readFileSync(mode, 'utf8')) : reference(q))
    console.log(mode ? 'UPP fixture answers match' : 'UPP fixture self-check passed')
  }
}
