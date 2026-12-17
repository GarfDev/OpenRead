import { BlockedFile } from './screen.js'
import { hostOrigin, parseHosts, observeHost } from './webseeds.js'
import {
  storage,
  beginCheckpoint,
  restoreCheckpoint,
  forgetCheckpoint,
  checkpointPiece,
} from './storage.js'
import { t, preferences } from './preferences.js'
import { formats, type, snapshot } from './swarm.js'
import { genreNames, genres, classification, displayDate, inCategory, byDate } from './library.js'
import {
  sameContent,
  CHUNK,
  MAX_BOOKS,
  goodFile,
  goodHash,
  valid,
  bookMeta,
  availability,
  readCatalog,
  providers,
  makeTransfer,
  receive,
} from './swarm.js'
import { joinRoom, getRelaySockets } from 'trystero'

const $ = (id) => document.getElementById(id)
const text = (id, value) => ($(id).textContent = value)
const show = (id, on) => ($(id).hidden = !on)
const fmt = (n) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KiB'
      : (n / 1048576).toFixed(2) + ' MiB'
const genreLabel = (genre) =>
  genre ? t(genreNames[genre], genre) : t('Uncategorized', 'Chưa phân loại')
const pubDate = (date) => displayDate(date, document.documentElement.lang)
const amount = (n, en, vi) => n + ' ' + t(en + (n === 1 ? '' : 's'), vi)
const catalog = new Map(),
  local = new Map(),
  seeds = new Set(),
  peers = new Map(),
  samples = new Set()
let room,
  list,
  piece,
  have,
  job,
  sort = 'published',
  direction = -1
const sources = (id) =>
  Array.from(peers)
    .filter(([, p]) => p.books.has(id) && sameContent(catalog.get(id), p.books.get(id)))
    .map(([pid]) => pid)
const seedCount = (id) => sources(id).length + Number(!!room && seeds.has(id))
const sharingParts = (id) =>
  [...peers.values()].filter((p) => p.partial?.book.id === id && p.partial.have.includes('1'))
    .length
const leeches = (id) =>
  [...peers.values()].filter((p) => p.wanted === id).length + Number(job?.id === id)
$('showDisclaimer').onclick = () => {
  const dialog = $('disclaimer')
  dialog.showModal()
  dialog.scrollTop = 0
}
$('guide').onclick = $('helpApp').onclick = () => $('gettingStarted').showModal()
$('invite').onclick = $('shareApp').onclick = () => {
  const hosted = location.protocol === 'https:'
  show('webInvite', hosted)
  show('fileInvite', !hosted)
  if (hosted) {
    $('address').value = location.origin + location.pathname
    text('copyLink', t('Copy link', 'Sao chép link'))
  }
  $('invitation').showModal()
}
$('copyLink').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('address').value)
    text('copyLink', t('Copied', 'Đã sao chép'))
  } catch {
    $('address').select()
    text('copyLink', t('Copy manually', 'Chép thủ công'))
  }
}
const warn = (s) => text('notice', s)
async function forgetSharing(id) {
  try {
    await storage((store) => {
      const request = store.get(id)
      request.onsuccess = () => {
        if (request.result?.sharing) store.put({ ...request.result, sharing: false })
      }
      return request
    })
  } catch {
    warn(
      t(
        'Seeding stopped here. The saved preference could not be updated.',
        'Đã dừng seed trong tab này. Không cập nhật được lựa chọn đã lưu.',
      ),
    )
  }
}
async function persist(id) {
  const b = catalog.get(id)
  try {
    const file = local.get(id)
    const put = (data) =>
      storage((store) => store.put({ ...b, file: data, sharing: seeds.has(id) }))
    try {
      await put(file)
    } catch (err) {
      // WebKit can reject Blob storage on file URLs but accept binary buffers.
      if (err.name !== 'UnknownError' && err.name !== 'DataCloneError') throw err
      const bytes = await file.arrayBuffer()
      if (local.get(id) === file) await put(bytes)
    }
  } catch {
    warn(
      t(
        'Could not save changes. Check browser storage before reopening OpenRead.',
        'Không lưu được thay đổi trong trình duyệt. Kiểm tra dung lượng trước khi mở lại OpenRead.',
      ),
    )
  }
}
async function addLocal(file, sample = false) {
  const meta = sample
    ? { genre: 'Truyện ngắn', published: '2026-12-18' }
    : classification({ genre: $('bookGenre').value, published: $('published').value })
  file = new File([await file.arrayBuffer()], file.name)
  const b = { ...(await bookMeta(file)), ...meta }
  catalog.set(b.id, b)
  local.set(b.id, file)
  if (sample) samples.add(b.id)
  else seeds.add(b.id)
  return b
}
function completeOrCovered(book) {
  if (seedCount(book.id)) return true
  const masks = [...providers(peers, book).values()]
  return book.parts.every((_, i) => masks.some((mask) => mask[i] === '1'))
}
const webSeeds = new Map()
const directCount = () => peers.size - [...peers.values()].filter((p) => p.origin).length
let hostList = []
let site
try {
  if (location.protocol === 'https:' || location.protocol === 'http:')
    site = hostOrigin(location.origin)
} catch {
  /* Remote hosts must use HTTPS. */
}

function showHosts() {
  const rows = []
  for (const origin of webSeeds.keys()) {
    const source = peers.get('host:' + origin)
    if (origin === site && !source && !hostList.includes(origin)) continue
    const item = document.createElement('li')
    item.textContent =
      origin +
      ' · ' +
      (source ? amount(source.books.size, 'book', 'tựa sách') : t('Unavailable', 'Chưa kết nối'))
    rows.push(item)
  }
  $('hostList').replaceChildren(...rows)
}

function syncHosts() {
  const desired = new Set(hostList)
  if (site) desired.add(site)
  for (const [origin, stop] of webSeeds)
    if (!desired.has(origin)) {
      webSeeds.delete(origin)
      stop()
    }
  for (const origin of desired) {
    if (webSeeds.has(origin)) continue
    const key = 'host:' + origin
    webSeeds.set(
      origin,
      observeHost(origin, (source) => {
        if (source) {
          peers.set(key, source)
          for (const book of source.books.values()) remember(book)
        } else peers.delete(key)
        job?.wake?.()
        network()
        render()
        showHosts()
      }),
    )
  }
  showHosts()
}

$('manageHosts').onclick = () => {
  $('hostAddresses').value = hostList.join('\n')
  text('hostError', '')
  showHosts()
  $('hosts').showModal()
}
$('saveHosts').onclick = () => {
  try {
    hostList = parseHosts($('hostAddresses').value)
  } catch {
    text(
      'hostError',
      t(
        'Enter up to five HTTPS origins, one per line. HTTP is allowed on localhost.',
        'Nhập tối đa 5 địa chỉ HTTPS, mỗi dòng một địa chỉ. Có thể dùng HTTP trên localhost.',
      ),
    )
    return
  }
  try {
    localStorage.setItem('openread.hosts', hostList.join('\n'))
  } catch {
    warn(t('Host settings apply to this tab only.', 'Danh sách host chỉ áp dụng cho tab này.'))
  }
  syncHosts()
  $('hosts').close()
}

function announce(target) {
  if (!list || !directCount()) return
  list
    .send(
      snapshot(
        [...seeds].map((id) => catalog.get(id)),
        job?.id || '',
      ),
      { target },
    )
    .catch(() =>
      warn(t('Could not send the catalog to a peer.', 'Chưa gửi được danh mục cho một peer.')),
    )
}
function remember(b) {
  if (local.has(b.id) || job?.id === b.id) return
  const known = catalog.get(b.id)
  if (sameContent(known, b)) {
    known.genre ||= b.genre
    known.published ||= b.published
    return
  }
  if (known && seedCount(b.id) > 0) return
  if (catalog.size >= 500) {
    const old = [...catalog.keys()].find((id) => !local.has(id) && !seedCount(id) && job?.id !== id)
    if (!old) return
    catalog.delete(old)
  }
  catalog.set(b.id, b)
}
let retryTimer,
  leaving,
  recoveryTimer,
  retryDelay = 1000,
  reconnecting = false

function network() {
  const relays = room
    ? Object.values(getRelaySockets()).filter((s) => s.readyState === 1).length
    : 0
  const status = $('network')
  const online = navigator.onLine
  const direct = directCount()
  const hosts = peers.size - direct
  const state = !online ? 'offline' : peers.size ? 'connected' : relays ? 'searching' : 'connecting'
  if (relays || direct) {
    reconnecting = true
    retryDelay = 1000
  }
  const label = !online
    ? t('Offline', 'Ngoại tuyến')
    : peers.size
      ? [
          direct ? amount(direct, 'peer', 'peer') : '',
          hosts ? amount(hosts, 'host', 'host') : '',
          amount(relays, 'relay', 'relay'),
        ]
          .filter(Boolean)
          .join(' · ')
      : relays
        ? t('Finding peers', 'Đang tìm peer') + ' · ' + amount(relays, 'relay', 'relay')
        : reconnecting
          ? t('Reconnecting…', 'Đang kết nối lại…')
          : t('Connecting…', 'Đang kết nối…')
  if (status.dataset.state !== state) status.dataset.state = state
  if (status.textContent !== label) status.textContent = label
}

// Trystero retries individual relay sockets. Only replace a room on loss of
// network or failed setup, so a flaky relay never interrupts direct transfers.
function disconnect() {
  clearTimeout(retryTimer)
  clearTimeout(recoveryTimer)
  const previous = room
  room = list = piece = have = null
  for (const [id, source] of peers) if (!source.origin) peers.delete(id)
  if (previous) leaving = previous.leave().catch(() => {})
  reconnecting = true
  network()
  render()
}

function retry() {
  disconnect()
  if (!navigator.onLine) return
  retryTimer = setTimeout(connect, retryDelay)
  retryDelay = Math.min(30000, retryDelay * 2)
}

async function connect() {
  // Rapid offline/online changes can overlap Trystero's asynchronous leave.
  if (leaving) await leaving
  if (room || !navigator.onLine) return
  clearTimeout(retryTimer)
  try {
    room = joinRoom(
      {
        appId: 'openread-p2p-v3',
        identity: 'none',
        maxUsers: 10,
        maxReceiveBytes: 2 * 1024 * 1024,
      },
      'community',
    )
    listen(room)
  } catch {
    retry()
    return
  }
  network()
  render()
}

function listen(session) {
  session.ready.catch(() => {
    if (room === session) retry()
  })
  session.onError(({ code }) => {
    if (room === session && code === 'relay-failed' && !directCount()) retry()
  })
  list = session.makeAction('catalog')
  piece = session.makeAction('piece', { kind: 'request' })
  list.onReceive(({ byteLength }) => byteLength <= 350000)
  list.onMessage((state, { peerId }) => {
    if (session !== room || !peers.has(peerId)) return
    const p = readCatalog(state)
    if (!p) return
    peers.set(peerId, p)
    job?.wake?.()
    for (const b of p.books.values()) remember(b)
    if (p.partial && !catalog.has(p.wanted)) remember(p.partial.book)
    render()
  })
  have = session.makeAction('have')
  have.onReceive(({ byteLength }) => byteLength <= 256)
  have.onMessage((update, { peerId }) => {
    if (session !== room) return
    const current = peers.get(peerId)?.partial
    if (
      !current ||
      update?.id !== current.book.id ||
      !availability(update.mask, current.book.parts.length)
    )
      return
    current.have = update.mask
    job?.wake?.()
    render()
  })
  piece.onReceive(({ kind, byteLength }) => byteLength <= (kind === 'request' ? 256 : CHUNK))
  piece.onRequest(async (request) => {
    const { id, index } = request ?? {}
    if (!goodHash(id) || !Number.isInteger(index) || index < 0)
      throw Error(t('Invalid request', 'Yêu cầu không hợp lệ'))
    const b = catalog.get(id)
    if (!seeds.has(id) || !b || index >= b.parts.length)
      throw Error(t('Piece unavailable', 'Không có phần này'))
    return new Uint8Array(
      await local
        .get(id)
        .slice(index * CHUNK, (index + 1) * CHUNK)
        .arrayBuffer(),
    )
  })
  session.onPeerJoin(({ peerId }) => {
    if (session !== room) return
    clearTimeout(recoveryTimer)
    peers.set(peerId, { books: new Map() })
    announce(peerId)
    network()
    render()
  })
  session.onPeerLeave(({ peerId }) => {
    if (session !== room) return
    peers.delete(peerId)
    network()
    render()
  })
}

function button(label, action, style = '') {
  const el = document.createElement('button')
  el.textContent = label
  el.onclick = action
  el.className = style
  return el
}
for (const ext of formats) $('type').add(new Option(ext, ext))
$('file').accept = formats.map((ext) => '.' + ext.toLowerCase()).join(',')
text('formats', formats.join(' · '))
function refreshLanguage() {
  for (const id of ['genre', 'bookGenre']) {
    for (const option of $(id).options)
      if (genreNames[option.value]) option.textContent = genreLabel(option.value)
  }
  network()
  render()
}
preferences(refreshLanguage)
for (const label of genres) {
  for (const id of ['genre', 'bookGenre']) $(id).add(new Option(genreLabel(label), label))
}
function render() {
  const view = $('status').value
  const filters = {
    genre: $('genre').value,
    release: $('release').value,
    from: $('from').value,
    until: $('until').value,
  }
  const range = filters.release === 'range'
  show('range', range)
  const query = $('query').value.trim().toLowerCase()
  show(
    'reset',
    !!(
      query ||
      filters.genre ||
      filters.release !== 'new' ||
      $('type').value ||
      view !== 'all' ||
      sort !== 'published' ||
      direction !== -1
    ),
  )
  const rows = [...catalog.values()]
    .map((b) => ({ ...b, seed: seedCount(b.id), leech: leeches(b.id) }))
    .filter(
      (b) =>
        inCategory(b, filters) &&
        (!query || (b.name + ' ' + b.id).toLowerCase().includes(query)) &&
        (!$('type').value || type(b.name) === $('type').value) &&
        (view === 'all' ||
          (view === 'mine' && seeds.has(b.id)) ||
          (view === 'rare' && b.seed === 1) ||
          (view === 'hot' && b.seed > 1) ||
          (view === 'local' && local.has(b.id)) ||
          (view === 'offline' && !local.has(b.id) && !completeOrCovered(b))),
    )
  rows.sort((a, b) => {
    const result =
      sort === 'published'
        ? byDate(a, b, direction)
        : direction *
          (sort === 'name'
            ? a.name.localeCompare(b.name, document.documentElement.lang)
            : a[sort] - b[sort])
    return result || a.name.localeCompare(b.name, document.documentElement.lang)
  })
  for (const btn of document.querySelectorAll('[data-sort]')) {
    const active = btn.dataset.sort === sort
    btn.parentElement.setAttribute(
      'aria-sort',
      active ? (direction === 1 ? 'ascending' : 'descending') : 'none',
    )
    btn.textContent =
      btn.textContent.trim().replace(/ [↑↓↕]$/, '') +
      ' ' +
      (active ? (direction === 1 ? '↑' : '↓') : '↕')
  }
  text(
    'empty',
    range && filters.from && filters.until && filters.from > filters.until
      ? t(
          'Start date must be on or before the end date.',
          'Ngày bắt đầu phải trước hoặc trùng ngày kết thúc.',
        )
      : t('No matching books.', 'Không có sách phù hợp.'),
  )
  text('total', amount(rows.length, 'book', 'tựa sách'))
  text(
    'stats',
    seeds.size +
      (room ? t(' seeding · ', ' đang seed · ') : t(' ready to seed · ', ' chờ seed · ')) +
      local.size +
      t(' local · ', ' trên máy · ') +
      (job ? 1 : 0) +
      t(' downloading', ' đang tải'),
  )
  $('rows').replaceChildren()
  show('empty', !rows.length)
  for (const b of rows) {
    const tr = $('rows').insertRow(),
      title = tr.insertCell(),
      ext = type(b.name)
    tr.dataset.id = b.id
    title.append(button(b.name, () => details(b.id), 'title'))
    const note = document.createElement('small')
    note.textContent = seeds.has(b.id)
      ? room
        ? t('Seeding', 'Bạn đang seed')
        : t('Ready to seed', 'Sẵn sàng seed')
      : samples.has(b.id)
        ? t('Sample story', 'Truyện mẫu có sẵn')
        : local.has(b.id)
          ? t('Downloaded', 'Đã tải về')
          : job?.id === b.id
            ? t('Downloading', 'Đang tải')
            : b.seed === 1
              ? t('Only one seed', 'Nguồn duy nhất')
              : b.seed
                ? t('Available', 'Có nguồn')
                : completeOrCovered(b)
                  ? t('All pieces available', 'Đủ phần từ nhiều peer')
                  : t('Waiting for sources', 'Chờ nguồn')
    const partialCount = sharingParts(b.id)
    if (partialCount)
      note.textContent += ' · ' + partialCount + t(' partial sources', ' peer góp phần')
    const compact = document.createElement('small')
    compact.className = 'compact'
    compact.textContent = ext + ' · ' + fmt(b.size)
    const description = document.createElement('small')
    description.className = 'bookmeta'
    description.textContent = genreLabel(b.genre) + ' · ' + pubDate(b.published)
    title.append(note, compact, description)
    tr.insertCell().textContent = genreLabel(b.genre)
    tr.insertCell().textContent = pubDate(b.published)
    const badge = document.createElement('span')
    badge.className = 'format ' + ext.toLowerCase()
    badge.textContent = ext
    tr.insertCell().append(badge)
    tr.insertCell().textContent = fmt(b.size)
    for (const field of ['seed', 'leech']) {
      const cell = tr.insertCell()
      cell.className = field
      cell.textContent = b[field]
    }
    const action = tr.insertCell()
    if (local.has(b.id))
      action.append(button(t('↓ Download', '↓ Tải'), () => saveFile(b.id), 'primary'))
    else if (!completeOrCovered(b)) action.textContent = '—'
    else {
      const dl = button(t('↓ Download', '↓ Tải'), () => ask(b.id), 'primary')
      dl.disabled = !!job
      action.append(dl)
    }
  }
}
$('search').onsubmit = (e) => {
  e.preventDefault()
  render()
}
$('query').oninput = $('type').onchange = render
$('genre').onchange = $('status').onchange = $('from').onchange = $('until').onchange = render
$('release').onchange = () => {
  sort = 'published'
  direction = $('release').value === 'old' ? 1 : -1
  render()
}
$('reset').onclick = () => {
  for (const id of ['genre', 'type', 'query', 'from', 'until']) $(id).value = ''
  $('release').value = 'new'
  $('status').value = 'all'
  sort = 'published'
  direction = -1
  render()
}
for (const btn of document.querySelectorAll('[data-sort]'))
  btn.onclick = () => {
    direction = sort === btn.dataset.sort ? -direction : btn.dataset.sort === 'name' ? 1 : -1
    sort = btn.dataset.sort
    if (['new', 'old', 'any'].includes($('release').value))
      $('release').value = sort !== 'published' ? 'any' : direction === 1 ? 'old' : 'new'
    render()
  }
for (const btn of document.querySelectorAll('[data-close]'))
  btn.onclick = () => btn.closest('dialog').close()
let example
$('example').onclick = async () => {
  const texts = await Promise.all(
    [...samples].map(
      async (id) => catalog.get(id).name.slice(0, -4) + '\n\n' + (await local.get(id).text()),
    ),
  )
  example = new File(
    [texts.join('\n\n———\n\n')],
    t('OpenRead – Three Short Stories.txt', 'OpenRead – Ba truyện ngắn.txt'),
    {
      type: 'text/plain',
    },
  )
  $('file').value = ''
  $('bookGenre').value = 'Truyện ngắn'
  $('published').value = '2026-12-18'
  text('picked', t('Selected ', 'Đã chọn ') + example.name)
}
$('file').onchange = () => {
  if (example) {
    $('bookGenre').value = ''
    $('published').value = ''
  }
  example = null
  text('picked', t('Local file', 'Tệp trên máy'))
}
$('add').onclick = () => {
  $('bookGenre').value = ''
  $('published').value = ''
  example = null
  text('picked', t('Or choose a local file', 'Hoặc chọn tệp trên máy'))
  $('remember').checked = false
  $('rights').checked = false
  $('file').value = ''
  text('problem', '')
  $('upload').showModal()
}
const blockedMessage = () =>
  t(
    'File blocked. Its content is suspicious, unsupported or could not be checked.',
    'Đã chặn tệp. Nội dung đáng ngờ, không được hỗ trợ hoặc không thể kiểm tra.',
  )
$('publish').onclick = async () => {
  const file = example || $('file').files[0]
  if (!goodFile(file))
    return text(
      'problem',
      t(
        'Choose a supported, nonempty file up to 20 MiB.',
        'Chọn tệp có dữ liệu thuộc định dạng hỗ trợ, tối đa 20 MiB.',
      ),
    )
  if (!$('published').checkValidity())
    return text('problem', t('Invalid publication date.', 'Ngày phát hành không hợp lệ.'))
  if (!$('rights').checked)
    return text(
      'problem',
      t(
        'Confirm your permission to share this book before seeding.',
        'Cần xác nhận quyền chia sẻ trước khi seed.',
      ),
    )
  if (seeds.size >= MAX_BOOKS)
    return text('problem', t('The limit is 50 seeded books.', 'Đã đủ 50 tệp đang seed.'))
  $('publish').disabled = true
  try {
    const b = await addLocal(file)
    if ($('remember').checked) await persist(b.id)
    $('upload').close()
    announce()
    render()
  } catch (err) {
    if (err instanceof BlockedFile) return text('problem', blockedMessage())
    text(
      'problem',
      t('Could not read this file. Choose another file.', 'Không đọc được tệp. Chọn lại tệp.'),
    )
  } finally {
    $('publish').disabled = false
  }
}
async function toggleSeed(id) {
  if (seeds.has(id)) seeds.delete(id)
  else if (seeds.size >= MAX_BOOKS)
    return warn(t('The limit is 50 seeded books.', 'Đã đủ 50 tệp đang seed.'))
  else seeds.add(id)
  announce()
  render()
  if (!samples.has(id)) {
    if (seeds.has(id)) await persist(id)
    else await forgetSharing(id)
  }
}
function saveFile(id) {
  const link = document.createElement('a')
  const file = local.get(id)
  const url = URL.createObjectURL(file.slice(0, file.size, 'application/octet-stream'))
  link.href = url
  link.download = catalog.get(id).name
  link.click()
  // Let the browser start the download before releasing the object URL.
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function details(id) {
  const b = catalog.get(id),
    file = local.get(id)
  text('bookName', b.name)
  text(
    'info',
    genreLabel(b.genre) +
      t(' · Published ', ' · Phát hành ') +
      pubDate(b.published) +
      ' · ' +
      fmt(b.size) +
      ' · ' +
      b.parts.length +
      t(' pieces · ', ' phần · ') +
      seedCount(id) +
      t(' seeds · ', ' seed · ') +
      leeches(id) +
      t(' downloading', ' đang tải'),
  )
  text('hash', 'SHA-256 · ' + b.id)
  show('copyNotice', !!file)
  show('save', !!file)
  show('toggle', !!file)
  show('remove', !!file && !samples.has(id))
  if (file) {
    $('save').onclick = () => saveFile(id)
    text(
      'toggle',
      seeds.has(id)
        ? t('Stop seeding', 'Dừng seed')
        : samples.has(id)
          ? t('Seed sample', 'Seed truyện mẫu')
          : t('I have permission · Seed and remember', 'Tôi có quyền chia sẻ · Seed và ghi nhớ'),
    )
    $('toggle').onclick = async () => {
      await toggleSeed(id)
      $('details').close()
    }
    $('remove').onclick = async () => {
      try {
        await storage((store) => store.delete(id))
      } catch {
        warn(t('Could not remove the local copy.', 'Không xóa được bản lưu trên trình duyệt.'))
        return
      }
      seeds.delete(id)
      local.delete(id)
      $('details').close()
      announce()
      render()
    }
  }
  $('details').showModal()
}
function ask(id) {
  const selected = catalog.get(id)
  text('ask', t('Download ', 'Tải ') + selected.name + '?')
  $('reseed').checked = false
  $('download').onclick = () => {
    if ($('reseed').checked && seeds.size >= MAX_BOOKS) {
      $('confirm').close()
      warn(t('The limit is 50 seeded books.', 'Đã đủ 50 tệp đang seed.'))
      return
    }
    $('confirm').close()
    if (catalog.get(id) !== selected)
      return warn(t('Source changed. Select the book again.', 'Nguồn đã đổi. Hãy chọn lại sách.'))
    download(id, $('reseed').checked)
  }
  $('confirm').showModal()
}
$('cancel').onclick = () => job?.controller.abort()
async function download(id, reseed, restored) {
  if (job || local.has(id)) return
  const b = catalog.get(id)
  const transfer = restored ?? makeTransfer(b, reseed)
  job = transfer
  text('jobName', b.name)
  text('jobStatus', t('Connecting to sources…', 'Đang kết nối nguồn…'))
  warn('')
  beginCheckpoint(transfer, () =>
    warn(
      t(
        'Temporary storage unavailable. Keep this tab open to finish.',
        'Không lưu được tiến độ. Hãy giữ tab mở cho đến khi tải xong.',
      ),
    ),
  )
  $('progress').value = transfer.done.reduce((total, n) => total + n, 0) / b.parts.length
  show('job', true)
  show('cancel', true)
  announce()
  render()
  try {
    const result = await receive(transfer, {
      peers,
      request: (pid, index, signal) => {
        const source = peers.get(pid)
        if (source?.request) return source.request(id, index, signal)
        return piece.request({ id, index }, { target: pid, timeoutMs: 12000, signal })
      },
      waiting: (count) =>
        text(
          'jobStatus',
          count +
            '/' +
            b.parts.length +
            t(' pieces · Waiting for sources…', ' phần · Đang chờ nguồn…'),
        ),
      progress: (count, numSources, index) => {
        checkpointPiece(transfer, index)
        $('progress').value = count / b.parts.length
        text(
          'jobStatus',
          count +
            '/' +
            b.parts.length +
            t(' pieces · ', ' phần · ') +
            numSources +
            t(' sources', ' nguồn đã gửi'),
        )
      },
    })
    show('cancel', false)
    local.set(id, new Blob([transfer.bytes]))
    saveFile(id)
    if (reseed && seeds.size < MAX_BOOKS) seeds.add(id)
    await persist(id)
    text(
      'jobStatus',
      t('SHA-256 verified · ', 'SHA-256 khớp · ') +
        result.count +
        t(' pieces from ', ' phần từ ') +
        result.sources +
        t(result.sources === 1 ? ' source · ' : ' sources · ', ' nguồn · ') +
        (seeds.has(id) ? t('Seeding', 'Đang seed') : t('Downloaded', 'Đã tải về')),
    )
  } catch (err) {
    text(
      'jobStatus',
      err instanceof BlockedFile
        ? blockedMessage()
        : err.name === 'AbortError'
          ? t('Download cancelled.', 'Đã hủy tải.')
          : t(
              err.message.includes('SHA-256')
                ? 'SHA-256 mismatch. Download discarded.'
                : 'Missing valid pieces. Try again when more sources connect.',
              err.message,
            ),
    )
    show('cancel', false)
  } finally {
    forgetCheckpoint(transfer)
    job = null
    announce()
    render()
  }
}
async function start() {
  const stories = t(
    [
      [
        'The Leaf Between Pages',
        'An left a maple leaf between two pages when she returned the book.\n\nThe next season it came back with a red blossom and a note.\n\n“Thank you for the autumn. Here is my summer.”',
      ],
      [
        'The Last Station',
        'The tea seller was folding the last chair on the empty platform when a train whistled.\n\nA passenger stepped off, holding the blue umbrella she had lent him ten years ago.\n\n“I’m home, Mum.”',
      ],
      [
        'On the Other Side',
        'Every evening he wrote a question in a notebook and left it by the window. Every morning he found a pencilled answer.\n\nWhen I turned six I was finally tall enough to see him over the fence.',
      ],
    ],
    [
      [
        'Chiếc lá đánh dấu',
        'Trước khi trả sách, An để quên một chiếc lá phong giữa hai trang.\n\nMùa sau, cuốn sách trở về. Bên cạnh chiếc lá là một cánh phượng và một dòng chữ nhỏ.\n\n“Cảm ơn bạn đã gửi mùa thu. Mình gửi lại mùa hè.”',
      ],
      [
        'Ga cuối mùa mưa',
        'Sân ga vắng. Cô bán trà dọn nốt chiếc ghế thì nghe tiếng còi tàu.\n\nMột người khách bước xuống, tay cầm chiếc ô xanh cô cho mượn mười năm trước.\n\n“Con về rồi, mẹ.”',
      ],
      [
        'Bên kia trang giấy',
        'Mỗi tối ông viết một câu hỏi vào sổ rồi đặt bên cửa sổ. Sáng ra, ông luôn nhận được một câu trả lời bằng nét bút chì.\n\nNăm lên sáu, tôi mới đủ cao để nhìn thấy ông ở bên kia hàng rào.',
      ],
    ],
  )
  for (const [title, content] of stories) await addLocal(new File([content], title + '.txt'), true)
  render()
  try {
    const saved = await storage((store) => store.getAll())
    for (const { file: data, sharing, ...b } of saved) {
      const file = data instanceof ArrayBuffer ? new Blob([data]) : data
      // Recheck old installations and stored bytes before restoring any seed.
      try {
        if (
          !valid(b) ||
          !(file instanceof Blob) ||
          file.size !== b.size ||
          !sameContent(b, await bookMeta(new File([file], b.name)))
        )
          throw new BlockedFile()
      } catch {
        warn(
          t(
            'Skipped a saved file that failed verification.',
            'Đã bỏ qua một tệp đã lưu không đạt kiểm tra.',
          ),
        )
        continue
      }
      local.set(b.id, file)
      catalog.set(b.id, { ...b, ...classification(b) })
      if (sharing === true && seeds.size < MAX_BOOKS) seeds.add(b.id)
    }
  } catch {
    warn(
      t(
        'Local storage unavailable. You can still download and save files manually.',
        'Không mở được kho lưu cục bộ. Bạn vẫn có thể tải và lưu tệp thủ công.',
      ),
    )
  }
  const pending = await restoreCheckpoint()
  if (pending) {
    if (local.has(pending.id)) forgetCheckpoint(pending)
    else {
      if (seeds.size >= MAX_BOOKS) pending.share = false
      catalog.set(pending.id, pending.book)
      download(pending.id, pending.share, pending)
    }
  }
  render()
  try {
    hostList = parseHosts(localStorage.getItem('openread.hosts') || '')
  } catch {
    /* Browser storage is optional. */
  }
  syncHosts()
  window.addEventListener('offline', disconnect)
  window.addEventListener('online', () => {
    connect()
    // A network switch can leave signaling connected but discovery stalled.
    // Give it one fresh attempt if no direct connection returned.
    clearTimeout(recoveryTimer)
    recoveryTimer = setTimeout(() => {
      if (room && !directCount() && navigator.onLine) retry()
    }, 18000)
  })
  const resume = () => {
    if (!navigator.onLine) {
      if (room) disconnect()
      return
    }
    connect()
    job?.wake?.()
    network()
  }
  window.addEventListener('pageshow', resume)
  document.addEventListener('resume', resume)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) resume()
  })
  setInterval(() => {
    if (!document.hidden) network()
  }, 1500)
  network()
  connect()
  document.documentElement.dataset.ready = 'true'
}
start().catch(() =>
  warn(
    t(
      'Cannot start file checks. Sharing is disabled.',
      'Không chạy được bộ kiểm tra tệp. Đã tắt chia sẻ.',
    ),
  ),
)
