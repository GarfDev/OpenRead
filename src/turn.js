// Keep credentials separate from the URI and preserve their exact values.
export function turnServer(url, username, credential) {
  for (const value of [username, credential]) {
    if (typeof value !== 'string' || !value.trim() || /[\p{Cc}\u2028\u2029]/u.test(value))
      return null
  }
  if (typeof url !== 'string' || /[^\x21-\x7e]/.test(url)) return null
  const match =
    /^(turns?):(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::([1-9]\d{0,4}))?(?:\?transport=(udp|tcp))?$/.exec(
      url.toLowerCase(),
    )
  if (!match) return null
  const [, scheme, host, port, transport] = match
  if (host.length > 253 || Number(port) > 65535 || (scheme === 'turns' && transport === 'udp'))
    return null
  try {
    // URL validates bracketed IPv6. Reject its permissive IPv4 shorthand and octal forms.
    const parsed = new URL('http://' + host)
    if (
      !host.startsWith('[') &&
      (host !== parsed.hostname ||
        host.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    )
      return null
  } catch {
    return null
  }
  return { urls: match[0], username, credential }
}
