export function flowConnectUrl(value = process.env.ASKO_FLOW_CONNECT_URL ?? 'https://asistenkonten.my.id/flow/connect') {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
      return url.href;
    }
  } catch { /* An invalid server configuration keeps the launcher disabled. */ }
}

export function flowSessionSlots() {
  return [{id: 'A', label: 'Sesi Flow A'}, {id: 'B', label: 'Sesi Flow B'}] as const;
}
