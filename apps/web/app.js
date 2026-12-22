import { readContribution, saveContribution, authorizeUpload } from './contributions.js'
import { createContributionPanel } from './contribution-panel.js'
import { uploadReader } from './upload.js'
import { bootstrapRelay, isolateRelay, relayGroup, roomConfig, saveRelay } from './bootstrap.js'
import { turnServer } from './turn.js'
import { hostSearch } from './host-search.js'
import { rtcHosts } from './rtc-hosts.js'
import { relayPanel } from './relay-panel.js'
import { BlockedFile } from './screen.js'
import { hostOrigin, parseHosts, observeHost } from './webseeds.js'
import {
  saveBook,
  stopSharing,
  savedBooks,
  removeBook,
  beginCheckpoint,
  restoreCheckpoint,
  forgetCheckpoint,
  checkpointPiece,
} from './storage.js'
import { t, preferences } from './preferences.js'
import { createReplicas } from './replicas.js'
import { Catalog } from './catalog.js'
import { createCatalogView } from './catalog-view.js'
import { createPeerNetwork } from './peer-network.js'
import { $, text, show, genreLabel, pubDate, fmt, amount } from './ui.js'
import {
  CHUNK,
  snapshot,
  resolveManifest,
  sameListing,
  formats,
  MAX_BOOKS,
  goodFile,
  goodHash,
  inspectFile,
  makeTransfer,
  receive,
  IntegrityError,
  MissingPiecesError,
} from './swarm.js'
import { isbn13 } from './editions.js'
import {
  genreNames,
  genres,
  classification,
  bookTitle,
  cleanTitle,
  cleanEdition,
  editionLabel,
  publication,
} from './library.js'
import { joinRoom, getRelaySockets } from 'trystero'
import { createCommunity } from './community.js'

import { conserve } from './resources.js'

let battery
let limited = conserve(navigator)
const conserving = () => limited
let pacedUploads = false
const library = new Catalog()
const { books: catalog, local, seeds, sources: peers } = library
let job
const replicas = createReplicas({
  library,
  conserving,
  busy: () => !!job,
  locate: locateDigest,
  changed() {
    rtc.announce()
    showReplicas()
    render()
  },
})
// Both community and introduction rooms read this list when creating a new peer.
const turnServers = []
const previewInvitation = location.hash === '#invite'
const preference = previewInvitation ? null : bootstrapRelay()
let relay = null
const tickets = new Set()
const community = createCommunity(candidatesChanged)
const rtc = createPeerNetwork({
  community,
  joinRoom(config, id) {
    const options = roomConfig({ ...config, turnConfig: turnServers }, relay)
    if (id === 'community') {
      const room = community.joinRoom(options, id)
      // A reconnect replaces the scheduler even if the search did not change.
      updateDemand()
      return room
    }
    const room = joinRoom(options, id)
    tickets.add(room)
    return Object.create(room, {
      leave: {
        value() {
          tickets.delete(room)
          return room.leave()
        },
      },
    })
  },
  getRelaySockets: () => ({ ...getRelaySockets(), ...community.getRelaySockets() }),
  conserving,
  pacedUploads: () => pacedUploads,
  online: () => relay !== null && navigator.onLine,
  onSource: updateSource,
  onChange() {
    refresh()
    searchNetwork()
  },
  onVolunteers: () => {
    if (job?.book && !library.hasFullSource(job.id) && rtc.discovery && !job.recovering) {
      const transfer = job
      transfer.recovering = rtc.discovery
        .recover(transfer.id, transfer.controller.signal)
        .finally(() => {
          transfer.recovering = null
        })
    }
    searchNetwork()
  },
  onSendError: () =>
    warn(t('Could not send the catalog to a peer.', 'Chưa gửi được danh mục cho một peer.')),
  snapshot: () =>
    snapshot([...Array.from(seeds, (id) => catalog.get(id)), ...replicas.books()], job?.id ?? ''),
  readPiece: uploadReader(library, replicas, accountUpload, conserving),
})
async function locateDigest(id, signal) {
  if (!rtc.connected || signal.aborted) return false
  const paths = [rtc.lookupProviders(id, signal)]
  if (rtc.hasPages) paths.push(rtc.lookupPages(id, signal))
  return (await Promise.all(paths)).some(Boolean)
}
function announce() {
  replicas.reconcile()
  rtc.announce()
}
const session = () => ({ connected: rtc.connected, activeId: job?.id, disabled: relay === null })
const renderCatalog = createCatalogView(library, {
  session,
  replicas,
  details,
  saveFile,
  ask,
  onQuery(immediate, composing) {
    composingQuery = !!composing
    searchNetwork(immediate ? 'submit' : 'input')
  },
})
// Retry only the selected file, even after the original source leaves.
let retryBook
function render() {
  renderCatalog()
  if (retryBook && local.has(retryBook.id)) retryBook = null
  show('retry', !!retryBook)
  show('retryStatus', !!retryBook)
  if (!retryBook) return
  const current = catalog.get(retryBook.id)
  const available =
    sameListing(current, retryBook) &&
    current.name === retryBook.name &&
    library.hasFullSource(retryBook.id)
  $('retry').disabled = !available
  text(
    'retryStatus',
    available
      ? t('A source is available.', 'Đã có nguồn tải.')
      : t('Waiting for a matching source…', 'Đang chờ nguồn có đúng tệp này…'),
  )
}
$('retry').onclick = () => {
  render()
  if (retryBook && !$('retry').disabled) ask(retryBook.id)
}
function refresh() {
  network()
  render()
}
function updateSource(key, source) {
  library.updateSource(key, source, job?.id)
  if ($('details').open && inspectedBook) describeOrigin(inspectedBook)
  if (key.startsWith('peer:') && replicas.entries.size) {
    replicas.reconcile()
    if ($('hosts').open || $('details').open) showReplicas()
  }
  job?.wake?.()
  pendingSearch?.sourceChanged()
  refresh()
}
$('showDisclaimer').onclick = () => {
  const dialog = $('disclaimer')
  dialog.showModal()
  dialog.scrollTop = 0
}
$('guide').onclick = () => $('gettingStarted').showModal()
$('invite').onclick = () => {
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
    await stopSharing(id)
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
  try {
    await saveBook(library, id)
  } catch {
    warn(
      t(
        'Could not save changes. Check browser storage before reopening OpenRead.',
        'Không lưu được thay đổi trong trình duyệt. Kiểm tra dung lượng trước khi mở lại OpenRead.',
      ),
    )
  }
}
async function addLocal(file, edition) {
  const meta = classification({
    title: $('bookTitle').value.trim() === bookTitle(file) ? '' : $('bookTitle').value,
    edition,
    genre: $('bookGenre').value,
    published: $('published').value,
  })
  const { book, bytes } = await inspectFile(file)
  file = new File([bytes], file.name)
  const b = { ...book, ...meta }
  library.addVerified(b, file, { share: true })
  return b
}
let findRtc = true
const nativeHosts = rtcHosts(
  hostChanged,
  (revision) =>
    ![...peers.values()].some((s) => s.origin && s.revision === revision && s.books.size),
  catalogProgress,
  turnServers,
  () => relay,
  candidatesChanged,
)
const webSeeds = new Map()
let hostList = []
let site
try {
  if (location.protocol === 'https:' || location.protocol === 'http:')
    site = hostOrigin(location.origin)
} catch {
  /* Remote hosts must use HTTPS. */
}

let pendingSearch, composingQuery
function candidatesChanged() {
  pendingSearch?.updateMore()
}
function updateDemand() {
  // A stalled transfer needs alternatives even if the visible query has a hit.
  const wanted = relay !== null && (job?.waitingForPeers ? job.id : pendingSearch?.demand)
  community.expand(!!wanted && !job?.locating)
  nativeHosts.query(wanted || '')
}
function stopSearch() {
  pendingSearch?.cancel()
  updateDemand()
  show('moreSearch', false)
}
$('searchMore').onclick = () => pendingSearch?.run(true)

function searchPrivacy() {
  const hint = $('searchPrivacy')
  const hidden = relay === null || !navigator.onLine
  if (hint.hidden !== hidden) hint.hidden = hidden
  const message = t(
    'Hosts and peers may see searches of 3–192 characters.',
    'Host và peer có thể thấy từ khóa dài 3–192 ký tự.',
  )
  if (hint.textContent !== message) hint.textContent = message
}

function showPausedSearch() {
  text(
    'searchScope',
    t('Search paused. Submit again to resume.', 'Đã tạm dừng. Nhấn Tìm để tiếp tục.'),
  )
}

function searchNetwork(reason = 'source') {
  searchPrivacy()
  const immediate = reason === 'submit'
  const term = $('query').value.trim().toLowerCase()
  const normalized = isbn13(term) || term
  const length = Array.from(normalized).length
  const query = !composingQuery && length >= 3 && length <= 192 ? normalized : ''
  if (pendingSearch?.query === query && !(immediate && pendingSearch.signal.aborted)) {
    if (query) pendingSearch.refresh(reason)
    return
  }
  stopSearch()
  text('searchScope', '')
  const controller = new AbortController()
  const { signal } = controller
  const rust = hostSearch(peers, query, signal, (source) => source.search(query, signal))
  const sent = new WeakMap()
  let timer, started, running, changed, failed, limited, extending, routed, indexed
  pendingSearch = {
    query,
    signal,
    run,
    demand: '',
    sourceChanged() {
      if (started && !running && !signal.aborted) {
        updateNeeds()
        this.updateMore()
      }
    },
    updateMore() {
      if (!started || running || signal.aborted) return
      show(
        'moreSearch',
        rust.hasMore() ||
          !!rtc.discovery?.hasMore() ||
          community.hasMore() ||
          nativeHosts.hasMore(),
      )
    },
    updateScope,
    refresh(trigger) {
      // Flush a pending debounce on Enter. Only source updates need another pass after success.
      if (trigger === 'source' && started) run(false)
      if (trigger === 'submit' && !running && (!started || failed)) run(false)
    },
    cancel() {
      this.demand = ''
      clearTimeout(timer)
      controller.abort()
    },
  }
  if (!query) {
    for (const s of peers.values()) s.search?.('', signal)
    rtc.discovery?.search('', signal)
    return
  }
  timer = setTimeout(() => run(false), immediate ? 0 : 350)

  function updateNeeds() {
    const demand = rust.needsPeers() ? query : ''
    if (pendingSearch.demand === demand) return
    pendingSearch.demand = demand
    updateDemand()
  }
  async function run(more) {
    if (signal.aborted) return
    if (running) {
      changed = true
      return
    }
    clearTimeout(timer)
    running = true
    $('searchMore').disabled = true
    started = true
    if (more) {
      rust.advance()
      extending = true
    }
    updateScope()
    do {
      changed = false
      const proceed = more || (extending && rust.needsPeers())
      const requests = []
      if ((!indexed || more) && rtc.hasPages && rust.needsPeers()) {
        indexed = true
        requests.push(rtc.lookupPages(query, signal))
      }
      if (goodHash(query) && !routed && rust.needsPeers()) {
        routed = true
        await rtc.lookupProviders(query, signal)
        if (signal.aborted) return
      }
      const discovery = rtc.discovery
      if (discovery)
        requests.push(
          discovery.search(query, signal, proceed ? 'more' : 'resume', more).then(() => undefined),
        )
      else if (peers.has('discovery') && !job) updateSource('discovery', null)
      for (const source of peers.values()) {
        if (source.rtcHost || !source.search) continue
        const last = sent.get(source.search)
        if (
          last &&
          last.revision === source.revision &&
          last.indexRevision === source.indexRevision
        )
          continue
        sent.set(source.search, { revision: source.revision, indexRevision: source.indexRevision })
        requests.push(source.search(query, signal))
      }
      const [hosts, results] = await Promise.all([rust(proceed), Promise.allSettled(requests)])
      if (signal.aborted) return
      failed ||= hosts.failed || results.some((r) => r.status === 'rejected')
      limited ||= hosts.limited || results.some((r) => r.value === 50)
      more = false
    } while (changed)
    running = false
    $('searchMore').disabled = false
    updateNeeds()
    candidatesChanged()
    updateScope()
  }
  function updateScope() {
    if (signal.aborted) return
    text(
      'searchScope',
      running
        ? t('Searching connected sources…', 'Đang tìm trên các nguồn…')
        : failed
          ? t('Some sources did not respond.', 'Một số nguồn chưa trả lời.')
          : limited
            ? t(
                'Some remote sources return only 50 matches. Local results include the full synced catalog.',
                'Một số nguồn trả tối đa 50 kết quả. Tìm kiếm trên máy bao gồm toàn bộ danh mục đã đồng bộ.',
              )
            : '',
    )
  }
}

function showHosts() {
  const rows = []
  const controls = []
  const suggested = new Set()
  for (const source of peers.values()) {
    if (!source.rtcHost) continue
    const item = document.createElement('li')
    item.textContent = 'Rust · WebRTC · ' + source.rtcHost.slice(0, 12)
    rows.push(item)
  }
  for (const origin of webSeeds.keys()) {
    const source = peers.get('host:' + origin)
    if (origin === site && !source && !hostList.includes(origin)) continue
    const item = document.createElement('li')
    item.textContent =
      origin +
      ' · ' +
      (source ? amount(source.books.size, 'book', 'tựa sách') : t('Unavailable', 'Chưa kết nối'))
    rows.push(item)
    for (const [candidate, title] of source?.hints ?? []) {
      if (webSeeds.has(candidate) || suggested.has(candidate)) continue
      suggested.add(candidate)
      const button = document.createElement('button')
      button.textContent = t('Review host ', 'Xem host ') + candidate + ' · ' + title
      button.onclick = () => {
        $('manageHosts').click()
        $('hostAddresses').value = [...hostList, candidate].join('\n')
        text(
          'hostError',
          t(
            'Save to send this host your IP and searches.',
            'Lưu để gửi IP và từ khóa của bạn đến host này.',
          ),
        )
      }
      controls.push(button)
    }
    if (source?.moreHints) {
      const button = document.createElement('button')
      button.textContent =
        t('More matching hosts from ', 'Thêm host khớp từ ') + new URL(origin).host
      button.onclick = async () => {
        button.disabled = true
        try {
          await source.moreHints()
        } catch {
          warn(t('Host unavailable.', 'Host chưa phản hồi.'))
        } finally {
          button.disabled = false
        }
      }
      controls.push(button)
    }
  }
  $('hostList').replaceChildren(...rows)
  $('moreHosts').replaceChildren(...controls)
  show('moreHosts', !!controls.length)
}

// A resumed book may be well beyond page one. Probe by pinned digest without
// changing the visible query or fetching every intermediate catalog page.
async function recoverProvider(key, source, transfer) {
  const { book, controller } = transfer
  if (!source.lookup || !book || source.books.has(book.id)) return
  try {
    const match = (await source.lookup(book.id, controller.signal)).get(book.id)
    const current = peers.get(key)
    if (
      job !== transfer ||
      controller.signal.aborted ||
      current?.revision !== source.revision ||
      !sameListing(match, book)
    )
      return
    current.books.set(book.id, match)
    updateSource(key, current)
    return 1
  } catch {
    // Another source or the next catalog refresh can still recover this download.
  }
}

function hostChanged(key, source) {
  const previous = peers.get(key)
  updateSource(key, source)
  showHosts()
  if (
    source?.synced !== previous?.synced ||
    source?.search !== previous?.search ||
    source?.revision !== previous?.revision ||
    source?.indexRevision !== previous?.indexRevision
  ) {
    if (source?.origin && job) recoverProvider(key, source, job)
    searchNetwork()
  }
}
const pendingCatalogs = new Map()
function catalogProgress(origin, next, pages) {
  if (next === null) pendingCatalogs.delete(origin)
  else pendingCatalogs.set(origin, pages ? ' ' + next + ' / ' + pages : '')
  show('total', !pendingCatalogs.size)
  show('catalogProgress', !!pendingCatalogs.size)
  text(
    'catalogProgress',
    t('Loading catalog…', 'Đang đồng bộ danh mục…') + (pendingCatalogs.values().next().value || ''),
  )
}
function syncHosts() {
  const desired = new Set(relay === '' ? hostList : [])
  if (site && relay === '') desired.add(site)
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
      observeHost(
        origin,
        (source) => hostChanged(key, source),
        (next, pages) => catalogProgress(origin, next, pages),
      ),
    )
  }
  showHosts()
}

const limits = createContributionPanel()
let editingLimits
const limitInputs = $('contributionPanel').querySelectorAll('input')
const unavailableLimits = () =>
  t(
    'Cannot verify limits. Check browser storage and clock.',
    'Không kiểm tra được hạn mức. Hãy kiểm tra bộ nhớ và giờ trên máy.',
  )
function applyLimits(settings) {
  const paced = settings.enabled && settings.rate < 512 * 1024
  if (paced !== pacedUploads) {
    pacedUploads = paced
    if (seeds.size || replicas.entries.size) rtc.announce()
  }
  const space = settings.enabled ? settings.space : 64 * 1024 * 1024
  if (space !== replicas.capacity) {
    if (replicas.setCapacity(space))
      warn(
        t(
          'Lower space limit in another tab. Newest replicas withdrawn.',
          'Tab khác đã giảm hạn mức. Đã thu hồi các bản sao mới nhất.',
        ),
      )
    showReplicas()
  }
  limits.update(settings)
}
async function accountUpload(size, signal, approved) {
  try {
    applyLimits(await authorizeUpload(size, signal, approved))
  } catch {
    if (!signal?.aborted && approved())
      warn(
        t(
          'Upload paused. Check contribution limits and storage in Hosts.',
          'Tạm dừng tải lên. Kiểm tra hạn mức và bộ nhớ trong Host.',
        ),
      )
    throw Error('Piece unavailable')
  }
}

async function loadLimits() {
  const edit = (editingLimits = {})
  for (const input of limitInputs) input.disabled = true
  try {
    const settings = await readContribution()
    if (editingLimits !== edit) return
    applyLimits(settings)
    edit.initial = settings
    limits.show(settings)
    for (const input of limitInputs) input.disabled = false
  } catch {
    if (editingLimits === edit) limits.error(unavailableLimits())
  }
}
$('hosts').addEventListener('close', () => {
  editingLimits = null
})
async function refreshLimits() {
  if (!replicas.entries.size && !$('hosts').open) return
  try {
    applyLimits(await readContribution())
  } catch {
    if ($('hosts').open) limits.error(unavailableLimits())
  }
}
let budgetChanges
try {
  budgetChanges = new BroadcastChannel('openread.contributions')
  budgetChanges.onmessage = refreshLimits
} catch {
  // Each upload still reads the current limits in its own transaction.
}

function showReplicas() {
  const states = {
    standby: t('Standby', 'Dự phòng'),
    waiting: t('Waiting', 'Đang chờ'),
    copying: t('Verifying', 'Đang xác minh'),
    ready: t('Sharing', 'Đang chia sẻ'),
    failed: t('Failed', 'Thất bại'),
  }
  const rows = []
  let reserved = 0
  for (const [id, { book, state, target }] of replicas.entries) {
    reserved += book.size
    const row = document.createElement('li')
    row.dataset.state = state
    const status = states[state] + ' · ≈' + replicas.copies(book) + '/' + target
    row.textContent = book.name + ' · ' + status + ' '
    if ($('replicaStatus').dataset.id === id)
      text('replicaStatus', t('Session replica · ', 'Bản sao trong phiên · ') + status)
    const remove = document.createElement('button')
    remove.textContent = t('Withdraw', 'Thu hồi')
    remove.onclick = () => replicas.revoke(id)
    row.append(remove)
    rows.push(row)
  }
  $('replicaList').replaceChildren(...rows)
  text(
    'replicaUsage',
    t('Session replicas · ', 'Bản sao trong phiên · ') +
      fmt(reserved) +
      ' / ' +
      replicas.capacity / (1024 * 1024) +
      ' MiB',
  )
  show('clearReplicas', !!rows.length)
}
$('clearReplicas').onclick = () => replicas.clear()
function clearTurnFields() {
  for (const id of ['turnUrl', 'turnUser', 'turnPassword']) $(id).value = ''
}
function turnStatus() {
  text(
    'turnStatus',
    turnServers.length
      ? t('TURN enabled for new connections.', 'Đã bật TURN cho kết nối mới.')
      : t('TURN is off.', 'TURN đang tắt.'),
  )
}
$('turnApply').onclick = () => {
  const server = turnServer($('turnUrl').value, $('turnUser').value, $('turnPassword').value)
  $('turnPassword').value = ''
  if (!server) {
    text(
      'turnStatus',
      t(
        'Check the TURN address and credentials. Settings unchanged.',
        'Kiểm tra địa chỉ và tài khoản TURN. Cấu hình chưa thay đổi.',
      ),
    )
    return
  }
  turnServers[0] = server
  clearTurnFields()
  turnStatus()
}
function disableTurn() {
  turnServers.length = 0
  clearTurnFields()
  turnStatus()
}
$('turnClear').onclick = disableTurn
$('hosts').addEventListener('close', clearTurnFields)
window.addEventListener('pagehide', disableTurn)
function resetConsent() {
  text('bootstrapPreview', relayGroup($('bootstrapUrl').value)?.split(',').join(' · ') || '')
  $('bootstrapConsent').checked = $('bootstrapRemember').checked = false
}
$('bootstrapUrl').oninput = resetConsent
function switchRelay(action) {
  const busy =
    !!job ||
    !!tickets.size ||
    [...replicas.entries.values()].some((e) => e.state === 'copying') ||
    [...peers.values()].some(
      (p) => seeds.has(p.wanted) || replicas.entries.get(p.wanted)?.state === 'ready',
    )
  const result = saveRelay(action, {
    value: $('bootstrapUrl').value,
    consent: $('bootstrapConsent').checked,
    remember: $('bootstrapRemember').checked,
    busy: busy && action !== 'off',
  })
  if (action === 'off') {
    relay = null
    stopSearch()
    text('searchScope', '')
    job?.controller.abort()
    nativeHosts.configure(false)
    rtc.disconnect()
    replicas.clear()
    syncHosts()
    network()
    if (result === 'storage') {
      text(
        'bootstrapStatus',
        t(
          'Stopped in this tab only. Storage failed. Check before reopening.',
          'Đã ngắt trong tab này. Không lưu được. Hãy kiểm tra trước khi mở lại.',
        ),
      )
      return
    }
  }
  if (result === 'reload') {
    $('query').value = ''
    $('bootstrapUrl').value = ''
    resetConsent()
    if (previewInvitation) history.replaceState(null, '', location.href.split('#')[0])
    location.reload()
    return
  }
  text(
    'bootstrapStatus',
    {
      invalid: t(
        'Check the WSS address and confirm you trust this relay.',
        'Kiểm tra địa chỉ WSS và xác nhận bạn tin cậy relay này.',
      ),
      storage: t(
        'Storage unavailable. Relay unchanged.',
        'Không dùng được bộ nhớ. Relay chưa thay đổi.',
      ),
      busy: t(
        'Wait for transfers to finish before changing relays.',
        'Hãy chờ truyền tệp xong trước khi đổi relay.',
      ),
    }[result],
  )
}
$('bootstrapApply').onclick = () => switchRelay('apply')
$('bootstrapClear').onclick = () => switchRelay('clear')
$('bootstrapOff').onclick = () => switchRelay('off')
const indexChoices = { publish: 'indexPublish', cache: 'indexCache', serve: 'indexServe' }
function indexAvailability() {
  for (const id of Object.values(indexChoices)) {
    $(id).disabled = !$('volunteer').checked || relay === null || !rtc.connected
    if ($(id).disabled) $(id).checked = false
  }
}
$('volunteer').onchange = indexAvailability
$('manageHosts').onclick = () => {
  $('bootstrapUrl').value = relay || ''
  resetConsent()
  text(
    'bootstrapStatus',
    relay === null
      ? t('Peer discovery off', 'Đã tắt tìm peer')
      : relay || t('Default relays', 'Relay mặc định'),
  )
  turnStatus()
  showReplicas()
  $('findRtc').checked = findRtc
  $('volunteer').checked = rtc.volunteering
  for (const [right, id] of Object.entries(indexChoices)) $(id).checked = !!rtc.indexRights[right]
  indexAvailability()
  $('hostAddresses').value = hostList.join('\n')
  text('hostError', '')
  showHosts()
  $('hosts').showModal()
  loadLimits()
}
$('saveHosts').onclick = async () => {
  let nextHosts
  try {
    nextHosts = parseHosts($('hostAddresses').value)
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
  const edit = editingLimits
  if (edit?.initial) {
    let next
    try {
      next = limits.values()
    } catch {
      return
    }
    if (Object.keys(next).some((key) => next[key] !== edit.initial[key])) {
      if (next.enabled && replicas.used() > next.space)
        return limits.error(
          t(
            'Withdraw replicas before lowering this limit.',
            'Hãy thu hồi bản sao trước khi giảm hạn mức.',
          ),
        )
      $('saveHosts').disabled = true
      try {
        const saved = await saveContribution(next, edit.initial)
        if (!saved) {
          if (editingLimits === edit)
            limits.error(
              t(
                'Limits changed in another tab. Reopen Hosts to review them.',
                'Tab khác đã đổi hạn mức. Mở lại Host để kiểm tra.',
              ),
            )
          return
        }
        applyLimits(saved)
        budgetChanges?.postMessage(null)
      } catch {
        if (editingLimits === edit) limits.error(unavailableLimits())
        return
      } finally {
        $('saveHosts').disabled = false
      }
      if (editingLimits !== edit || !$('hosts').open) return
    }
  }
  hostList = nextHosts
  if ((findRtc && !$('findRtc').checked) || (rtc.volunteering && !$('volunteer').checked)) {
    stopSearch()
    showPausedSearch()
  }
  findRtc = $('findRtc').checked
  nativeHosts.configure(findRtc && relay !== null)
  updateDemand()
  rtc.setVolunteer($('volunteer').checked)
  rtc.setIndexRights(
    Object.fromEntries(Object.entries(indexChoices).map(([right, id]) => [right, $(id).checked])),
  )
  try {
    localStorage.setItem('openread.volunteer', String(rtc.volunteering))
    localStorage.setItem('openread.findRtc', String(findRtc))
    localStorage.setItem('openread.hosts', hostList.join('\n'))
  } catch {
    warn(t('Host settings apply to this tab only.', 'Danh sách host chỉ áp dụng cho tab này.'))
  }
  syncHosts()
  $('hosts').close()
}

const renderRelays = relayPanel(network)
function network() {
  const { direct, relayList, reconnecting } = rtc.pollStatus()
  for (const entry of nativeHosts.relays()) {
    const same = relayList.find((r) => r.host === entry.host)
    if (!same) relayList.push(entry)
    else {
      same.connected ||= entry.connected
      same.read ||= entry.read
      same.write ||= entry.write
    }
  }
  const relays = relayList.filter((r) => r.connected).length
  renderRelays(relayList)
  const rust = [...peers.values()].filter((s) => s.rtcHost).length
  const hosts = [...peers.values()].filter((s) => s.origin).length
  const status = $('network')
  let state, label
  if (!navigator.onLine) {
    state = 'offline'
    label = t('Offline', 'Ngoại tuyến')
  } else if (peers.size) {
    state = 'connected'
    label = [
      direct ? amount(direct, 'peer', 'peer') : '',
      rust ? rust + ' Rust · WebRTC' : '',
      hosts ? amount(hosts, 'host', 'host') : '',
    ]
      .filter(Boolean)
      .join(' · ')
  } else if (relay === null) {
    state = 'offline'
    label = t('Peer discovery off', 'Đã tắt tìm peer')
  } else if (relays) {
    state = 'searching'
    label = t('Finding sources…', 'Đang tìm nguồn…')
  } else {
    state = 'connecting'
    label = reconnecting
      ? t('Reconnecting…', 'Đang kết nối lại…')
      : t('Connecting…', 'Đang kết nối…')
  }
  searchPrivacy()
  text('networkDetails', amount(relays, 'relay', 'relay'))
  if (status.dataset.state !== state) status.dataset.state = state
  if (status.textContent !== label) status.textContent = label
}
for (const ext of formats) $('type').add(new Option(ext, ext))
$('file').accept = formats.map((ext) => '.' + ext.toLowerCase()).join(',')
text('formats', formats.join(' · '))
function refreshLanguage() {
  showHosts()
  if ($('searchScope').textContent) {
    if (!pendingSearch || pendingSearch.signal.aborted) showPausedSearch()
    else pendingSearch.updateScope()
  }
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
for (const btn of document.querySelectorAll('[data-close]'))
  btn.onclick = () => btn.closest('dialog').close()
function clearEdition() {
  $('bookAuthor').value = ''
  $('editionFields').open = false
  for (const input of $('editionFields').querySelectorAll('input')) input.value = ''
}
$('file').onchange = () => {
  const file = $('file').files[0]
  $('bookTitle').value = file && goodFile(file) ? cleanTitle(bookTitle(file)) : ''
}
$('add').onclick = () => {
  clearEdition()
  $('bookTitle').value = ''
  $('bookGenre').value = ''
  $('published').value = ''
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
  const file = $('file').files[0]
  if (!goodFile(file))
    return text(
      'problem',
      t(
        'Choose a supported, nonempty file up to 250 MiB.',
        'Chọn tệp có dữ liệu thuộc định dạng hỗ trợ, tối đa 250 MiB.',
      ),
    )
  const title = $('bookTitle').value
  if (title.trim() && !cleanTitle(title))
    return text(
      'problem',
      t(
        'Use a title of up to 160 characters without control characters.',
        'Tên sách tối đa 160 ký tự, không chứa ký tự điều khiển.',
      ),
    )
  if (!$('published').checkValidity())
    return text('problem', t('Invalid publication date.', 'Ngày phát hành không hợp lệ.'))
  const fields = {
    author: $('bookAuthor').value.trim(),
    language: $('bookLanguage').value.trim(),
    publisher: $('bookPublisher').value.trim(),
    isbn: $('bookIsbn').value.trim(),
    year: Number($('bookYear').value.trim()),
    originalTitle: $('originalTitle').value.trim(),
  }
  if (fields.isbn && !isbn13(fields.isbn))
    return text('problem', t('Check the ISBN or leave it blank.', 'Kiểm tra ISBN hoặc để trống.'))
  const date = $('published').value
  const year = $('bookYear').value.trim()
  if (year && (!/^\d{4}$/.test(year) || !fields.year || (date && !date.startsWith(year))))
    return text(
      'problem',
      t(
        'Use a four-digit year matching the release date.',
        'Nhập năm gồm bốn chữ số khớp với ngày phát hành.',
      ),
    )
  const edition = cleanEdition(fields)
  if (Object.keys(fields).some((k) => fields[k] && !edition?.[k]))
    return text(
      'problem',
      t(
        'Check the language code and shorten the edition details.',
        'Kiểm tra mã ngôn ngữ và rút ngắn thông tin ấn bản.',
      ),
    )
  if (!$('rights').checked)
    return text(
      'problem',
      t(
        'Confirm you have permission to share this book.',
        'Cần xác nhận quyền chia sẻ trước khi seed.',
      ),
    )
  if (seeds.size >= MAX_BOOKS)
    return text('problem', t('The limit is 50 seeded books.', 'Đã đủ 50 tệp đang seed.'))
  $('publish').disabled = true
  try {
    const b = await addLocal(file, edition)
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
async function setSeed(id, share) {
  if (!library.setSharing(id, share))
    return warn(t('The limit is 50 seeded books.', 'Đã đủ 50 tệp đang seed.'))
  const stopped = !share && forgetSharing(id)
  announce()
  render()
  if (stopped) await stopped
  else await persist(id)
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

let inspectedBook
$('details').addEventListener('close', () => {
  inspectedBook = null
})
function describeOrigin(book) {
  const code = catalog.get(book.id) === book ? library.provenance(book.id) : 'changed'
  const note = {
    changed: t(
      'Listing changed. Reopen to check the current details.',
      'Nguồn đã thay đổi. Mở lại để xem thông tin mới.',
    ),
    localDifferent: t(
      'Showing your local details. A source lists this file differently.',
      'Đang hiện thông tin trên máy. Một nguồn mô tả tệp này khác đi.',
    ),
    search: t(
      'Details from a search result. Check the edition.',
      'Thông tin từ kết quả tìm kiếm. Hãy kiểm tra ấn bản.',
    ),
    local: t(
      'Local copy. File verified, book details unconfirmed.',
      'Bản trên máy. Đã kiểm tra tệp, chưa xác nhận thông tin sách.',
    ),
    source: t(
      'Details supplied by a source. Check the edition.',
      'Thông tin do nguồn cung cấp. Hãy kiểm tra ấn bản.',
    ),
    different: t(
      'Sources describe this file differently. Check the edition.',
      'Các nguồn mô tả tệp này khác nhau. Hãy kiểm tra ấn bản.',
    ),
    offline: t(
      'Last known details. Source offline.',
      'Thông tin lần cuối. Nguồn đang ngoại tuyến.',
    ),
  }
  text('descriptionSource', note[code])
}

function details(id) {
  const b = catalog.get(id),
    file = local.get(id)
  const { seed, leech, available } = library.describe(b, session())
  const replica = replicas.entries.get(id)
  const copies = replicas.copies(b)
  text('bookName', bookTitle(b))

  text('fileName', t('File name · ', 'Tên tệp · ') + b.name)
  text(
    'info',
    [b.edition?.author, editionLabel(b), genreLabel(b.genre)].filter(Boolean).join(' · ') +
      t(' · Published ', ' · Phát hành ') +
      pubDate(publication(b)) +
      ' · ' +
      fmt(b.size) +
      ' · ' +
      amount(Math.ceil(b.size / CHUNK), 'piece', 'phần') +
      ' · ' +
      amount(seed + Number(replica?.state === 'ready' && rtc.connected), 'source', 'nguồn') +
      ' · ' +
      leech +
      t(' downloading', ' đang tải'),
  )
  text('hash', 'SHA-256 · ' + b.id)
  inspectedBook = b
  describeOrigin(b)
  show('replicaOffer', !file && !replica && copies > 0)
  show('replicaStatus', !!replica)
  show('withdrawReplica', !!replica)
  if (replica) {
    $('replicaStatus').dataset.id = id
    showReplicas()
    $('withdrawReplica').onclick = () => {
      replicas.revoke(id)
      $('details').close()
    }
  }
  $('replicaRights').checked = false
  $('replicaApprove').disabled = true
  $('replicaRights').onchange = () => {
    $('replicaApprove').disabled = !$('replicaRights').checked
  }
  text('replicaError', '')
  $('replicaApprove').onclick = async function approve() {
    if (!$('replicaRights').checked) return
    $('replicaApprove').disabled = true
    try {
      applyLimits(await readContribution())
    } catch {
      if ($('replicaApprove').onclick === approve) text('replicaError', unavailableLimits())
      return
    } finally {
      if ($('replicaApprove').onclick === approve)
        $('replicaApprove').disabled = !$('replicaRights').checked
    }
    if (
      !$('details').open ||
      $('replicaApprove').onclick !== approve ||
      !$('replicaRights').checked
    )
      return
    if (!replicas.approve(b))
      return text(
        'replicaError',
        t(
          'Check the source, available quota and seed slots.',
          'Kiểm tra nguồn, dung lượng và số chỗ seed.',
        ),
      )
    $('details').close()
  }
  show('copyNotice', !!file)
  show('save', !!file || (available && !job))
  $('save').onclick = () => {
    $('details').close()
    if (catalog.get(id) !== b)
      return warn(t('Source changed. Select the book again.', 'Nguồn đã đổi. Hãy chọn lại sách.'))
    if (file) saveFile(id)
    else ask(id)
  }
  show('toggle', !!file)
  show('remove', !!file)
  if (file) {
    text(
      'toggle',
      seeds.has(id)
        ? t('Stop seeding', 'Dừng seed')
        : t('I have permission · Seed and remember', 'Tôi có quyền chia sẻ · Seed và ghi nhớ'),
    )
    const share = !seeds.has(id)
    $('toggle').onclick = async () => {
      await setSeed(id, share)
      $('details').close()
    }
    $('remove').onclick = async () => {
      try {
        await removeBook(id)
      } catch {
        warn(t('Could not remove the local copy.', 'Không xóa được bản lưu trên trình duyệt.'))
        return
      }
      library.removeLocal(id)
      $('details').close()
      announce()
      render()
    }
  }
  $('details').showModal()
}
function ask(id) {
  const selected = catalog.get(id)
  text('ask', t('Download ', 'Tải ') + bookTitle(selected) + '?')
  text('downloadName', t('File name · ', 'Tên tệp · ') + selected.name)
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
  retryBook = null
  let b = catalog.get(id)
  if (!b.parts) {
    const controller = new AbortController()
    job = { id, controller }
    replicas.reconcile()
    text('jobName', bookTitle(b))
    text('jobStatus', t('Getting piece hashes…', 'Đang lấy mã băm từng phần…'))
    $('progress').value = 0
    show('job', true)
    show('cancel', true)
    render()
    try {
      try {
        b = await resolveManifest(b, peers, controller.signal)
      } catch (error) {
        controller.signal.throwIfAborted()
        // Do not retry a broken source alone. Seek a different direct
        // provider or ask for an introduction by this exact digest.
        if (!rtc.connected) throw error
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6500)])
        const old = new Map([...peers].map(([key, p]) => [key, p.request]))
        await Promise.allSettled([locateDigest(id, signal), rtc.discovery?.recover(id, signal)])
        controller.signal.throwIfAborted()
        b = await resolveManifest(b, peers, controller.signal, old)
      }
      controller.signal.throwIfAborted()
      if (local.has(id)) throw Error('Already downloaded')
    } catch (err) {
      rtc.finishDiscovery()
      job = null
      replicas.reconcile()
      if (err.name !== 'AbortError') retryBook = b
      show('cancel', false)
      text(
        'jobStatus',
        err.name === 'AbortError'
          ? downloadError(err)
          : t('Could not verify this file’s details.', 'Chưa xác minh được thông tin tệp.'),
      )
      render()
      return
    }
    job = null
  }
  let transfer
  try {
    transfer = restored ?? makeTransfer(b, reseed)
  } catch {
    rtc.finishDiscovery()
    show('cancel', false)
    show('job', false)
    render()
    return warn(
      t(
        'Not enough memory for this file. Try another device.',
        'Không đủ bộ nhớ cho tệp này. Hãy thử thiết bị khác.',
      ),
    )
  }
  job = transfer
  transfer.findRust = hostSearch(
    peers,
    id,
    transfer.controller.signal,
    (source) => recoverProvider('rtc:' + source.rtcHost, source, transfer),
    true,
  )
  for (const [key, source] of peers)
    if (source.origin && source.lookup) recoverProvider(key, source, transfer)
  text('jobName', bookTitle(b))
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
      conserving,
      waiting: (count) => {
        if (!transfer.waitingForPeers) {
          transfer.waitingForPeers = true
          const controller = new AbortController()
          transfer.locating = controller
          const signal = AbortSignal.any([controller.signal, transfer.controller.signal])
          Promise.allSettled([
            locateDigest(id, signal),
            rtc.discovery?.recover(id, signal),
          ]).finally(() => {
            if (job !== transfer || transfer.locating !== controller) return
            transfer.locating = null
            updateDemand()
          })
          updateDemand()
        }
        transfer.findRust()
        text(
          'jobStatus',
          count +
            '/' +
            b.parts.length +
            t(
              ' pieces · Waiting for sources. This download resumes automatically.',
              ' phần · Đang chờ nguồn. Tệp sẽ tự tải tiếp.',
            ),
        )
      },
      progress: (count, numSources, index) => {
        if (transfer.waitingForPeers) {
          transfer.waitingForPeers = false
          transfer.locating?.abort()
          transfer.locating = null
          updateDemand()
        }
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
        return checkpointPiece(transfer, index)
      },
    })
    show('cancel', false)
    library.addVerified(b, new Blob([transfer.bytes]), { share: reseed })
    saveFile(id)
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
    if (!(err instanceof BlockedFile) && err.name !== 'AbortError') retryBook = b
    text('jobStatus', downloadError(err))
    show('cancel', false)
  } finally {
    transfer.controller.abort()
    rtc.finishDiscovery()
    forgetCheckpoint(transfer)
    job = null
    updateDemand()
    announce()
    render()
  }
}

function downloadError(err) {
  if (err instanceof BlockedFile) return blockedMessage()
  if (err.name === 'AbortError') return t('Download cancelled.', 'Đã hủy tải.')
  if (err instanceof IntegrityError)
    return t('SHA-256 mismatch. Download discarded.', 'SHA-256 không khớp. Đã hủy tệp.')
  if (err instanceof MissingPiecesError)
    return t(
      'Missing valid pieces. Try again when more sources connect.',
      'Thiếu phần hợp lệ. Thử lại khi có thêm nguồn.',
    )
  return t('Download failed. Try again.', 'Tải thất bại. Hãy thử lại.')
}
async function start() {
  if (preference && !(await isolateRelay(preference))) {
    warn(
      t(
        'Cannot isolate relay cookies in this browser. Discovery stays off.',
        'Trình duyệt không tách được cookie của relay. Tìm kiếm mạng vẫn tắt.',
      ),
    )
  } else relay = preference
  try {
    for await (const saved of savedBooks()) {
      if (!saved) {
        warn(
          t(
            'Skipped a saved file that failed verification.',
            'Đã bỏ qua một tệp đã lưu không đạt kiểm tra.',
          ),
        )
        continue
      }

      const { book: b, file, sharing } = saved
      library.addVerified(b, file, { share: sharing })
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
  try {
    findRtc = localStorage.getItem('openread.findRtc') !== 'false'
    rtc.setVolunteer(localStorage.getItem('openread.volunteer') !== 'false')
    hostList = parseHosts(localStorage.getItem('openread.hosts') ?? $('hostAddresses').defaultValue)
  } catch {
    /* Browser storage is optional. */
  }
  syncHosts()
  render()

  nativeHosts.configure(findRtc && relay !== null)
  window.addEventListener('pagehide', () => replicas.clear())
  window.addEventListener('pagehide', nativeHosts.pause)
  window.addEventListener('pagehide', rtc.disconnect)
  window.addEventListener('offline', nativeHosts.pause)
  window.addEventListener('online', nativeHosts.resume)
  window.addEventListener('offline', rtc.disconnect)
  window.addEventListener('online', rtc.recover)
  const resume = (event) => {
    refreshLimits()
    if (!navigator.onLine) {
      if (rtc.connected) rtc.disconnect()
      return
    }
    nativeHosts.resume()
    if (event?.type === 'pageshow' && !event.persisted) rtc.connect()
    else rtc.recover()
    job?.wake?.()
    pendingSearch?.sourceChanged()
    network()
  }
  function adapt() {
    const next = conserve(navigator, battery)
    if (limited === next) return
    limited = next
    rtc.announce()
    replicas.reconcile()
  }
  navigator.connection?.addEventListener?.('change', () => {
    adapt()
    resume()
  })
  if (navigator.getBattery)
    navigator
      .getBattery()
      .then((status) => {
        battery = status
        status.addEventListener('chargingchange', adapt)
        status.addEventListener('levelchange', adapt)
        adapt()
      })
      .catch(() => {})
  window.addEventListener('pageshow', resume)
  document.addEventListener('resume', resume)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) resume()
  })
  setInterval(() => {
    if (!document.hidden) network()
  }, 1500)
  network()
  rtc.connect()
  document.documentElement.dataset.ready = 'true'
  if (previewInvitation) {
    $('manageHosts').click()
    $('bootstrapSettings').open = true
    $('bootstrapUrl').focus()
  }
}
start().catch(() =>
  warn(
    t(
      'Cannot start file checks. Sharing is disabled.',
      'Không chạy được bộ kiểm tra tệp. Đã tắt chia sẻ.',
    ),
  ),
)
