import { $, text, show, genreLabel, pubDate, fmt, amount } from './ui.js'
import { t } from './preferences.js'
import { groupBooks, isbn13 } from './editions.js'
import { bookTitle, editionLabel, publication } from './library.js'
import { type } from './swarm.js'

function rowStatus(book, connected) {
  if (book.seeding)
    return connected ? t('Seeding', 'Bạn đang seed') : t('Ready to seed', 'Sẵn sàng seed')
  if (book.sample) return t('Sample story', 'Truyện mẫu có sẵn')
  if (book.local) return t('Downloaded', 'Đã tải về')
  if (book.downloading) return t('Downloading', 'Đang tải')
  if (book.seed === 1) return t('Only one seed', 'Nguồn duy nhất')
  if (book.seed) return t('Available', 'Có nguồn')
  if (book.available) return t('All pieces available', 'Đủ phần từ nhiều peer')
  return t('Waiting for sources', 'Chờ nguồn')
}
function button(label, action, style = '') {
  const el = document.createElement('button')
  el.textContent = label
  el.onclick = action
  el.className = style
  return el
}

export function createCatalogView(
  library,
  { session, details, saveFile, ask, replicas, onQuery = () => {} },
) {
  let expanded,
    filePage = 0
  let sampleId
  let sort = 'published'
  let direction = -1
  const pageSize = 100
  let page = 0,
    lastFilters
  function go(delta) {
    page += delta
    render()
    $('summary').scrollIntoView({ block: 'start' })
  }
  const toggle = $('filterToggle')
  toggle.onclick = () => {
    toggle.ariaExpanded = String(toggle.ariaExpanded !== 'true')
  }
  $('prevPage').onclick = () => go(-1)
  $('nextPage').onclick = () => go(1)
  function render() {
    if (sampleId && !library.samples.has(sampleId)) {
      sampleId = undefined
      $('query').value = ''
      onQuery()
    }
    const { connected, activeId, disabled } = session()
    const filters = {
      query: isbn13($('query').value.trim()) || $('query').value.trim().toLowerCase(),
      format: $('type').value,
      view: $('status').value,
      genre: $('genre').value,
      release: $('release').value,
      from: $('from').value,
      until: $('until').value,
      sort,
      direction,
      language: document.documentElement.lang,
    }
    const range = filters.release === 'range'
    show('range', range)
    show(
      'reset',
      !!(
        filters.query ||
        filters.genre ||
        filters.release !== 'new' ||
        filters.format ||
        filters.view !== 'all' ||
        sort !== 'published' ||
        direction !== -1
      ),
    )
    // Session copies are advertised alongside personal seeds, but never enter local storage.
    const ready = replicas.books()
    const includeCopies = ready.length && ['hot', 'rare', 'mine', 'offline'].includes(filters.view)
    let rows = library.rows(includeCopies ? { ...filters, view: 'all' } : filters, {
      connected,
      activeId,
    })
    if (sampleId) rows = rows.filter((b) => b.id === sampleId)
    if (ready.length) {
      const ids = new Set(ready.map((b) => b.id))
      rows = rows.map((b) =>
        ids.has(b.id) ? { ...b, replica: true, seed: b.seed + Number(connected) } : b,
      )
      if (filters.view === 'hot') rows = rows.filter((b) => b.seed > 1)
      if (filters.view === 'rare') rows = rows.filter((b) => b.seed === 1)
      if (filters.view === 'mine') rows = rows.filter((b) => b.seeding || b.replica)
      if (filters.view === 'offline')
        rows = rows.filter((b) => !b.local && !b.available && !b.replica)
      if (sort === 'seed') rows.sort((a, b) => direction * (a.seed - b.seed))
    }
    const search = $('searchButton')
    search.textContent = sampleId
      ? rows.length
        ? t('Read', 'Đọc')
        : t('Show', 'Hiện mẫu')
      : $('reset').hidden && library.samples.size
        ? t('Try sample', 'Tìm thử')
        : t('Search', 'Tìm kiếm')
    if (sampleId)
      search.setAttribute(
        'aria-label',
        rows.length ? t('Read sample', 'Đọc mẫu') : t('Show sample', 'Hiện mẫu'),
      )
    else search.removeAttribute('aria-label')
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
      'emptyMessage',
      range && filters.from && filters.until && filters.from > filters.until
        ? t(
            'Start date must be on or before the end date.',
            'Ngày bắt đầu phải trước hoặc trùng ngày kết thúc.',
          )
        : sampleId
          ? t('Sample excluded by filters.', 'Mẫu không khớp bộ lọc.')
          : !navigator.onLine
            ? t('Offline. No match on this device.', 'Ngoại tuyến. Không có kết quả trên máy.')
            : disabled && filters.query
              ? t(
                  'No local match. Discovery is off in Hosts.',
                  'Không có trên máy. Tìm peer đang tắt trong mục Host.',
                )
              : filters.query && !library.sources.size
                ? t(
                    'No local match. Looking for sources…',
                    'Không tìm thấy trên máy. Đang tìm nguồn…',
                  )
                : t('No matching books.', 'Không có sách phù hợp.'),
    )
    const groups = groupBooks(rows)
    text(
      'total',
      amount(groups.length, 'book', 'tựa sách') +
        (groups.length === rows.length ? '' : ' · ' + amount(rows.length, 'file', 'tệp')),
    )
    text(
      'stats',
      [
        library.local.size + t(' on device', ' trên máy'),
        library.seeds.size + ready.length
          ? library.seeds.size +
            ready.length +
            (connected ? t(' sharing', ' đang chia sẻ') : t(' ready to share', ' chờ chia sẻ'))
          : '',
        activeId ? t('1 downloading', '1 đang tải') : '',
      ]
        .filter(Boolean)
        .join(' · '),
    )
    const focused = $('rows').querySelector('button:focus')
    $('rows').replaceChildren()
    show('empty', !rows.length)

    const key = JSON.stringify({ ...filters, language: undefined })
    if (key !== lastFilters) {
      page = 0
      expanded = undefined
    }
    lastFilters = key
    const pages = Math.max(1, Math.ceil(groups.length / pageSize))
    page = Math.min(page, pages - 1)
    show('pageNav', pages > 1)
    text('pageNumber', page + 1 + ' / ' + pages)
    $('prevPage').disabled = page === 0
    $('nextPage').disabled = page === pages - 1
    for (const work of groups.slice(page * pageSize, (page + 1) * pageSize)) {
      if (!work.editions || work.count === 1) {
        renderRow(work.first || work, connected, activeId, work.similar)
        continue
      }
      const open = expanded === work.key
      const cell = heading('work')
      cell.parentElement.dataset.work = work.key
      const toggle = button(
        (open ? '▾ ' : '▸ ') + work.title,
        () => {
          expanded = open ? undefined : work.key
          filePage = 0
          render()
        },
        'title',
      )
      toggle.setAttribute('aria-expanded', String(open))
      const info = document.createElement('small')
      info.textContent = [
        work.author,
        amount(work.editions.size, 'edition', 'ấn bản'),
        amount(work.count, 'file', 'tệp'),
        similarLabel(work.similar),
      ]
        .filter(Boolean)
        .join(' · ')
      cell.append(toggle, info)
      if (!open) continue
      filePage = Math.min(filePage, Math.ceil(work.count / pageSize) - 1)
      if (work.count > pageSize) {
        const prev = button(t('Previous', 'Trang trước'), () => {
          filePage--
          render()
        })
        const next = button(t('Next', 'Trang sau'), () => {
          filePage++
          render()
        })
        prev.disabled = !filePage
        next.disabled = (filePage + 1) * pageSize >= work.count
        cell.append(
          prev,
          ' ' + (filePage + 1) + ' / ' + Math.ceil(work.count / pageSize) + ' ',
          next,
        )
      }
      let offset = 0
      for (const files of work.editions.values()) {
        const start = filePage * pageSize - offset
        const visible = files.slice(Math.max(0, start), Math.max(0, start + pageSize))
        offset += files.length
        if (!visible.length) continue
        heading('edition').textContent =
          editionLabel(visible[0], true) || t('Edition unknown', 'Chưa rõ ấn bản')
        for (const b of visible) renderRow(b, connected, activeId, null, true)
        if (offset >= (filePage + 1) * pageSize) break
      }
    }
    // A peer update can reorder results while the reader is choosing a file.
    if (focused) {
      const previous = focused.closest('tr')
      const { id, work } = previous.dataset
      const row = [...$('rows').rows].find((r) =>
        id ? r.dataset.id === id : r.dataset.work === work,
      )
      const index = [...previous.querySelectorAll('button')].indexOf(focused)
      const next = row?.querySelectorAll('button')[index]
      const target = next && !next.disabled ? next : (row?.querySelector('.title') ?? $('query'))
      target.focus({ preventScroll: true })
    }
  }
  function heading(style) {
    const cell = $('rows').insertRow().insertCell()
    cell.colSpan = 8
    cell.className = style
    return cell
  }
  function similarLabel(name) {
    return name ? t('Similar title · ', 'Tên gần giống · ') + name : ''
  }
  function renderRow(b, connected, activeId, similar, grouped = false) {
    const tr = $('rows').insertRow(),
      title = tr.insertCell(),
      ext = type(b.name)
    tr.dataset.id = b.id
    if (grouped) title.className = 'variant'
    const replica = replicas.entries.get(b.id)
    title.append(button(grouped ? b.name : bookTitle(b), () => details(b.id), 'title'))
    if (!grouped) {
      const label = [b.edition?.author, editionLabel(b), similarLabel(similar)]
        .filter(Boolean)
        .join(' · ')
      if (label) {
        const meta = document.createElement('small')
        meta.textContent = label
        title.append(meta)
      }
    }
    const note = document.createElement('small')

    note.textContent =
      (b.title && !grouped ? b.name + ' · ' : '') +
      (b.replica ? t('Session replica', 'Bản sao trong phiên') : rowStatus(b, connected))
    if (b.rustSources?.length) note.append(' · Rust WebRTC ' + b.rustSources.join(', '))
    if (grouped) note.append(' · ' + b.id.slice(0, 10) + '…')
    const { partialCount } = b
    if (partialCount) note.append(' · ' + partialCount + t(' partial sources', ' peer góp phần'))
    const compact = document.createElement('small')
    compact.className = 'compact'
    compact.textContent = ext + ' · ' + fmt(b.size)
    const description = document.createElement('small')
    description.className = 'bookmeta'
    description.textContent = genreLabel(b.genre) + ' · ' + pubDate(publication(b))
    title.append(note, compact)
    if (!grouped) title.append(description)
    tr.insertCell().textContent = genreLabel(b.genre)
    tr.insertCell().textContent = pubDate(publication(b))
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
    if (b.local) action.append(button(t('↓ Download', '↓ Tải'), () => saveFile(b.id), 'primary'))
    else if (!b.available && replica)
      action.append(button(t('Manage', 'Quản lý'), () => details(b.id)))
    else if (!b.available) action.textContent = '—'
    else {
      const dl = button(t('↓ Download', '↓ Tải'), () => ask(b.id), 'primary')
      dl.disabled = !!activeId
      action.append(dl)
    }
  }
  $('search').onsubmit = (e) => {
    e.preventDefault()
    if (sampleId) {
      if (!$('empty').hidden) {
        clearFilters()
        render()
        $('rows').querySelector('.title')?.focus()
        return
      }
      return details(sampleId)
    }
    if ($('reset').hidden && library.samples.size && !$('query').value.trim()) {
      sampleId = library.samples.values().next().value
      $('query').value = bookTitle(library.books.get(sampleId))
    }
    onQuery(true, false, sampleId)
    render()
    $('rows').querySelector('.title')?.focus()
  }
  $('query').onkeydown = (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || !e.target.value.trim()) return
    e.preventDefault()
    $('search').requestSubmit()
  }
  $('query').oninput = (e) => {
    sampleId = undefined
    onQuery(false, e.isComposing)
    render()
  }
  $('type').onchange = render
  $('genre').onchange = $('status').onchange = $('from').onchange = $('until').onchange = render
  $('release').onchange = () => {
    sort = 'published'
    direction = $('release').value === 'old' ? 1 : -1
    render()
  }
  function clearFilters() {
    for (const id of ['genre', 'type', 'from', 'until']) $(id).value = ''
    $('release').value = 'new'
    $('status').value = 'all'
    sort = 'published'
    direction = -1
  }
  $('reset').onclick = () => {
    clearFilters()
    $('query').value = ''
    sampleId = undefined
    onQuery()
    render()
    $('query').focus()
  }
  for (const btn of document.querySelectorAll('[data-sort]'))
    btn.onclick = () => {
      direction = sort === btn.dataset.sort ? -direction : btn.dataset.sort === 'name' ? 1 : -1
      sort = btn.dataset.sort
      if (['new', 'old', 'any'].includes($('release').value))
        $('release').value = sort !== 'published' ? 'any' : direction === 1 ? 'old' : 'new'
      render()
    }

  return render
}
