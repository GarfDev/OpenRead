import { t } from './preferences.js'
import { genreNames, displayDate } from './library.js'
export const $ = (id) => document.getElementById(id)
export const text = (id, value) => ($(id).textContent = value)
export const show = (id, on) => ($(id).hidden = !on)
export const fmt = (n) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KiB'
      : (n / 1048576).toFixed(2) + ' MiB'
export const genreLabel = (genre) =>
  genre ? t(genreNames[genre], genre) : t('Uncategorized', 'Chưa phân loại')
export const pubDate = (date) => displayDate(date, document.documentElement.lang)
export const amount = (n, en, vi) => n + ' ' + t(en + (n === 1 ? '' : 's'), vi)
