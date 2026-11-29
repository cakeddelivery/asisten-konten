// Flow accounts are added on the connector's own page, on the PC where it runs (Chrome with the Google sign-ins).
// A remote https address may replace it; plain http is only allowed for the PC itself.
export function flowConnectUrl(value = process.env.ASKO_FLOW_CONNECT_URL || 'http://127.0.0.1:8787') {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
    if ((url.protocol === 'https:' || local) && !url.username && !url.password && !url.search && !url.hash) {
      return url.href;
    }
  } catch { /* An invalid server configuration keeps the launcher disabled. */ }
}

export function flowSessionSlots() {
  return [{id: 'A', label: 'Sesi Flow A'}, {id: 'B', label: 'Sesi Flow B'}] as const;
}
