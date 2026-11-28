import { z } from 'zod';

const responseSchema = z.object({
  code: z.literal(0),
  data: z.object({list: z.array(z.object({hashtag_name: z.string().min(1).max(150)}))}),
});

export async function indonesiaTikTokTrends() {
  const {TIKTOK_BUSINESS_ACCESS_TOKEN: token, TIKTOK_BUSINESS_ADVERTISER_ID: advertiser} = process.env;
  if (!token || !advertiser || !/^\d+$/.test(advertiser)) throw new Error('Discovery API belum dikonfigurasi.');
  const url = new URL('https://business-api.tiktok.com/open_api/v1.3/discovery/trending_list/');
  url.search = new URLSearchParams({
    advertiser_id: advertiser, discovery_type: 'HASHTAG', country_code: 'ID',
    date_range: '7DAY', category_name: 'ALL',
  }).toString();
  const response = await fetch(url, {headers: {'Access-Token': token}, redirect: 'error', signal: AbortSignal.timeout(10_000), cache: 'no-store'});
  if (!response.ok) throw new Error('Discovery API HTTP ' + response.status);
  const result = responseSchema.safeParse(await response.json());
  if (!result.success) throw new Error('Discovery API menolak permintaan atau mengembalikan format yang belum didukung.');
  return {
    country: 'ID', fetchedAt: new Date().toISOString(),
    hashtags: [...new Set(result.data.data.list.map(item => item.hashtag_name))],
  };
}
