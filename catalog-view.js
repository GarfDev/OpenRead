import { $, text, show, genreLabel, pubDate, fmt, amount } from './ui.js'
import { t } from './preferences.js'
import { bookTitle } from './library.js'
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
  { session, details, saveFile, ask, onQuery = () => {} },
) {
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
  $('prevPage').onclick = () => go(-1)
  $('nextPage').onclick = () => go(1)
  function render() {
    const { connected, activeId } = session()
    const filters = {
      query: $('query').value.trim().toLowerCase(),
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
    const rows = library.rows(filters, { connected, activeId })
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
      library.seeds.size +
        (connected ? t(' seeding · ', ' đang seed · ') : t(' ready to seed · ', ' chờ seed · ')) +
        library.local.size +
        t(' local · ', ' trên máy · ') +
        (activeId ? 1 : 0) +
        t(' downloading', ' đang tải'),
    )
    $('rows').replaceChildren()
    show('empty', !rows.length)

    const key = JSON.stringify(filters)
    if (key !== lastFilters) page = 0
    lastFilters = key
    const pages = Math.max(1, Math.ceil(rows.length / pageSize))
    page = Math.min(page, pages - 1)
    show('pageNav', pages > 1)
    text('pageNumber', page + 1 + ' / ' + pages)
    $('prevPage').disabled = page === 0
    $('nextPage').disabled = page === pages - 1
    for (const b of rows.slice(page * pageSize, (page + 1) * pageSize))
      renderRow(b, connected, activeId)
  }
  function renderRow(b, connected, activeId) {
    const tr = $('rows').insertRow(),
      title = tr.insertCell(),
      ext = type(b.name)
    tr.dataset.id = b.id
    title.append(button(bookTitle(b), () => details(b.id), 'title'))
    const note = document.createElement('small')

    note.textContent = (b.title ? b.name + ' · ' : '') + rowStatus(b, connected)
    const { partialCount } = b
    if (partialCount) note.append(' · ' + partialCount + t(' partial sources', ' peer góp phần'))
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
    if (b.local) action.append(button(t('↓ Download', '↓ Tải'), () => saveFile(b.id), 'primary'))
    else if (!b.available) action.textContent = '—'
    else {
      const dl = button(t('↓ Download', '↓ Tải'), () => ask(b.id), 'primary')
      dl.disabled = !!activeId
      action.append(dl)
    }
  }
  $('search').onsubmit = (e) => {
    e.preventDefault()
    onQuery(true)
    render()
  }
  $('query').oninput = (e) => {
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
  $('reset').onclick = () => {
    for (const id of ['genre', 'type', 'query', 'from', 'until']) $(id).value = ''
    onQuery()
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

  return render
}
