// The code of a failed render as the dashboard shows it. Shared by the server and the browser (no imports).
// The error may arrive wrapped in the pilot's JSON reply ({ "error": "browserType.connectOverCDP: …" }), so the
// attach failure is recognised anywhere in the text.
export function failCode(error: string | null | undefined) {
  const text = error ?? '';
  if (/connectOverCDP|<ws preparing>/.test(text)) return 'flow_unreachable';
  const inner = /^\s*\{\s*"error"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
  return inner ? inner.replace(/\\n/g, ' ').replace(/\\(.)/g, '$1').trim().slice(0, 300) : text;
}
