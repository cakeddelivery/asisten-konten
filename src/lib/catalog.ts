import type { Food } from './food';
export type ProductKnowledgeFields = { priceText?: string; benefits?: string; audience?: string; advantages?: string;
  variants?: string; stockNote?: string; serviceArea?: string; serviceHours?: string };
export type Product = { id: string; persona: string; category: string; name: string; knowledge: string; target: string; shopId: string; weight: number; food?: Food; knowledgeFields?: ProductKnowledgeFields };
export const isShop = (persona: string) => ['SELLER','AFFILIATOR'].includes(persona);
// Product links a TikTok Shop seller or affiliate actually has. In Indonesia TikTok Shop runs inside Tokopedia, so the
// app's "Share" button gives vt.tokopedia.com/t/... (and product pages live on tokopedia.com).
export const shopHost = (hostname: string) => /(^|\.)(tiktok\.com|tiktokglobalshop\.com|tiktokshop\.com|tokopedia\.com|tokopedia\.link)$/i.test(hostname);
// The TikTok Shop product ID from what the owner pasted: the number itself, or a product link that contains it
// (shop.tiktok.com/view/product/1729…, …?product_id=1729…). Tokopedia page links and vt.tokopedia.com short links do
// not contain it: then '' (the connector finds the product in the showcase by its name instead).
export function shopIdFrom(value: string) {
  const text = value.trim();
  if (/^\d{5,30}$/.test(text)) return text;
  const match = /(?:\/product\/|product_id=|productId=|\/pdp\/[^/?#]*\/)(\d{8,30})/i.exec(text) ?? /(?:^|\D)(17\d{15,20})(?:\D|$)/.exec(text);
  return match?.[1] ?? '';
}
export function catalogLabel(persona: string, category: string) {
  if (persona === 'SERVICE') return 'Layanan';
  if (persona === 'UMKM_OFFLINE') return ({Kuliner:'Menu',Hospitality:'Layanan',Pendidikan:'Program'} as Record<string,string>)[category] ?? 'Produk & layanan';
  return 'Produk';
}
// Rotation share of each product as a percentage (one decimal) of the total
// weight, so changing one product's weight visibly moves every other share.
// Largest-remainder rounding keeps the displayed percentages summing to
// exactly 100.0; weight 0 (paused) is 0%, and all-zero weights are all 0%.
export function rotationShares(weights: number[]): number[] {
  const clean = weights.map(weight => Number.isFinite(weight) ? Math.max(0, weight) : 0);
  const total = clean.reduce((sum, weight) => sum + weight, 0);
  if (!total) return clean.map(() => 0);
  const tenths = clean.map(weight => Math.floor(weight / total * 1000));
  let left = 1000 - tenths.reduce((sum, value) => sum + value, 0);
  const order = clean.map((weight, index) => ({ index, rest: weight / total * 1000 - tenths[index], weight }))
    .sort((a, b) => b.rest - a.rest || b.weight - a.weight || a.index - b.index);
  for (const item of order) { if (left <= 0) break; if (item.weight > 0) { tenths[item.index]++; left--; } }
  return tenths.map(value => value / 10);
}
export function nextProduct(products: Product[], used: string[], trendingId?: string) {
  const eligible = products.filter(item => item.weight > 0);
  const trending = eligible.find(item => item.id === trendingId);
  if (trending) return trending;
  const total = eligible.reduce((sum,item) => sum + item.weight, 0);
  const counts = new Map<string,number>();
  for (const id of used) counts.set(id,(counts.get(id) ?? 0)+1);
  const rounds = eligible.reduce((sum,item) => sum+(counts.get(item.id) ?? 0),1);
  return eligible.reduce<Product | undefined>((best,item) => {
    const deficit = (p:Product) => rounds*p.weight/total-(counts.get(p.id) ?? 0);
    return !best || deficit(item) > deficit(best) ? item : best;
  },undefined);
}
export function jakartaWeek(value: number) {
  const local = new Date(value + 7*3600000);
  local.setUTCHours(0,0,0,0);
  local.setUTCDate(local.getUTCDate()-(local.getUTCDay()+6)%7);
  return local.getTime();
}
