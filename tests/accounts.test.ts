import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  USER_COOKIE, accountFromSession, createUserSession, effectivePlan, getAccount, normalizeWhatsapp, parseUserSession,
  profileComplete, saveIdentity, setAccountPlan, setAccountStatus, signInWithGoogle, signInWithPassword, suggestUsername, validPassword, validUsername,
} from '../src/lib/accounts';
import { authorizedHeaders, currentAccount } from '../src/lib/private-access';
import { POST as login } from '../src/app/api/auth/login/route';
import { GET as users, PATCH as changeUser } from '../src/app/api/admin/users/route';
import { GET as ledger, POST as addLedger } from '../src/app/api/admin/ledger/route';
import { GET as readWorkspace, PUT as writeWorkspace } from '../src/app/dashboard/workspace-data/route';
import { initialWorkspace } from '../src/lib/workspace-data';

const origin = 'https://asiko.example';
function env(t: { after: (fn: () => void) => void }) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_PRIVATE_PASSWORD: 'p'.repeat(40), ASKO_STORAGE_KEY: '2'.repeat(64),
    ASKO_DB_PATH: join(mkdtempSync(join(tmpdir(), 'asiko-accounts-')), 'db.sqlite'), ASIKO_SUPER_ADMIN_EMAILS: 'Boss@Example.com' });
}
const cookieFor = (account: { id: string; sessionVersion: number }) => `${USER_COOKIE}=${createUserSession(account)}`;

test('identity rules: WhatsApp numbers, usernames and alphanumeric passwords', () => {
  assert.equal(normalizeWhatsapp('0812-3456-7890'), '6281234567890');
  assert.equal(normalizeWhatsapp('+62 812 3456 7890'), '6281234567890');
  assert.equal(normalizeWhatsapp('12345'), undefined);
  assert.equal(validUsername('edy.katif'), true);
  assert.equal(validUsername('Edy'), false, 'lower case only');
  assert.equal(validUsername('a..b'), false);
  assert.equal(validPassword('abcdefgh'), false, 'needs a digit');
  assert.equal(validPassword('12345678'), false, 'needs a letter');
  assert.equal(validPassword('abcd1234'), true);
  assert.equal(validPassword('abc123'), false, 'at least 8');
  assert.equal(suggestUsername('Edy.Katif+promo@gmail.com', () => false), 'edy.katifpromo');
  assert.equal(suggestUsername('budi@example.com', name => name === 'budi'), 'budi2');
});

test('Google sign-up, identity form, then username + password sign-in', async t => {
  env(t);
  const { account, created } = signInWithGoogle({ sub: 'g-1', email: 'Budi@Example.com', name: 'Budi Santoso' });
  assert.equal(created, true);
  assert.equal(account.email, 'budi@example.com');
  assert.equal(account.role, 'user');
  assert.equal(profileComplete(account), false, 'a new account must fill in the identity form');
  assert.equal(saveIdentity(account.id, { fullName: 'Budi Santoso', whatsapp: '0812 3456 7890', username: 'budi', password: 'short' }), 'password');
  assert.equal(saveIdentity(account.id, { fullName: 'Budi Santoso', whatsapp: '0812 3456 7890', username: 'budi', password: 'rahasia123' }), undefined);
  const saved = getAccount(account.id)!;
  assert.equal(profileComplete(saved), true);
  assert.equal(saved.whatsapp, '6281234567890');
  assert.equal(signInWithPassword('budi', 'salah1234'), undefined);
  assert.equal(signInWithPassword('BUDI', 'rahasia123')?.id, account.id, 'username is not case sensitive');
  assert.equal(signInWithPassword('budi@example.com', 'rahasia123')?.id, account.id, 'email works too');
  const response = await login(new Request(origin + '/api/auth/login', { method: 'POST', headers: { origin },
    body: new URLSearchParams({ username: 'budi', password: 'rahasia123', next: '/dashboard/content' }) }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), origin + '/dashboard/content');
  assert.match(response.headers.get('set-cookie') ?? '', new RegExp('^' + USER_COOKIE + '='));
  // The same Google account signs in again without creating a second account.
  assert.equal(signInWithGoogle({ sub: 'g-1', email: 'budi@example.com' }).created, false);
});

test('sessions end when the account is suspended or the password changes', t => {
  env(t);
  const { account } = signInWithGoogle({ sub: 'g-2', email: 'sari@example.com', name: 'Sari' });
  saveIdentity(account.id, { fullName: 'Sari Dewi', whatsapp: '081298765432', username: 'sari', password: 'sandi1234' });
  const fresh = getAccount(account.id)!;
  const value = createUserSession(fresh)!;
  assert.ok(parseUserSession(value));
  assert.equal(accountFromSession(value)?.id, account.id);
  assert.equal(parseUserSession(value.slice(0, -2) + 'xx'), undefined, 'a forged signature is refused');
  assert.equal(authorizedHeaders(new Headers({ cookie: `${USER_COOKIE}=${value}` })), false, 'an ordinary account has no production access');
  setAccountStatus(account.id, 'suspended');
  assert.equal(accountFromSession(value), undefined, 'suspended accounts are signed out');
  setAccountStatus(account.id, 'active');
  const again = createUserSession(getAccount(account.id)!)!;
  saveIdentity(account.id, { fullName: 'Sari Dewi', whatsapp: '081298765432', username: 'sari', password: 'baru12345' });
  assert.equal(accountFromSession(again), undefined, 'a new password signs out other browsers');
});

test('super admin comes only from the configured emails, has Business and production access', t => {
  env(t);
  const { account } = signInWithGoogle({ sub: 'g-3', email: 'boss@example.com', name: 'Boss' });
  assert.equal(account.role, 'super_admin');
  assert.equal(effectivePlan(account), 'BUSINESS');
  saveIdentity(account.id, { fullName: 'Boss Asiko', whatsapp: '081211112222', username: 'boss', password: 'boss12345' });
  const headers = new Headers({ cookie: cookieFor(getAccount(account.id)!) });
  assert.equal(currentAccount(headers)?.role, 'super_admin');
  assert.equal(authorizedHeaders(headers), true);
  assert.equal(setAccountPlan(account.id, 'FREE', 'free', null), false, 'a super admin plan cannot be changed');
});

test('plans given for a while fall back to Free afterwards', () => {
  assert.equal(effectivePlan({ role: 'user', plan: 'PRO', planUntil: Date.now() + 1000 }), 'PRO');
  assert.equal(effectivePlan({ role: 'user', plan: 'PRO', planUntil: Date.now() - 1000 }), 'FREE');
  assert.equal(effectivePlan({ role: 'user', plan: 'BASIC', planUntil: null }), 'BASIC');
});

test('admin: give a free plan, record a payment (booked in Laporan), and ordinary accounts are refused', async t => {
  env(t);
  const boss = signInWithGoogle({ sub: 'g-4', email: 'boss@example.com' }).account;
  const user = signInWithGoogle({ sub: 'g-5', email: 'tono@example.com', name: 'Tono' }).account;
  saveIdentity(user.id, { fullName: 'Tono', whatsapp: '081233334444', username: 'tono', password: 'tono12345' });
  const adminHeaders = { cookie: cookieFor(getAccount(boss.id)!), origin, 'content-type': 'application/json' };
  const userHeaders = { cookie: cookieFor(getAccount(user.id)!), origin, 'content-type': 'application/json' };
  assert.equal((await users(new Request(origin + '/api/admin/users', { headers: userHeaders }))).status, 403);
  const list = await (await users(new Request(origin + '/api/admin/users', { headers: adminHeaders }))).json();
  assert.equal(list.length, 2);
  const patch = (body: object) => changeUser(new Request(origin + '/api/admin/users', { method: 'PATCH', headers: adminHeaders, body: JSON.stringify(body) }));
  assert.equal((await patch({ id: user.id, action: 'gift', plan: 'PRO', months: 3 })).status, 200);
  assert.equal(getAccount(user.id)!.planSource, 'gift');
  assert.equal(effectivePlan(getAccount(user.id)!), 'PRO');
  assert.equal((await patch({ id: user.id, action: 'payment', plan: 'BASIC', months: 2 })).status, 200);
  assert.equal(getAccount(user.id)!.plan, 'BASIC');
  const report = await (await ledger(new Request(origin + '/api/admin/ledger', { headers: adminHeaders }))).json();
  assert.equal(report.entries.length, 1);
  assert.equal(report.entries[0].amount, 198000, 'two months of Basic');
  assert.equal(report.subscribers.BASIC.paid, 1);
  const bad = await addLedger(new Request(origin + '/api/admin/ledger', { method: 'POST', headers: adminHeaders, body: JSON.stringify({ day: '2026-11-01', kind: 'expense', category: 'Server & VPS', amount: -5 }) }));
  assert.equal(bad.status, 422);
  const ok = await addLedger(new Request(origin + '/api/admin/ledger', { method: 'POST', headers: adminHeaders, body: JSON.stringify({ day: '2026-11-01', kind: 'expense', category: 'Server & VPS', amount: 150000, note: 'VPS' }) }));
  assert.equal(ok.status, 200);
});

test('each account has its own workspace, and the Free quota is enforced on save', async t => {
  env(t);
  const make = (sub: string, email: string, username: string) => {
    const { account } = signInWithGoogle({ sub, email });
    saveIdentity(account.id, { fullName: username + ' nama', whatsapp: '081255556666', username, password: 'kunci1234' });
    return { cookie: cookieFor(getAccount(account.id)!), origin, 'content-type': 'application/json' };
  };
  const a = make('g-6', 'a@example.com', 'akun.a'), b = make('g-7', 'b@example.com', 'akun.b');
  const draft = (n: number) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, caption: 'Caption', brief: { title: 'Produk ' + n, persona: 'SELLER', goal: 'Tujuan',
    audience: 'Pembeli', tone: 'Santai', duration: '10', restrictions: 'Tidak ada', cadence: 'Slot', cta: 'Keranjang kuning' } });
  const put = (headers: Record<string, string>, version: number, drafts: object[]) => writeWorkspace(new Request(origin + '/dashboard/workspace-data',
    { method: 'PUT', headers, body: JSON.stringify({ version, data: { ...initialWorkspace, drafts } }) }));
  assert.equal((await put(a, 0, [draft(1)])).status, 200);
  const other = await (await readWorkspace(new Request(origin + '/dashboard/workspace-data', { headers: b }))).json();
  assert.equal(other.data.drafts.length, 0, 'account B does not see account A');
  assert.equal(other.data.profile.name, 'akun.b nama');
  assert.equal((await put(a, 1, [draft(1), draft(2), draft(3)])).status, 200);
  const over = await put(a, 2, [draft(1), draft(2), draft(3), draft(4)]);
  assert.equal(over.status, 422, 'Free allows 3 videos');
  assert.equal((await readWorkspace(new Request(origin + '/dashboard/workspace-data'))).status, 401);
});
