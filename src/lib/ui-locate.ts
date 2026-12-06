// FINDING A MOVED BUTTON AGAIN. When TikTok Studio changes its page and the connector no longer finds an element it
// needs (connector/tiktok-poster.mjs ADAPT), it sends a screenshot here and Gemini says where that element is. The
// answer is only a place to look: the connector clicks nothing until the element there is of the expected kind and
// carries one of the expected labels.

export type LocateRequest = { step: string; want: string; labels: string[]; image: Buffer };
export type LocateAnswer = { found: boolean; box?: [number, number, number, number]; text?: string; reason?: string };

const clean = (text: unknown, max: number) => String(text ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export const MAX_LOCATE_IMAGE = 6_000_000;

export function parseLocateRequest(body: unknown): LocateRequest | null {
  const value = body as { step?: unknown; want?: unknown; labels?: unknown; image?: unknown } | null;
  if (!value || typeof value !== 'object') return null;
  const step = clean(value.step, 40);
  const want = clean(value.want, 200);
  const labels = Array.isArray(value.labels) ? value.labels.slice(0, 12).map(label => clean(label, 40)).filter(Boolean) : [];
  if (!/^[a-z_]{2,40}$/.test(step) || want.length < 5 || typeof value.image !== 'string' || value.image.length > MAX_LOCATE_IMAGE * 1.4) return null;
  const image = Buffer.from(value.image, 'base64');
  // A PNG screenshot (Chrome's Page.captureScreenshot).
  if (image.length < 100 || image.length > MAX_LOCATE_IMAGE || image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return { step, want, labels, image };
}

export function locatePrompt(request: Pick<LocateRequest, 'want' | 'labels'>) {
  return [
    'This is a screenshot of the TikTok Studio web page (uploading a video) in a browser.',
    `Find exactly one element: ${request.want}.`,
    request.labels.length ? `Its visible text should be one of: ${request.labels.map(label => JSON.stringify(label)).join(', ')} (English or Indonesian).` : '',
    'If it is not visible on this screenshot, or you are not sure which one it is, answer found false. Never guess.',
    'Answer JSON only: {"found": true|false, "box_2d": [ymin, xmin, ymax, xmax], "text": "<its visible text>"} with box_2d on a 0-1000 scale of the whole image.',
  ].filter(Boolean).join('\n');
}

// Gemini's answer, checked: a box inside the image with a real size, or not found.
export function parseLocateAnswer(text: string): LocateAnswer {
  let value: { found?: unknown; box_2d?: unknown; text?: unknown };
  try { value = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return { found: false, reason: 'unreadable' }; }
  const box = Array.isArray(value?.box_2d) && value.box_2d.length === 4 ? value.box_2d.map(Number) : null;
  if (value?.found !== true || !box || !box.every(n => Number.isFinite(n) && n >= 0 && n <= 1000) || box[2] <= box[0] || box[3] <= box[1]) return { found: false, reason: 'not_found' };
  return { found: true, box: box as [number, number, number, number], text: clean(value.text, 80) };
}
