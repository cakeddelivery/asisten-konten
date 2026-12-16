import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createWorker } from '../connector/connector-worker.mjs';

// Claim guard (Kritis 1, PR #59): a claim answer that is not a valid job or the server's exact empty shape must
// never pick a profile, render, post, or draw — and claims back off instead of hammering the server every poll.
// The server here is a mock fetch, so old-server and broken answers can be replayed exactly.
const ORIGIN = 'https://asko.example';
const JOB_ID = '11111111-1111-4111-8111-111111111111';
const DRAFT_ID = '22222222-2222-4222-8222-222222222222';
const PICTURE_ID = '33333333-3333-4333-8333-333333333333';
const POST_ID = '44444444-4444-4444-8444-444444444444';

// The render job as src/app/api/connector/jobs/route.ts sends it: the stored job plus brief and credits.
const validJob = () => ({ id: JOB_ID, draftId: DRAFT_ID, duration: 8, resolution: '720p', state: 'claimed',
  profileIds: ['sesi-a'], brief: { title: 'Gamis Jasmine' }, credits: 24 });

type Handler = (body: Record<string, unknown>, url: string) => Response | Promise<Response>;

function harness(t: TestContext, handler: Handler, options: Record<string, unknown> = {}) {
  const counters = { pick: 0, render: 0, post: 0, draw: 0, claims: [] as string[], actions: [] as string[],
    bodies: [] as Record<string, unknown>[] };
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    assert.ok(url.startsWith(ORIGIN), 'the worker must only call the configured server, got ' + url);
    if (url.endsWith('/api/connector/deliver')) return Response.json({ id: 'post-1' }, { status: 202 });
    if (url.includes('/api/connector/post-video')) return new Response(new Uint8Array([1, 2, 3]));
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    counters.actions.push(String(body.action));
    counters.bodies.push(body);
    if (String(body.action).startsWith('claim')) counters.claims.push(String(body.action));
    return handler(body, url);
  }) as unknown as typeof fetch);
  const worker = createWorker({
    claimBackoffMs: 60_000,
    pickProfile: () => { counters.pick++; return { id: 'sesi-a', credits: 50 }; },
    render: async () => { counters.render++; return [{ bytes: new Uint8Array([1, 2, 3]), duration: 4 }]; },
    postAccounts: () => ['toko'],
    postVideo: async () => { counters.post++; return {}; },
    drawCharacter: async () => { counters.draw++; return { bytes: new Uint8Array([1]) }; },
    ...options,
  });
  worker.configure(ORIGIN, 'test-password');
  return { worker, counters };
}

const noWork = (counters: { pick: number; render: number; post: number; draw: number }) =>
  assert.deepEqual([counters.pick, counters.render, counters.post, counters.draw], [0, 0, 0, 0],
    'no profile picked, nothing rendered, posted, or drawn');

test('new connector against an old server: 400 invalid_action three ticks, zero renders, one claim sent', async t => {
  // The old server does not know the slot fields on the render claim and rejects it; posting is not configured
  // here, but a character draw is, and it must not be reached either.
  const { worker, counters } = harness(t, body => body.action === 'claim'
    ? Response.json({ code: 'invalid_action' }, { status: 400 })
    : Response.json({ code: 'no_job' }), { postAccounts: undefined });
  const first = await worker.tick();
  assert.equal(first.outcome, 'claim_error');
  assert.equal(first.error, 'claim_invalid_action');
  assert.equal(first.status, 400);
  assert.ok(first.retryAt > Date.now(), 'backoff is armed');
  assert.equal(worker.state.claimBackoffUntil, first.retryAt);
  assert.equal(worker.state.lastError, 'claim_invalid_action');
  for (const tick of [await worker.tick(), await worker.tick()]) {
    assert.equal(tick.outcome, 'claim_backoff', 'a manual tick inside backoff says so instead of claiming');
    assert.equal(tick.error, 'claim_invalid_action');
    assert.equal(tick.retryAt, first.retryAt);
  }
  assert.deepEqual(counters.claims, ['claim'], 'the server was asked once, not once per tick');
  assert.deepEqual(counters.actions, ['claim'], 'no other call was made while backing off');
  noWork(counters);
});

test('broken JSON, a 500, a timeout, and an unreachable server never become a job', async t => {
  const answers: [string, Handler, string][] = [
    ['broken JSON', () => new Response('not json{{', { status: 200, headers: { 'content-type': 'application/json' } }), 'claim_invalid_response'],
    ['a JSON array', () => Response.json([{ id: JOB_ID }]), 'claim_invalid_response'],
    ['a 500', () => new Response('boom', { status: 500 }), 'claim_http_500'],
    ['a 401', () => Response.json({ code: 'unauthorized' }, { status: 401 }), 'claim_unauthorized'],
    ['a timeout', () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }, 'claim_timeout'],
    ['unreachable', () => { throw new TypeError('fetch failed'); }, 'claim_unreachable'],
  ];
  for (const [name, answer, code] of answers) {
    await t.test(name, async sub => {
      const { worker, counters } = harness(sub, body => body.action === 'claim' ? answer(body, '') : Response.json({ code: 'no_job' }),
        { postAccounts: undefined });
      const outcome = await worker.tick();
      assert.equal(outcome.outcome, 'claim_error');
      assert.equal(outcome.error, code);
      assert.equal((await worker.tick()).outcome, 'claim_backoff');
      assert.deepEqual(counters.claims, ['claim'], 'one claim, then backoff');
      noWork(counters);
    });
  }
});

test('a 2xx answer that is not a valid render job or the exact empty shape never renders', async t => {
  const invalid: [string, unknown, string][] = [
    ['an error code on 2xx', { code: 'invalid_action' }, 'claim_invalid_action'],
    ['no_job with a job id attached', { code: 'no_job', id: JOB_ID }, 'claim_invalid_empty'],
    ['no_job with a malformed waiting code', { code: 'no_job', waiting: 'Not A Code!' }, 'claim_invalid_empty'],
    ['a job without a brief', { ...validJob(), brief: undefined }, 'claim_invalid_job'],
    ['a job with a null brief', { ...validJob(), brief: null }, 'claim_invalid_job'],
    ['a job without an id', { ...validJob(), id: undefined }, 'claim_invalid_job'],
    ['a job with a non-UUID id', { ...validJob(), id: 'job-1' }, 'claim_invalid_job'],
    ['a job without a draftId', { ...validJob(), draftId: undefined }, 'claim_invalid_job'],
    ['a job with a string duration', { ...validJob(), duration: '8' }, 'claim_invalid_job'],
    ['a job with a zero duration', { ...validJob(), duration: 0 }, 'claim_invalid_job'],
    ['a job with an unknown resolution', { ...validJob(), resolution: '1080p' }, 'claim_invalid_job'],
    ['a job that is not claimed', { ...validJob(), state: 'done' }, 'claim_invalid_job'],
    ['an empty object', {}, 'claim_invalid_job'],
  ];
  for (const [name, answer, code] of invalid) {
    await t.test(name, async sub => {
      const { worker, counters } = harness(sub, body => body.action === 'claim'
        ? Response.json(answer) : Response.json({ code: 'no_job' }), { postAccounts: undefined });
      const outcome = await worker.tick();
      assert.equal(outcome.outcome, 'claim_error');
      assert.equal(outcome.error, code);
      noWork(counters);
    });
  }
});

test('a valid render job still renders and delivers', async t => {
  const { worker, counters } = harness(t, body => {
    if (body.action === 'claim_post') return Response.json({ code: 'no_job' });
    if (body.action === 'claim') return Response.json(validJob());
    if (body.action === 'get_brief') return Response.json({ ...validJob() });
    return Response.json({ ok: true });
  });
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'delivered');
  assert.equal(outcome.id, JOB_ID);
  assert.deepEqual([counters.pick, counters.render], [1, 1]);
  const claim = counters.bodies.find(body => body.action === 'claim');
  assert.deepEqual(claim?.capabilities, { accountSlots: 1 }, 'the claim still declares the slot capability');
  assert.equal(worker.state.claimBackoffUntil, 0);
  assert.equal(worker.state.lastError, null);
});

test('the legitimate empty shapes stay idle, and a waiting character picture is still drawn', async t => {
  const drawn = harness(t, body => {
    if (body.action === 'claim') return Response.json({ code: 'no_job', waiting: 'no_active_flow_slot' });
    if (body.action === 'claim_character') return Response.json({ id: PICTURE_ID, prompt: 'Perempuan berhijab hitam' });
    if (body.action === 'finish_character') return Response.json({ id: PICTURE_ID });
    return Response.json({ ok: true });
  }, { postAccounts: undefined });
  const outcome = await drawn.worker.tick();
  assert.equal(outcome.outcome, 'character');
  assert.equal(outcome.id, PICTURE_ID);
  assert.deepEqual([drawn.counters.draw, drawn.counters.render, drawn.counters.pick], [1, 0, 0]);

  const idle = harness(t, () => Response.json({ code: 'no_job' }), { postAccounts: undefined });
  assert.equal((await idle.worker.tick()).outcome, 'idle', 'plain no_job everywhere is idle, not an error');
  assert.equal(idle.worker.state.claimBackoffUntil, 0, 'an empty queue never arms backoff');
  noWork(idle.counters);
});

test('post and character claims are guarded the same way', async t => {
  // A rejected post claim: nothing is posted, and the render claim is not attempted behind it.
  const post = harness(t, body => body.action === 'claim_post'
    ? Response.json({ code: 'invalid_action' }, { status: 400 })
    : Response.json(validJob()));
  const refused = await post.worker.tick();
  assert.equal(refused.outcome, 'claim_error');
  assert.equal(refused.error, 'claim_invalid_action');
  assert.equal((await post.worker.tick()).outcome, 'claim_backoff');
  assert.deepEqual(post.counters.claims, ['claim_post']);
  noWork(post.counters);

  // A post job without the caption/username the poster needs is not posted.
  const malformed = harness(t, body => body.action === 'claim_post'
    ? Response.json({ id: POST_ID, draftId: DRAFT_ID })
    : Response.json({ code: 'no_job' }));
  assert.equal((await malformed.worker.tick()).error, 'claim_invalid_job');
  noWork(malformed.counters);

  // A valid post job still posts.
  const posted = harness(t, body => {
    if (body.action === 'claim_post') return Response.json({ id: POST_ID, draftId: DRAFT_ID, username: 'toko',
      caption: 'Gamis Jasmine #fashion', cover: false, due: Date.now(), duration: 8 });
    return Response.json({ ok: true });
  });
  assert.equal((await posted.worker.tick()).outcome, 'posted');
  assert.equal(posted.counters.post, 1);

  // A failed character claim draws nothing and backs off.
  const character = harness(t, body => body.action === 'claim_character'
    ? new Response('boom', { status: 500 })
    : Response.json({ code: 'no_job' }), { postAccounts: undefined });
  const failed = await character.worker.tick();
  assert.equal(failed.outcome, 'claim_error');
  assert.equal(failed.error, 'claim_http_500');
  assert.equal((await character.worker.tick()).outcome, 'claim_backoff');
  assert.deepEqual(character.counters.claims, ['claim', 'claim_character']);
  noWork(character.counters);
});

test('claims resume after the backoff expires, and a valid answer resets it', async t => {
  let rejecting = true;
  const { worker, counters } = harness(t, body => {
    if (body.action === 'claim' && rejecting) return Response.json({ code: 'invalid_action' }, { status: 400 });
    if (body.action === 'claim') return Response.json(validJob());
    if (body.action === 'get_brief') return Response.json({ ...validJob() });
    return Response.json({ ok: true });
  }, { postAccounts: undefined, claimBackoffMs: 30 });
  assert.equal((await worker.tick()).outcome, 'claim_error');
  assert.equal((await worker.tick()).outcome, 'claim_backoff', 'still inside the backoff window');
  rejecting = false;
  await new Promise(resolve => setTimeout(resolve, 60));
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'delivered', 'the same worker renders once the server accepts its claim again');
  assert.equal(counters.render, 1);
  assert.equal(worker.state.claimBackoffUntil, 0);
});

test('a Retry-After from the server lengthens the backoff', async t => {
  const { worker, counters } = harness(t, body => body.action === 'claim'
    ? Response.json({ code: 'rate_limited' }, { status: 429, headers: { 'retry-after': '120' } })
    : Response.json({ code: 'no_job' }), { postAccounts: undefined, claimBackoffMs: 1_000 });
  const outcome = await worker.tick();
  assert.equal(outcome.error, 'claim_rate_limited');
  assert.ok(outcome.retryAt > Date.now() + 100_000, 'the server asked for two minutes, not the one-second base');
  noWork(counters);
});

test('non-claim actions still read their error body: get_brief draft_not_scheduled fails the job, no render', async t => {
  const { worker, counters } = harness(t, body => {
    if (body.action === 'claim') return Response.json(validJob());
    if (body.action === 'get_brief') return Response.json({ code: 'draft_not_scheduled' }, { status: 409 });
    return Response.json({ ok: true });
  }, { postAccounts: undefined });
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'error');
  assert.equal(outcome.error, 'draft_not_scheduled');
  assert.equal(counters.render, 0);
  const fail = counters.bodies.find(body => body.action === 'fail');
  assert.deepEqual([fail?.id, fail?.code], [JOB_ID, 'draft_not_scheduled'], 'the failure is still reported to the server');
});

// --- Lease verified before spend + wait attestation (review PR #59, Tinggi 1/2) ---

test('get_brief non-2xx or invalid: no render/post/draw, job released by expiry, claims back off', async t => {
  const answers: [string, Handler, string][] = [
    ['404 draft_not_found', () => Response.json({ code: 'draft_not_found' }, { status: 404 }), 'lease_get_brief_draft_not_found'],
    ['500', () => new Response('boom', { status: 500 }), 'lease_get_brief_http_500'],
    ['broken JSON on 200', () => new Response('not json{{', { status: 200 }), 'lease_get_brief_http_200'],
    ['brief for another job', () => Response.json({ ...validJob(), id: DRAFT_ID }), 'lease_get_brief_http_200'],
    ['null brief', () => Response.json({ ...validJob(), brief: null }), 'lease_get_brief_http_200'],
    ['timeout', () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }, 'lease_get_brief_timeout'],
  ];
  for (const [name, answer, code] of answers) {
    await t.test(name, async sub => {
      const { worker, counters } = harness(sub, body => {
        if (body.action === 'claim_post') return Response.json({ code: 'no_job' });
        if (body.action === 'claim') return Response.json(validJob());
        if (body.action === 'get_brief') return answer(body, '');
        return Response.json({ ok: true });
      });
      const outcome = await worker.tick();
      assert.equal(outcome.outcome, 'lease_unverified');
      assert.equal(outcome.error, code);
      assert.equal(outcome.id, JOB_ID);
      assert.ok((outcome as { retryAt?: number }).retryAt! > Date.now(), 'backoff is armed');
      assert.deepEqual([counters.render, counters.post, counters.draw], [0, 0, 0],
        'nothing rendered, posted, or drawn without a verified lease');
      assert.ok(!counters.actions.includes('fail') && !counters.actions.includes('wait'),
        'the job is neither failed nor parked: its claim expires and it can be claimed again');
      assert.equal((await worker.tick()).outcome, 'claim_backoff', 'no new claim while backing off');
      assert.deepEqual(counters.claims, ['claim_post', 'claim'], 'the server was not asked again');
    });
  }
});

test('heartbeat not confirmed: no render even with a valid brief', async t => {
  const answers: [string, Handler, string][] = [
    ['500', () => new Response('boom', { status: 500 }), 'lease_heartbeat_http_500'],
    ['ok:false (lease lost)', () => Response.json({ ok: false }), 'lease_heartbeat_http_200'],
    ['broken JSON', () => new Response('not json{{', { status: 200 }), 'lease_heartbeat_http_200'],
    ['unreachable', () => { throw new TypeError('fetch failed'); }, 'lease_heartbeat_unreachable'],
  ];
  for (const [name, answer, code] of answers) {
    await t.test(name, async sub => {
      const { worker, counters } = harness(sub, body => {
        if (body.action === 'claim') return Response.json(validJob());
        if (body.action === 'get_brief') return Response.json({ ...validJob() });
        if (body.action === 'heartbeat') return answer(body, '');
        return Response.json({ code: 'no_job' });
      }, { postAccounts: undefined });
      const outcome = await worker.tick();
      assert.equal(outcome.outcome, 'lease_unverified');
      assert.equal(outcome.error, code);
      assert.equal(counters.render, 0, 'rendering without a confirmed running lease could charge twice');
      assert.ok(!counters.actions.includes('fail'), 'not failed: the claim expires instead');
      assert.equal((await worker.tick()).outcome, 'claim_backoff');
    });
  }
});

test('wait parks only with an explicit charged:0 attestation, forwarded to the server', async t => {
  const waitError = Object.assign(new Error('active_flow_slot_insufficient'),
    { fail: true, wait: true, charged: 0 });
  const { worker, counters } = harness(t, body => {
    if (body.action === 'claim') return Response.json(validJob());
    if (body.action === 'get_brief') return Response.json({ ...validJob() });
    if (body.action === 'wait') return Response.json({ ok: true });
    return Response.json({ code: 'no_job' });
  }, { postAccounts: undefined, pickProfile: () => { throw waitError; } });
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'waiting');
  assert.equal(counters.render, 0);
  const wait = counters.bodies.find(body => body.action === 'wait');
  assert.deepEqual([wait?.id, wait?.code, wait?.charged], [JOB_ID, 'active_flow_slot_insufficient', 0],
    'the attestation travels with the wait');
});

test('wait with billing charged, or without attestation, never parks: terminal fail, billing forwarded', async t => {
  const cases: [string, Record<string, unknown>][] = [
    ['billing charged 24', { billing: { charged: 24, scenes: [] } }],
    ['charged 24 without billing object', { charged: 24 }],
    ['no attestation at all', {}],
    ['billing with unknown charge', { billing: { estimated: 24 } }],
  ];
  for (const [name, extra] of cases) {
    await t.test(name, async sub => {
      const waitError = Object.assign(new Error('active_flow_slot_not_ready'),
        { fail: true, wait: true, ...extra });
      const { worker, counters } = harness(sub, body => {
        if (body.action === 'claim') return Response.json(validJob());
        if (body.action === 'get_brief') return Response.json({ ...validJob() });
        return Response.json({ ok: true });
      }, { postAccounts: undefined, pickProfile: () => { throw waitError; } });
      const outcome = await worker.tick();
      assert.equal(outcome.outcome, 'error', name);
      assert.equal(outcome.error, 'render_interrupted', name + ': terminal, never parked to render again');
      assert.ok(!counters.actions.includes('wait'), name + ': no wait was sent');
      const fail = counters.bodies.find(body => body.action === 'fail');
      assert.equal(fail?.code, 'render_interrupted');
      if (name.startsWith('billing charged') || name.startsWith('charged'))
        assert.equal((fail?.billing as { charged?: number })?.charged, 24, 'the charge is recorded');
      if (name.startsWith('billing with'))
        assert.deepEqual(fail?.billing, { estimated: 24 }, 'the billing is forwarded as-is');
    });
  }
});

test('an older server rejecting wait attestation fields still parks a charged:0 job; unconfirmed park backs off', async t => {
  const waitError = Object.assign(new Error('active_flow_slot_not_ready'),
    { fail: true, wait: true, charged: 0 });
  const legacy = harness(t, body => {
    if (body.action === 'claim') return Response.json(validJob());
    if (body.action === 'get_brief') return Response.json({ ...validJob() });
    if (body.action === 'wait') return 'charged' in body
      ? Response.json({ code: 'invalid_action' }, { status: 400 })
      : Response.json({ ok: true });
    return Response.json({ code: 'no_job' });
  }, { postAccounts: undefined, pickProfile: () => { throw waitError; } });
  assert.equal((await legacy.worker.tick()).outcome, 'waiting');
  assert.equal(legacy.counters.bodies.filter(body => body.action === 'wait').length, 2,
    'attested shape first, legacy shape only because charged:0 is attested');

  const refused = harness(t, body => {
    if (body.action === 'claim') return Response.json(validJob());
    if (body.action === 'get_brief') return Response.json({ ...validJob() });
    if (body.action === 'wait') return Response.json({ ok: false });
    return Response.json({ code: 'no_job' });
  }, { postAccounts: undefined, pickProfile: () => { throw waitError; } });
  const outcome = await refused.worker.tick();
  assert.deepEqual([outcome.outcome, outcome.error], ['error', 'wait_not_confirmed'],
    'an unconfirmed park is not reported as waiting');
  assert.ok((outcome as { retryAt?: number }).retryAt! > Date.now(), 'and claims back off');
});
