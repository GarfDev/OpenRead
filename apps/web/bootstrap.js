const key = 'openread.bootstrap'

export function relayEndpoint(value) {
  if (typeof value !== 'string' || value.length > 300) return null
  const match =
    /^wss?:\/\/(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::([1-9]\d{0,4}))?(\/[a-z0-9._~/-]*)?$/i.exec(value)
  if (!match || match[0] !== value) return null
  try {
    const url = new URL(value)
    const host = match[1].toLowerCase()
    if (
      !host.startsWith('[') &&
      (host.length > 253 ||
        host !== url.hostname ||
        host.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    )
      return null
    if (url.protocol === 'ws:') {
      if (!['127.0.0.1', '[::1]', 'localhost'].includes(host)) return null
    } else if (
      !host.includes('.') ||
      host.includes(':') ||
      /^\d+(?:\.\d+){3}$/.test(host) ||
      /\.(localhost|local|internal|lan|home|arpa|onion|invalid|test|example|corp)$/.test(host)
    )
      return null
    if (url.pathname !== (match[3] || '/') || url.href.length > 300) return null
    return url.href
  } catch {
    return null
  }
}

// One approved group per page. Persist it in the original key so a reader
// that only accepts one URL fails closed instead of restoring defaults.
export function relayGroup(value) {
  if (typeof value !== 'string' || value.length > 902) return null
  const entries = value.split(',')
  if (entries.length > 3) return null
  const urls = entries.map((item) => relayEndpoint(item.trim()))
  if (urls.includes(null) || new Set(urls).size !== urls.length) return null
  return urls.join(',')
}

export function bootstrapRelay(storage = globalThis) {
  let saved
  try {
    saved = storage.localStorage.getItem(key)
  } catch {
    return null
  }
  if (saved !== null) return relayGroup(saved)
  let once
  try {
    once = storage.sessionStorage.getItem(key)
    if (once !== null) {
      storage.sessionStorage.removeItem(key)
      return relayGroup(once)
    }
  } catch {
    return null
  }
  return ''
}

export function saveRelay(action, { value, consent, remember, busy }, storage = globalThis) {
  if (busy) return 'busy'
  const endpoint = relayGroup(value)
  if (action === 'apply' && (!endpoint || !consent)) return 'invalid'
  if (!['apply', 'clear', 'off'].includes(action)) return 'invalid'
  try {
    storage.sessionStorage.removeItem(key)
    if (action === 'off') storage.localStorage.setItem(key, 'off')
    else if (action === 'apply' && remember) storage.localStorage.setItem(key, endpoint)
    else {
      if (action === 'apply') storage.sessionStorage.setItem(key, endpoint)
      storage.localStorage.removeItem(key)
    }
    return 'reload'
  } catch {
    try {
      storage.sessionStorage.removeItem(key)
    } catch {
      /* Storage disabled. */
    }
    return 'storage'
  }
}

export function roomConfig(config, endpoint) {
  if (endpoint === null) throw Error('Discovery disabled')
  return endpoint ? { ...config, relayConfig: { urls: endpoint.split(',') } } : config
}

// WebSocket has no credentials: 'omit'. Both signaling implementations use
// this constructor. Keep the isolated realm alive until the page is unloaded.
export async function isolateRelay(endpoint) {
  const approved = new Set(endpoint.split(','))
  const frame = document.createElement('iframe')
  if (!('credentialless' in frame)) return false
  frame.credentialless = true
  frame.hidden = true
  frame.setAttribute('sandbox', 'allow-same-origin')
  frame.srcdoc = '<!doctype html><title>Relay</title>'
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(reject, 5000)
      frame.onload = () => {
        clearTimeout(timer)
        resolve()
      }
      document.body.append(frame)
    })
    const isolated = frame.contentWindow
    if (isolated.credentialless !== true) throw Error()
    globalThis.WebSocket = class extends isolated.WebSocket {
      constructor(url, protocols) {
        const target = new URL(url).href
        if (!approved.has(target)) throw Error('Relay not approved')
        super(target, protocols)
      }
    }
    return true
  } catch {
    frame.remove()
    return false
  }
}
