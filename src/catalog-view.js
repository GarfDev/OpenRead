import { $, text, show, genreLabel, pubDate, fmt, amount } from './ui.js'
import { t } from './preferences.js'
import { groupBooks, isbn13 } from './editions.js'
import { bookTitle, editionLabel, publication } from './library.js'
import { type } from './swarm.js'

function rowStatus(book, connected) {
  if (book.seeding)
    return connected ? t('Seeding', 'Bạn đang seed') : t('Ready to seed', 'Sẵn sàng seed')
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
  let typing, renderedQuery
  function queryKey() {
    const term = $('query').value.trim()
    return isbn13(term) || term.toLowerCase()
  }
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
    clearTimeout(typing)
    show('clearQuery', !!$('query').value)
    const { connected, activeId, disabled } = session()
    const filters = {
      query: queryKey(),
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
    renderedQuery = filters.query
    const range = filters.release === 'range'
    show('range', range)
    show(
      'reset',
      !!(
        filters.query ||
        filters.genre ||
        filters.release !== 'any' ||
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
    const activeFilters = ['genre', 'release', 'type', 'status']
      .filter((id) => $(id).selectedIndex > 0)
      .map((id) =>
        id === 'release' && range && (filters.from || filters.until)
          ? (filters.from || '…') + ' – ' + (filters.until || '…')
          : $(id).selectedOptions[0].text,
      )
    text('activeFilters', activeFilters.join(' · '))
    show('activeFilters', activeFilters.length > 0)
    $('sortField').value = sort
    const ascending = direction === 1
    text('sortDirection', ascending ? '↑' : '↓')
    const order = ascending ? t('Ascending', 'Tăng dần') : t('Descending', 'Giảm dần')
    $('sortDirection').title = order
    $('sortDirection').setAttribute('aria-label', order)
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
        : activeFilters.length
          ? t('No matches. Try fewer filters.', 'Không có kết quả. Hãy bớt bộ lọc.')
          : !navigator.onLine
            ? t(
                'Offline. No matching books on this device.',
                'Ngoại tuyến. Không có sách phù hợp trên máy.',
              )
            : disabled
              ? t(
                  'No local matches. Discovery is off in Hosts.',
                  'Không có trên máy. Tìm peer đang tắt trong mục Host.',
                )
              : !library.sources.size
                ? t('Looking for sources…', 'Đang tìm nguồn sách…')
                : filters.query
                  ? t(
                      'No matches. Try a shorter title or author name.',
                      'Không có kết quả. Thử rút gọn tên sách hoặc tác giả.',
                    )
                  : t('Search by title, author or ISBN.', 'Tìm theo tên sách, tác giả hoặc ISBN.'),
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
        library.local.size ? library.local.size + t(' on device', ' trên máy') : '',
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
    show('stats', !!$('stats').textContent)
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
    onQuery(true, false)
    clearTimeout(typing)
    if (queryKey() !== renderedQuery) render()
    $('rows').querySelector('.title')?.focus()
  }
  $('query').onkeydown = (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || !e.target.value.trim()) return
    e.preventDefault()
    $('search').requestSubmit()
  }
  $('query').oninput = $('query').oncompositionend = (e) => {
    show('clearQuery', !!e.target.value)
    onQuery(false, e.isComposing)
    clearTimeout(typing)
    // Some IMEs send both compositionend and input for the final value.
    if (e.isComposing || queryKey() === renderedQuery) return
    // Enter flushes a deferred scan. Source and filter changes still render directly.
    if (library.books.size > 500 && e.target.value) typing = setTimeout(render, 100)
    else render()
  }
  for (const id of ['type', 'genre', 'status', 'from', 'until', 'release']) $(id).onchange = render
  function clearQuery() {
    $('query').value = ''
    onQuery()
    render()
    $('query').focus()
  }
  $('clearQuery').onclick = clearQuery
  $('reset').onclick = () => {
    for (const id of ['genre', 'type', 'from', 'until']) $(id).value = ''
    $('release').value = 'any'
    $('status').value = 'all'
    sort = 'published'
    direction = -1
    clearQuery()
  }
  function orderBy(field) {
    direction = sort === field ? -direction : field === 'name' ? 1 : -1
    sort = field
    render()
  }
  $('sortField').onchange = () => orderBy($('sortField').value)
  $('sortDirection').onclick = () => orderBy(sort)
  for (const btn of document.querySelectorAll('[data-sort]'))
    btn.onclick = () => orderBy(btn.dataset.sort)

  return render
}
