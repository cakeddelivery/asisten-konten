import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRenderer } from '../connector/flow-renderer.mjs';

const brief = { title: 'Sewa Playbox PS3', goal: 'Menawarkan sewa', audience: 'Gamers Lamongan', tone: 'Santai', persona: 'SERVICE', restrictions: '', cta: 'WhatsApp' };
const job = { id: 'abcdef12-2222-4333-8444-222222222222', duration: 20, resolution: '360p', brief };
const profile = { id: 'sesi-a', cdpPort: 9333 };
const header = (mark: number) => Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftyp', 'ascii'), Buffer.from([mark, 0, 0, 0])]);

// A fake pilot whose flow_generate answers from a script: each call is answered in turn, so a retry gets a
// different reply than the first attempt.
function fakePilot(t: { after: (fn: () => void) => void }, generateReplies: unknown[], waitReplies: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let generate = 0, wait = 0;
  const connect = async () => ({
    callTool: async ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
      calls.push({ name, args });
      const reply = name === 'flow_status' ? { flow: { signedIn: true, inProject: true, credits_remaining: 50 } }
        : name === 'flow_generate' ? generateReplies[generate++]
        : name === 'flow_wait' ? waitReplies[wait++] : {};
      return { isError: false, content: [{ type: 'text', text: JSON.stringify(reply) }] };
    },
    close: async () => {},
  });
  return { calls, dir, connect };
}

test('a scene refused on policy grounds is retried once in calmer wording, and the finished scenes are kept', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-policy-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, mark: number) => { const path = join(dir, name); writeFileSync(path, header(mark)); return path; };
  const pilot = fakePilot(t,
    [{ jobs: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }] }, { jobs: [{ id: 'b1' }] }],
    [{ finished: true, jobs: [
      { id: 'a1', status: 'failed', error: 'This generation might violate our policies', files: [], credits: 0 },
      { id: 'a2', status: 'done', files: [file('s2.mp4', 2)], credits: 8 },
      { id: 'a3', status: 'done', files: [file('s3.mp4', 3)], credits: 8 },
    ] }, { finished: true, jobs: [{ id: 'b1', status: 'done', files: [file('s1.mp4', 1)], credits: 4 }] }]);
  const renderer = createRenderer({ output: pilot.dir, connect: pilot.connect });
  const rendered = await renderer.render(job, profile);

  const generates = pilot.calls.filter(call => call.name === 'flow_generate');
  assert.equal(generates.length, 2, 'only the refused scene is generated again');
  assert.equal((generates[1].args.scenes as unknown[]).length, 1, 'the retry holds one scene');
  assert.ok(!/sound hits first|visible pores|slap/.test(String((generates[1].args.scenes as { prompt: string }[])[0].prompt)), 'the retried prompt is calmer');
  assert.deepEqual(rendered.clips.map(clip => clip.bytes[8]), [1, 2, 3], 'clips are in story order, first one retried');
  assert.equal(rendered.credits, 20, 'every clip Flow finished is paid for: 8 + 8 kept, 4 retried');
  assert.equal((rendered.billing as { scenes: { retried?: boolean }[] }).scenes[0].retried, true);
});

test('when the retry is refused again the job fails with flow_policy_refused and still reports what was spent', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-policy-twice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 's2.mp4'); writeFileSync(path, header(2));
  const pilot = fakePilot(t,
    [{ jobs: [{ id: 'a1' }, { id: 'a2' }] }, { jobs: [{ id: 'b1' }] }],
    [{ finished: true, jobs: [
      { id: 'a1', status: 'failed', error: 'This generation might violate our policies', files: [], credits: 0 },
      { id: 'a2', status: 'done', files: [path], credits: 8 },
    ] }, { finished: true, jobs: [{ id: 'b1', status: 'failed', error: 'This generation might violate our policies', files: [], credits: 0 }] }]);
  const renderer = createRenderer({ output: pilot.dir, connect: pilot.connect });
  // 15 s is told in two clips: the first is refused both times, the second is finished and paid for.
  const error = await renderer.render({ ...job, duration: 15 }, profile).catch(e => e);
  assert.equal(error.fail, true, 'the job fails rather than delivering half a video');
  assert.equal(error.message, 'flow_policy_refused', 'a second refusal is reported as a policy refusal');
  assert.equal(error.billing.charged, 8, 'the credits Flow took for the scene it finished are reported');
});