// Only the file digest identifies downloadable bytes. All grouping is local.
export function isbn13(value) {
  if (typeof value !== 'string' || value.length > 32) return ''
  let code = value.replace(/[ -]/g, '').toUpperCase()
  if (/^\d{9}[\dX]$/.test(code)) {
    const sum = [...code].reduce((n, c, i) => n + (10 - i) * (c === 'X' ? 10 : Number(c)), 0)
    if (sum % 11 || code === '0000000000') return ''
    code = '978' + code.slice(0, 9)
  } else if (!/^97[89]\d{10}$/.test(code)) return ''
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 ? 3 : 1)
  const digit = (10 - (sum % 10)) % 10
  return code.length === 12 ? code + digit : Number(code[12]) === digit ? code : ''
}

const normalize = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{Pd}\p{Pi}\p{Pf}.,:;\s]+/gu, ' ')
    .trim()

// Compare one edit only. Volume numbers and short titles are too easy to confuse.
function near(a, b) {
  if (
    a.length < 10 ||
    b.length < 10 ||
    Math.abs(a.length - b.length) > 1 ||
    a.replace(/\D/g, '') !== b.replace(/\D/g, '')
  )
    return false
  if (a.length > b.length) [a, b] = [b, a]
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return a.slice(a.length === b.length ? i + 1 : i) === b.slice(i + 1)
}

function editionKey(book) {
  const { isbn, language, publisher, year } = book.edition
  const date = book.published?.slice(0, 4) || (year && String(year))
  if (!isbn && !(language && publisher && date)) return book.id
  return JSON.stringify([isbn, language, publisher && normalize(publisher), date])
}

export function groupBooks(rows) {
  if (!rows.some((b) => b.edition)) return rows
  const works = new Map()
  const result = []
  const authors = new Map()
  for (const book of rows) {
    const e = book.edition
    const title = e?.originalTitle || book.title || book.name.slice(0, book.name.lastIndexOf('.'))
    const author = e?.author && normalize(e.author)
    const name = e && normalize(title)
    if (!name || (!author && !e.isbn)) {
      result.push(book)
      continue
    }
    const key = author ? JSON.stringify([author, name]) : 'isbn:' + e.isbn
    let work = works.get(key)
    if (!work) {
      work = { key, title, author: e.author, name, editions: new Map(), count: 0, first: book }
      works.set(key, work)
      result.push(work)
      if (author && name.length >= 10) {
        if (!authors.has(author)) authors.set(author, [])
        authors.get(author).push(work)
      }
    }
    const id = editionKey(book)
    if (!work.editions.has(id)) work.editions.set(id, [])
    work.editions.get(id).push(book)
    work.count++
  }
  // Bound comparisons to sorted neighbors. A hint never joins two works.
  for (const list of authors.values()) {
    list.sort((a, b) => (a.name < b.name ? -1 : 1))
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1],
        b = list[i]
      if (near(a.name, b.name)) {
        a.similar = b.title
        b.similar = a.title
      }
    }
  }
  return result
}
