import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialWorkspace, workspaceSchema, safeTarget } from '../src/lib/workspace-data';

test('workspace accepts initial data and rejects corrupted state', () => {
  assert.ok(workspaceSchema.safeParse(initialWorkspace).success);
  assert.equal(workspaceSchema.safeParse({profile:null,drafts:[]}).success,false);
});

test('catalog requires HTTPS and checks Shop hostname boundaries', () => {
  assert.equal(safeTarget('javascript:void(0)', 'SERVICE'),false);
  assert.equal(safeTarget('https://tiktok.com.example.org/item', 'SELLER'),false);
  assert.equal(safeTarget('https://shop.tiktok.com/item', 'SELLER'),true);
  // Indonesian TikTok Shop "Share" links point at Tokopedia.
  assert.equal(safeTarget('https://vt.tokopedia.com/t/ZS95hbUXBYC7P-Ljlz3/', 'AFFILIATOR'),true);
  assert.equal(safeTarget('https://www.tokopedia.com/toko/mukena-safwah', 'SELLER'),true);
  assert.equal(safeTarget('https://tokopedia.com.example.org/t/x', 'AFFILIATOR'),false);
});
