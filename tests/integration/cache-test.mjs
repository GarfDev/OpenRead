// From the repo root, run OPENREAD_HOST=/path/to/openread-host node tests/integration/cache-test.mjs.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

const binary = process.env.OPENREAD_HOST || './apps/host/target/debug/openread-host'
const sha = (data) => createHash('sha256').update(data).digest('hex')
const root = await mkdtemp(join(tmpdir(), 'openread-cache-'))
const source = join(root, 'source')
const share = join(root, 'share')
const cache = join(root, 'cache')
const args = (dir) => [
  '--no-discovery',
  '--share',
  dir,
  '--listen',
  '127.0.0.1:0',
  '--scan-seconds',
  '2',
]

async function fixture(dir, name, data) {
  await writeFile(join(dir, name), data)
  return { id: sha(data), name, size: data.length }
}

async function withHost(dir, flags, run) {
  const child = spawn(binary, [...args(dir), ...flags], { stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = new Promise((resolve) => child.once('close', resolve))
  let stderr = ''
  child.stderr.on('data', (data) => (stderr += data))
  try {
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Host startup timed out')), 15000)
      child.once('error', reject)
      closed.then(() => {
        clearTimeout(timer)
        reject(Error('Host failed to start: ' + stderr))
      })
      createInterface({ input: child.stdout }).on('line', (line) => {
        const match = /^Listening on (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line)
        if (match) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
    })
    await run(origin)
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    await closed
    clearTimeout(timer)
  }
}

function rejected(flags, diagnostic) {
  const result = spawnSync(binary, [...args(share), '--check', ...flags], {
    encoding: 'utf8',
    timeout: 10000,
  })
  if (result.error) throw result.error
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, diagnostic)
}

async function get(origin, path, expected = 200) {
  const response = await fetch(origin + '/openread/' + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { connection: 'close' },
  })
  assert.equal(response.status, expected, path)
  return response
}

async function check(origin, wanted, forbidden = [], wait = false) {
  const deadline = Date.now() + 15000
  const ids = wanted.map((b) => b.id).sort()
  for (;;) {
    const { books } = await (await get(origin, 'v2/catalog')).json()
    const actual = books.map((b) => b.id).sort()
    if (
      wait &&
      actual.length < ids.length &&
      actual.every((id) => ids.includes(id)) &&
      Date.now() < deadline
    ) {
      await sleep(150)
      continue
    }
    assert.deepEqual(actual, ids, 'Only approved copies and personal files may be listed')
    break
  }
  for (const { id } of forbidden) {
    await get(origin, 'v2/manifest/' + id, 404)
    await get(origin, 'v1/pieces/' + id + '/0', 404)
  }
  for (const book of wanted) {
    const { id, name, size, parts } = await (await get(origin, 'v2/manifest/' + book.id)).json()
    assert.deepEqual({ id, name, size }, book)
    const data = []
    for (const [i, hash] of parts.entries()) {
      const piece = Buffer.from(
        await (await get(origin, 'v1/pieces/' + id + '/' + i)).arrayBuffer(),
      )
      assert.equal(sha(piece), hash)
      data.push(piece)
    }
    const file = Buffer.concat(data)
    assert.equal(file.length, size)
    assert.equal(sha(file), book.id)
  }
}

try {
  for (const dir of [source, share, cache]) await mkdir(dir, { mode: 0o700 })
  const a = await fixture(source, 'Synthetic A.txt', Buffer.alloc(2 * 256 * 1024 + 13, 65))
  const b = await fixture(source, 'Synthetic B.md', Buffer.from('Second approved copy'))
  const unapproved = await fixture(source, 'Not approved.txt', Buffer.from('Do not replicate'))
  const mine = await fixture(share, 'Personal.txt', Buffer.from('Original personal file'))
  const stamp = async (path) => {
    const { ino, ctimeNs, mtimeNs } = await lstat(path, { bigint: true })
    return { ino, ctimeNs, mtimeNs }
  }
  const snapshot = async () => [
    await readdir(share),
    await stamp(share),
    await stamp(join(share, mine.name)),
    sha(await readFile(join(share, mine.name))),
  ]
  const before = await snapshot()
  const quota = a.size + b.size
  let offline
  const grants = (pins, bytes = quota, dir = cache) => [
    '--replica-dir',
    dir,
    '--replica-bytes',
    String(bytes),
    ...pins.flatMap(({ id, size, name }) => ['--replicate', offline, id, String(size), name]),
  ]
  await withHost(source, [], async (origin) => {
    offline = origin
    await check(origin, [a, b, unapproved])
    rejected(grants([a, b], quota - 1), /exceed.*replica-bytes|quota/i)
    rejected(grants([a], quota, share), /separate|overlap/i)
    assert.deepEqual(await readdir(cache), [])
    await withHost(share, grants([a, b]), (url) => check(url, [mine, a, b], [unapproved], true))
  })
  assert.deepEqual((await readdir(cache)).sort(), [a.id, b.id].sort())
  console.log(
    'PASS only pinned copies on disk at exact quota, over-quota and overlapping paths refused',
  )

  // Both processes have exited. The only remaining source of the bytes is the cache.
  await withHost(share, grants([a, b]), async (url) => {
    assert.notEqual(url, offline)
    await check(url, [mine, a, b], [unapproved])
    await sleep(2300)
    await check(url, [mine, a, b], [unapproved])
  })
  await withHost(share, grants([a]), (url) => check(url, [mine, a], [b, unapproved]))
  await withHost(share, [], (url) => check(url, [mine], [a, b, unapproved]))
  console.log(
    'PASS cold restart and rescan without source, piece and full SHA-256, partial and full withdrawal',
  )

  if (process.argv.includes('--repair')) {
    // The original has stopped. Only the first host's durable cache can supply A.
    const restored = join(root, 'restored')
    const attempts = []
    const gone = createServer((req, res) => {
      attempts.push(req.url)
      res.writeHead(404, { Connection: 'close' }).end()
    })
    await new Promise((resolve, reject) =>
      gone.once('error', reject).listen(0, '127.0.0.1', resolve),
    )
    const first = 'http://127.0.0.1:' + gone.address().port
    const approval = (origin, file = a) => [
      '--replicate',
      origin,
      file.id,
      String(file.size),
      file.name,
    ]
    const args = [...grants([], a.size, restored), ...approval(first)]
    try {
      await withHost(share, grants([a, b]), async (live) => {
        rejected([...args, ...approval(live, { ...a, name: b.name })], /conflicting/i)
        rejected([...args, ...approval(live, { ...a, size: a.size - 1 })], /conflicting/i)
        rejected([...args, ...approval(first)], /duplicate/i)
        await withHost(share, [...args, ...approval(live)], async (url) => {
          await check(url, [mine, a], [b, unapproved], true)
          assert.deepEqual(attempts, ['/openread/v2/manifest/' + a.id])
        })
      })
      assert.deepEqual(await readdir(restored), [a.id])
      await withHost(share, args, (url) => check(url, [mine, a], [b, unapproved]))
      assert.equal(attempts.length, 1)
      await withHost(share, [], (url) => check(url, [mine], [a, b, unapproved]))
      assert.deepEqual(await snapshot(), before)
      console.log(
        'PASS one pin at exact quota, approved fallback after 404, independent restart and withdrawal',
      )
    } finally {
      await new Promise((resolve) => gone.close(resolve))
    }
  }

  const file = join(cache, a.id)
  const stat = await lstat(file)
  assert.ok(stat.isFile() && stat.nlink === 1)
  const data = await readFile(file)
  assert.equal(sha(data), a.id)
  data[data.length - 1] ^= 1
  await writeFile(file, data)
  await withHost(share, grants([a, b]), (url) =>
    check(url, [mine, b], [a, { id: sha(data) }, unapproved]),
  )
  assert.deepEqual(await snapshot(), before)
  console.log(
    'PASS same-size corruption excluded, healthy replica still readable and personal share unchanged',
  )
} finally {
  await rm(root, { recursive: true, force: true })
}
