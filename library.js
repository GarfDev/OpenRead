// These labels are stable wire values. Older clients may omit both fields.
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
export function classification({ genre, published }) {
  return {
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
  if (release === 'unknown') return !book.published
  if (release !== 'range') return true
  return (
    !!book.published && (!from || book.published >= from) && (!until || book.published <= until)
  )
}
export function byDate(a, b, direction) {
  if (!a.published || !b.published) return Number(!a.published) - Number(!b.published)
  return direction * a.published.localeCompare(b.published)
}
