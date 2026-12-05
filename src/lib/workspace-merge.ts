// THREE-WAY MERGE of the dashboard's workspace view, used when a save is refused because the stored workspace
// changed since this tab loaded it (version conflict, 409). The server changes it by itself all day: Autopilot adds
// drafts, the scheduler moves late drafts to the next slot, old posted drafts are pruned. Instead of asking the owner
// to copy their edit and reload, the tab applies its own changes (mine vs. base) on top of the newest copy (theirs).
//
// Rules, from the outside in:
// - a value only one side changed takes that side's value; a value both changed takes this tab's (the owner's
//   edit is what they just asked for);
// - objects merge key by key;
// - lists of records (drafts, products, profiles…) merge per record, matched by `id`, `accountId` or `email`:
//   records added on either side are kept, a record deleted on one side stays deleted unless the other side changed
//   it, and each record present on both sides merges field by field.
type Json = unknown;
const KEYS = ['id', 'accountId', 'email'] as const;

const isObject = (value: Json): value is Record<string, Json> => typeof value === 'object' && value !== null && !Array.isArray(value);
export function same(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a).filter(key => a[key] !== undefined);
    const other = Object.keys(b).filter(key => b[key] !== undefined);
    return keys.length === other.length && keys.every(key => same(a[key], b[key]));
  }
  return false;
}

// The key that identifies the records of a list, when every record of every side has one.
function recordKey(...lists: Json[][]) {
  const all = lists.flat();
  if (!all.length) return undefined;
  return KEYS.find(key => all.every(item => isObject(item) && typeof item[key] === 'string'));
}

function mergeRecords(key: string, base: Json[], mine: Json[], theirs: Json[]) {
  const id = (item: Json) => (item as Record<string, string>)[key];
  const index = (list: Json[]) => new Map(list.map(item => [id(item), item]));
  const [b, m, t] = [index(base), index(mine), index(theirs)];
  const out: Json[] = [];
  const placed = new Set<string>();
  const take = (name: string) => {
    if (placed.has(name)) return;
    placed.add(name);
    const [inBase, inMine, inTheirs] = [b.get(name), m.get(name), t.get(name)];
    if (inMine !== undefined && inTheirs !== undefined) out.push(inBase === undefined ? inMine : merge3(inBase, inMine, inTheirs));
    else if (inMine !== undefined) { if (inBase === undefined || !same(inBase, inMine)) out.push(inMine); }
    else if (inTheirs !== undefined) { if (inBase === undefined || !same(inBase, inTheirs)) out.push(inTheirs); }
  };
  // This tab's order first (the owner may have reordered), then what only the server has, in its order.
  for (const item of mine) take(id(item));
  for (const item of theirs) take(id(item));
  return out;
}

export function merge3(base: Json, mine: Json, theirs: Json): Json {
  if (same(mine, base)) return theirs;
  if (same(theirs, base) || same(mine, theirs)) return mine;
  if (isObject(base) && isObject(mine) && isObject(theirs)) {
    const out: Record<string, Json> = {};
    for (const name of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = merge3(base[name], mine[name], theirs[name]);
      if (value !== undefined) out[name] = value;
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const before = Array.isArray(base) ? base : [];
    const key = recordKey(before, mine, theirs);
    if (key) return mergeRecords(key, before, mine, theirs);
  }
  return mine;
}
