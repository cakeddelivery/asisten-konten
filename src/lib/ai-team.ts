// The AI team shown in the dashboard. Each member has a portrait made with Gemini by the super admin: realistic
// Indonesian faces, three women (two wearing a hijab, one without) and three men.
export const aiTeam = [
  { name: 'Raka', role: 'Riset & ide', look: 'an Indonesian man in his early thirties, short neat black hair, light stubble, olive overshirt over a white t-shirt' },
  { name: 'Sari', role: 'Naskah & caption', look: 'an Indonesian woman in her late twenties wearing a neat dusty-pink hijab, soft smile, white blouse' },
  { name: 'Bima', role: 'Prompt video', look: 'an Indonesian man in his mid twenties, slightly wavy black hair, round thin-framed glasses, black crew-neck t-shirt' },
  { name: 'Dewi', role: 'Produksi Flow', look: 'an Indonesian woman in her early thirties without a hijab, shoulder-length straight black hair, light denim shirt' },
  { name: 'Joko', role: 'Editing', look: 'an Indonesian man in his early forties, short hair with a few grey strands, warm smile, brown batik shirt' },
  { name: 'Laras', role: 'Jadwal & posting', look: 'an Indonesian woman in her mid twenties wearing a beige hijab, cheerful expression, cream knit cardigan' },
] as const;
export type AiTeamName = typeof aiTeam[number]['name'];
export const isTeamName = (value: string): value is AiTeamName => aiTeam.some(member => member.name === value);

export function teamPortraitPrompt(look: string) {
  return [
    `Photorealistic professional headshot photograph of ${look}.`,
    'A real Indonesian person with natural Southeast Asian features and natural skin texture, not a model-perfect face, not an illustration.',
    'Friendly and confident, looking at the camera, head and shoulders, soft studio light, plain warm off-white background with a very subtle orange tint.',
    'Exactly one person. No text, no watermark, no logo, no frame.',
  ].join(' ');
}
