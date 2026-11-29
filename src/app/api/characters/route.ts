import { accountRequest, geminiFailure, reply } from '@/lib/account-request';
import { effectivePlan, type Account } from '@/lib/accounts';
import { addCharacter, cleanLook, deleteCharacter, imageType, listCharacters, lookPrompt, maxImageBytes, portraitPrompt, updateCharacter, type Gender } from '@/lib/characters';
import { openProfileOf } from '@/lib/workspace-store';
import { listCharacterJobs, queueCharacterJob } from '@/lib/character-jobs';
import { GeminiError, browserMode, geminiConnected, geminiImage, geminiText, spaceOf } from '@/lib/gemini';

const unlocked = (account: Account) => ['PRO', 'BUSINESS'].includes(effectivePlan(account));
const errors = {
  image: 'Foto harus PNG, JPG, atau WebP dan paling besar 3 MB.',
  name: 'Isi nama karakter.',
  look: 'Tulis ciri-ciri karakter minimal 20 karakter, atau sambungkan Gemini agar Asiko membacanya dari foto.',
  limit: 'Maksimal 12 karakter. Hapus salah satu dulu.',
} as const;

// Karakter (Pro and Business): GET lists the account's characters. POST adds one, either from a gallery photo
// ({mode:'upload', image: base64}) or made by Gemini from a prompt ({mode:'generate', prompt}). PATCH renames,
// edits the look, or makes it the active character; DELETE ?id= removes it.
export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const space = spaceOf(account);
  const profile = openProfileOf(account);
  // Drawing in Google Flow runs on the owner's PC (the connector), so it is offered to the accounts that run production.
  const flow = account.role === 'super_admin';
  return reply({ unlocked: unlocked(account), gemini: geminiConnected(space), browser: browserMode(space), flow,
    flowJobs: flow ? listCharacterJobs(space, profile) : [], characters: listCharacters(space, profile) });
}

export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  if (!unlocked(account)) return reply({ code: 'plan', message: 'Karakter tetap tersedia di paket Pro dan Business.' }, 403);
  const body = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
  const text = (key: string, max: number) => typeof body?.[key] === 'string' ? (body[key] as string).trim().slice(0, max) : '';
  const gender: Gender = body?.gender === 'male' ? 'male' : 'female';
  const space = spaceOf(account);
  const describe = async (image: Buffer, mimeType: string) => cleanLook((await geminiText(space, { prompt: lookPrompt, images: [{ mimeType, data: image }], temperature: 0.2 })).text);
  try {
    // Google Flow draws the portrait on the owner's PC (0 Flow credits); the character appears when it is done.
    if (body?.mode === 'flow') {
      if (account.role !== 'super_admin') return reply({ code: 'flow_unavailable', message: 'Membuat karakter lewat Google Flow butuh PC dan Asiko Connector pemilik.' }, 403);
      const prompt = text('prompt', 600);
      if (prompt.length < 10) return reply({ code: 'prompt', message: 'Tulis gambaran karakter minimal 10 karakter.' }, 422);
      if (!text('name', 60)) return reply({ code: 'name', message: errors.name }, 422);
      try { queueCharacterJob(space, { profile: openProfileOf(account), name: text('name', 60), gender, description: prompt }); }
      catch (error) { if ((error as { code?: string }).code === 'busy') return reply({ code: 'busy', message: 'Masih ada 3 karakter yang sedang dibuat. Tunggu salah satunya selesai.' }, 429); throw error; }
      return reply({ queued: true, flowJobs: listCharacterJobs(space, openProfileOf(account)) });
    }
    if (body?.mode === 'generate') {
      const prompt = text('prompt', 600);
      if (prompt.length < 10) return reply({ code: 'prompt', message: 'Tulis gambaran karakter minimal 10 karakter.' }, 422);
      if (!geminiConnected(space)) throw new GeminiError('not_connected');
      if (browserMode(space)) return reply({ code: 'browser' }, 409);
      const picture = await geminiImage(space, { prompt: portraitPrompt(gender, prompt), aspectRatio: '3:4' });
      const look = await describe(picture.data, picture.mimeType).catch(() => cleanLook(prompt));
      const saved = addCharacter(space, { profile: openProfileOf(account), name: text('name', 60), gender, look: look.length >= 20 ? look : cleanLook(`${gender === 'male' ? 'Indonesian man' : 'Indonesian woman'}, ${prompt}`), source: 'gemini', prompt, image: picture.data });
      return 'error' in saved ? reply({ code: saved.error, message: errors[saved.error!] }, 422) : reply({ id: saved.id, characters: listCharacters(space, openProfileOf(account)) });
    }
    // A portrait Gemini made in the person's own browser (browser mode), with the look it wrote.
    if (body?.mode === 'generated') {
      const image = Buffer.from(text('image', Math.ceil(maxImageBytes * 1.4)).replace(/^data:[^,]*,/, ''), 'base64');
      const saved = addCharacter(space, { profile: openProfileOf(account), name: text('name', 60), gender, look: text('look', 500) || cleanLook(text('prompt', 600)), source: 'gemini', prompt: text('prompt', 600), image });
      return 'error' in saved ? reply({ code: saved.error, message: errors[saved.error!] }, 422) : reply({ id: saved.id, characters: listCharacters(space, openProfileOf(account)) });
    }
    if (body?.mode !== 'upload') return reply({ code: 'mode' }, 400);
    if (body.consent !== true) return reply({ code: 'consent', message: 'Centang pernyataan izin memakai wajah di foto ini.' }, 422);
    const image = Buffer.from(text('image', Math.ceil(maxImageBytes * 1.4)).replace(/^data:[^,]*,/, ''), 'base64');
    const mimeType = imageType(image);
    if (!mimeType || image.length > maxImageBytes) return reply({ code: 'image', message: errors.image }, 422);
    let look = cleanLook(text('look', 500));
    if (look.length < 20 && geminiConnected(space) && !browserMode(space)) look = await describe(image, mimeType);
    const saved = addCharacter(space, { profile: openProfileOf(account), name: text('name', 60), gender, look, source: 'upload', image });
    return 'error' in saved ? reply({ code: saved.error, message: errors[saved.error!] }, 422) : reply({ id: saved.id, characters: listCharacters(space, openProfileOf(account)) });
  } catch (error) { return geminiFailure(error); }
}

export async function PATCH(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
  if (typeof body?.id !== 'string') return reply({ code: 'id' }, 400);
  const space = spaceOf(account);
  const ok = updateCharacter(space, body.id, {
    name: typeof body.name === 'string' ? body.name : undefined, look: typeof body.look === 'string' ? body.look : undefined,
    gender: body.gender === 'male' || body.gender === 'female' ? body.gender : undefined, active: typeof body.active === 'boolean' ? body.active : undefined,
  });
  return ok ? reply({ characters: listCharacters(space, openProfileOf(account)) }) : reply({ code: 'invalid', message: 'Perubahan belum bisa disimpan. Nama wajib diisi dan ciri-ciri minimal 20 karakter.' }, 422);
}

export async function DELETE(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const space = spaceOf(account);
  const id = new URL(request.url).searchParams.get('id') ?? '';
  return deleteCharacter(space, id) ? reply({ characters: listCharacters(space, openProfileOf(account)) }) : reply({ code: 'not_found' }, 404);
}

