// Character prompts for Gemini, shared by the server and the browser so every account gets the same results.
export type Gender = 'female' | 'male';
export const cleanLook = (value: string) => value.replace(/[\u0000-\u001f`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);

// What Gemini is asked, kept here so the prompts are the same for every account.
export function portraitPrompt(gender: Gender, description: string) {
  const who = gender === 'male' ? 'an Indonesian man' : 'an Indonesian woman';
  return [
    `Photorealistic portrait photograph of ${who}: ${description}.`,
    'A real person with natural Indonesian / Southeast Asian features and natural skin texture, not a model-perfect face, not an illustration.',
    'Upper body, facing the camera, relaxed natural expression, soft daylight, plain light warm-grey background, sharp focus, 85mm lens look.',
    'Exactly one person. No text, no watermark, no logo, no frame.',
  ].join(' ');
}
export const lookPrompt = [
  'Describe the person in this photo for a video director, so the same person can be recreated in every scene of an AI video.',
  'Write ONE paragraph in English, 45 to 80 words: apparent age range, skin tone, face shape, eyes and eyebrows, hair (or the hijab colour and style),',
  'any distinctive features, and the clothing. Describe only what is visible. Do not name or guess who the person is. No lists, no quotes.',
].join(' ');

// A background photo, read as the place where a video is filmed (used in the "Location" of every scene).
export const settingPrompt = [
  'Describe the place in this photo as the setting of a short vertical video, so it can be recreated in every scene.',
  'Write ONE paragraph in English, 30 to 60 words: what kind of place it is, the light, the main colours and materials,',
  'the key objects, and the mood. Describe only what is visible. Leave out any people, text, or logos. No lists, no quotes.',
].join(' ');
