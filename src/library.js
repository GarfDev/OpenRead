import { isbn13 } from './editions.js'

// These labels are stable wire values. Older clients may omit them.
export const genres = [
  'Tiểu thuyết',
  'Truyện ngắn',
  'Thơ',
  'Truyện tranh',
  'Trinh thám',
  'Giả tưởng',
  'Khoa học viễn tưởng',
  'Thiếu nhi',
  'Văn học',
  'Lịch sử',
  'Tiểu sử & hồi ký',
  'Triết học',
  'Tâm lý học',
  'Kinh tế',
  'Khoa học',
  'Công nghệ',
  'Nghệ thuật',
  'Giáo dục',
  'Kỹ năng sống',
  'Sức khỏe',
  'Du lịch',
  'Tôn giáo',
  'Khác',
]

export function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000'))
    return false
  const d = new Date(date)
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === date
}
export function bookTitle({ title, name }) {
  return title || name.slice(0, name.lastIndexOf('.'))
}
export function cleanTitle(value) {
  if (
    typeof value !== 'string' ||
    value.length > 160 ||
    /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value)
  )
    return ''
  return value.trim()
}
export function cleanEdition(raw) {
  if (!raw || typeof raw !== 'object') return
  const result = {}
  for (const field of ['author', 'originalTitle', 'publisher']) {
    const value = cleanTitle(raw[field])
    if (value) result[field] = value
  }
  const language = cleanTitle(raw.language).toLowerCase()
  if (/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(language)) result.language = language
  if (Number.isInteger(raw.year) && raw.year >= 1 && raw.year <= 9999) result.year = raw.year
  const isbn = isbn13(raw.isbn)
  if (isbn) result.isbn = isbn
  if (Object.keys(result).length && new TextEncoder().encode(JSON.stringify(result)).length <= 380)
    return result
}
export function publication(book) {
  return book.published || (book.edition?.year ? String(book.edition.year).padStart(4, '0') : '')
}
export function editionLabel(book, includeYear = false) {
  const e = book.edition
  if (!e) return ''
  return [
    e.language?.toUpperCase(),
    e.publisher,
    includeYear && publication(book).slice(0, 4),
    e.isbn && 'ISBN ' + e.isbn,
  ]
    .filter(Boolean)
    .join(' · ')
}
export function searchFields(book) {
  const e = book.edition
  return [
    book.name,
    book.title,
    e?.author,
    e?.originalTitle,
    e?.isbn,
    e?.publisher,
    e?.language,
    e?.year?.toString(),
  ]
}

// Keep identifiers and display strings intact. Fold Vietnamese vowels only in search.
export function foldSearch(value) {
  const lower = value.toLowerCase()
  if (!/[^\x20-\x7e]/.test(lower)) return lower
  return lower
    .normalize('NFD')
    .replace(/đ/g, 'd')
    .replace(/([aeiouy])[\u0300\u0301\u0302\u0303\u0306\u0309\u031b\u0323]+/g, '$1')
    .normalize('NFC')
}

export function searchTerms(query) {
  return [
    ...new Set(
      foldSearch(isbn13(query) || query)
        .split(/\s+/u)
        .filter(Boolean),
    ),
  ]
}

export function searchText(book) {
  return foldSearch(searchFields(book).join('\n'))
}

export function matchesBook(book, query) {
  if (/^[0-9a-f]{64}$/.test(query)) return book.id === query
  const text = searchText(book)
  return searchTerms(query).every((term) => text.includes(term))
}
export function classification({ title, genre, published, edition }) {
  edition = cleanEdition(edition)
  title = cleanTitle(title)
  return {
    ...(title && { title }),
    ...(edition && { edition }),
    genre: genres.includes(genre) ? genre : '',
    published: validDate(published) ? published : '',
  }
}
export const displayDate = (date, lang = 'en') =>
  date
    ? lang === 'vi'
      ? date.split('-').reverse().join('/')
      : date
    : lang === 'vi'
      ? 'Chưa rõ'
      : 'Unknown'
export const genreNames = Object.fromEntries(
  genres.map((key, i) => [
    key,
    [
      'Novels',
      'Short stories',
      'Poetry',
      'Comics',
      'Mystery',
      'Fantasy',
      'Science fiction',
      'Children’s books',
      'Literature',
      'History',
      'Biography & memoir',
      'Philosophy',
      'Psychology',
      'Economics',
      'Science',
      'Technology',
      'Art',
      'Education',
      'Life skills',
      'Health',
      'Travel',
      'Religion',
      'Other',
    ][i],
  ]),
)
export function inCategory(book, { genre, release, from, until }) {
  if (genre && genre !== (book.genre || 'unknown')) return false
  const date = publication(book)
  if (release === 'unknown') return !date
  if (release !== 'range') return true
  return (
    !!date &&
    (!from || date >= from.slice(0, date.length)) &&
    (!until || date <= until.slice(0, date.length)) &&
    !(from && until && from > until)
  )
}
export function byDate(a, b, direction) {
  const left = publication(a),
    right = publication(b)
  if (!left || !right) return Number(!left) - Number(!right)
  return direction * left.localeCompare(right)
}
