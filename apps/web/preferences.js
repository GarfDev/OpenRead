import { vietnamese } from './labels.js'
const language = document.getElementById('language')
const theme = document.getElementById('theme')
const system = matchMedia('(prefers-color-scheme: dark)')
export const t = (en, vi) => (language.value === 'vi' ? vi : en)
const labels = []
// Capture only static text. Never translate a peer's filename or book contents.
for (const el of document.querySelectorAll('title, header *, main *, dialog *')) {
  for (const node of el.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE) continue
    const en = node.data.trim().replace(/\s+/g, ' ')
    const vi = vietnamese[en]
    if (!vi) continue
    if (el.hasAttribute('data-sort')) {
      labels.push(() => (el.textContent = t(en, vi)))
    } else labels.push(() => (node.data = (node.previousElementSibling ? ' ' : '') + t(en, vi)))
  }
  for (const attr of ['title', 'placeholder', 'aria-label']) {
    const en = el.getAttribute(attr)
    if (en && vietnamese[en]) labels.push(() => el.setAttribute(attr, t(en, vietnamese[en])))
  }
}
function applyTheme() {
  document.documentElement.dataset.theme =
    theme.value === 'system' ? (system.matches ? 'dark' : 'light') : theme.value
}
function applyLanguage() {
  document.documentElement.lang = language.value
  for (const translate of labels) translate()
}
function save(control) {
  try {
    localStorage.setItem('openread.' + control.id, control.value)
  } catch {
    document.getElementById('notice').textContent = t(
      'Preferences apply to this tab only.',
      'Tùy chọn chỉ áp dụng trong tab này.',
    )
  }
}
export function preferences(onLanguage) {
  for (const control of [language, theme]) {
    try {
      const value = localStorage.getItem('openread.' + control.id)
      if ([...control.options].some((o) => o.value === value)) control.value = value
    } catch {
      /* Local storage can be disabled for file URLs. */
    }
  }
  applyTheme()
  applyLanguage()
  system.addEventListener('change', applyTheme)
  theme.onchange = () => {
    applyTheme()
    save(theme)
  }
  language.onchange = () => {
    applyLanguage()
    onLanguage()
    save(language)
  }
}
