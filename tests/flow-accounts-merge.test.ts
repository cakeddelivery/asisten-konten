import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeScannedAccounts } from '../connector/flow-accounts.mjs';

test('a rescan keeps the balances and refill metadata of accounts that are still signed in', () => {
  const previous = [
    { authUser: 0, account: 'first@example.com', credits: 42, refresh: '11:21 AM', refreshKind: 'daily', problem: 'flow_not_ready' },
    { authUser: 1, account: 'second@example.com', credits: 8, refresh: 'Dec 8 at 3:49 PM', refreshKind: 'date', gate: 'AGE_RESTRICTED' },
    { authUser: 2, account: 'gone@example.com', credits: 99 },
  ];
  const scanned = [
    { authUser: 0, account: 'first@example.com', credits: null },
    { authUser: 1, account: 'second@example.com', credits: 13, refresh: '12:00 PM', refreshKind: 'daily' },
    { authUser: 3, account: 'new@example.com', credits: null },
  ];

  assert.deepEqual(mergeScannedAccounts(previous, scanned), [
    { authUser: 0, account: 'first@example.com', credits: 42, refresh: '11:21 AM', refreshKind: 'daily', problem: 'flow_not_ready' },
    { authUser: 1, account: 'second@example.com', credits: 13, refresh: '12:00 PM', refreshKind: 'daily', gate: 'AGE_RESTRICTED' },
    { authUser: 3, account: 'new@example.com', credits: null, refresh: null, refreshKind: null },
  ], 'old accounts stay ordered by the fresh scan, while metadata that still belongs to them is retained');
});

test('matching accounts ignores email case, and a scanned balance of zero is kept instead of falling back', () => {
  const previous = [{ authUser: 0, account: 'Owner@Example.com', credits: 50, refresh: '11:21 AM', refreshKind: 'daily' }];
  const scanned = [{ authUser: 0, account: 'owner@example.com', credits: 0 }];
  assert.deepEqual(mergeScannedAccounts(previous, scanned), [
    { authUser: 0, account: 'owner@example.com', credits: 0, refresh: '11:21 AM', refreshKind: 'daily' },
  ]);
});

test('invalid input is treated as an empty account list instead of failing the scan', () => {
  assert.deepEqual(mergeScannedAccounts(undefined, undefined), []);
  assert.deepEqual(mergeScannedAccounts([{ credits: 20 }], [{ account: 'one@example.com' }]), [
    { account: 'one@example.com', credits: null, refresh: null, refreshKind: null },
  ]);
});
