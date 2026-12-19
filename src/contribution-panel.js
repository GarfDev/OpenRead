import { t } from './preferences.js'
import { $, text } from './ui.js'

// Hosts owns Save. Refresh only the counter while someone edits the limits.
export function createContributionPanel() {
  const panel = $('contributionPanel')
  const enabled = $('contributionEnabled')
  const fields = [
    ['space', $('contributionSpace'), 1024 * 1024],
    ['rate', $('contributionRate'), 1024],
    ['daily', $('contributionDaily'), 1024 * 1024],
  ]

  function usage({ bytes, day }) {
    const date = day && day !== new Date().toISOString().slice(0, 10) ? day : t('Today', 'Hôm nay')
    const count = bytes.toLocaleString(document.documentElement.lang)
    text(
      'contributionUsage',
      date +
        ' (UTC) · ' +
        t(count + ' B reserved for upload', 'Đã giữ chỗ tải lên ' + count + ' B'),
    )
  }

  function error(message) {
    text('contributionError', message)
    if (message) panel.open = true
    else for (const [, input] of fields) input.removeAttribute('aria-invalid')
  }

  return {
    show(settings) {
      error('')
      enabled.checked = settings.enabled === true
      for (const [key, input, unit] of fields) input.value = settings[key] / unit
      usage(settings)
    },
    update(settings) {
      if ($('hosts').open) usage(settings)
    },
    error,
    values() {
      error('')
      const result = { enabled: enabled.checked }
      for (const [key, input, unit] of fields) {
        if (!input.validity.valid || !/^\d+$/.test(input.value)) {
          const label = input.labels[0].textContent.trim()
          const range = input.min + '–' + input.max
          const message =
            label +
            ' · ' +
            t(
              'Enter a whole number in the range ' + range + '.',
              'Nhập số nguyên trong khoảng ' + range + '.',
            )
          error(message)
          input.setAttribute('aria-invalid', 'true')
          input.focus()
          throw Error(message)
        }
        result[key] = input.valueAsNumber * unit
      }
      return result
    },
  }
}
