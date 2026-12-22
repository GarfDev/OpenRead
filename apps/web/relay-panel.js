import { $, text } from './ui.js'
import { t } from './preferences.js'

export function relayPanel(refresh) {
  const anchor = $('relayAnchor')
  const button = $('network')
  const panel = $('relayPanel')
  const list = $('relayList')
  let previous
  function toggle(open) {
    if (open === !panel.hidden) return
    panel.hidden = !open
    button.setAttribute('aria-expanded', String(open))
    if (open) refresh()
  }
  anchor.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'mouse') toggle(true)
  })
  anchor.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse' && !anchor.matches(':focus-within')) toggle(false)
  })
  button.onfocus = () => {
    if (button.matches(':focus-visible')) toggle(true)
  }
  button.onclick = () => toggle(panel.hidden)
  anchor.addEventListener('focusout', (e) => {
    if (!anchor.contains(e.relatedTarget)) toggle(false)
  })
  document.addEventListener('pointerdown', (e) => {
    if (!anchor.contains(e.target)) toggle(false)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || panel.hidden) return
    if (panel.contains(document.activeElement)) button.focus()
    toggle(false)
  })

  return (entries) => {
    if (panel.hidden) return
    const key = JSON.stringify([document.documentElement.lang, entries])
    if (previous === key) return
    previous = key
    const rows = entries.map(({ host, connected, read, write }) => {
      const row = document.createElement('li')
      const dot = document.createElement('span')
      dot.className = 'relayDot'
      dot.dataset.connected = connected
      dot.role = 'img'
      dot.ariaLabel = connected ? t('Connected', 'Đã kết nối') : t('Disconnected', 'Mất kết nối')
      const name = document.createElement('span')
      name.textContent = host
      const mode = document.createElement('strong')
      mode.textContent =
        read && write
          ? t('read/write', 'đọc/ghi')
          : read
            ? t('read', 'đọc')
            : write
              ? t('write', 'ghi')
              : '—'
      row.append(dot, name, mode)
      return row
    })
    list.replaceChildren(...rows)
    $('relayEmpty').hidden = rows.length > 0
    if (!rows.length) text('relayEmpty', t('No relays connected', 'Chưa kết nối relay nào'))
  }
}
