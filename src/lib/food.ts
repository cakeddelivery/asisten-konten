// "Review kuliner": a food creator reviews a culinary product of a local outlet (UMKM offline, category Kuliner).
// The video format itself lives in connector/food-review.mjs (shared with the connector); this file holds what the
// dashboard and the stored data need.

// Dialects a profile can speak in. The same ids as `dialects` in connector/food-review.mjs (a test checks it).
export const DIALECTS = {
  netral: 'Indonesia santai',
  jatim: 'Jawa Timuran (medhok)',
  jateng: 'Jawa Tengahan',
  sunda: 'Sunda',
  betawi: 'Betawi',
  medan: 'Medan',
  makassar: 'Makassar',
} as const;
export type Dialect = keyof typeof DIALECTS;
export const dialectIds = Object.keys(DIALECTS) as [Dialect, ...Dialect[]];

// The outlet details of a culinary product: what the review says and shows.
export type Food = { price: number; outlet: string; location: string; highlight?: string; order?: string };

export const isKuliner = (persona: string, category: string) => persona === 'UMKM_OFFLINE' && /kuliner/i.test(category);

// A price as people type it: "15000", "15.000", "Rp15.000", "15rb", "15 ribu", "1,5 jt". 0 when it is not a price.
export function parsePrice(text: string) {
  const value = text.toLowerCase().replace(/rp\.?|\s/g, '');
  const unit = /(rb|ribu|k)$/.test(value) ? 1_000 : /(jt|juta)$/.test(value) ? 1_000_000 : 1;
  const digits = value.replace(/(rb|ribu|k|jt|juta)$/, '');
  if (!/^\d[\d.,]*$/.test(digits)) return 0;
  // With a unit, a comma or dot is a decimal mark ("1,5jt"); without one, it groups thousands ("15.000").
  const number = unit > 1 ? Number(digits.replace(',', '.')) : Number(digits.replace(/[.,]/g, ''));
  const price = Math.round(number * unit);
  return Number.isFinite(price) && price > 0 && price < 1e9 ? price : 0;
}
export const rupiah = (value: number) => 'Rp' + String(Math.floor(value)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
