import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOX, DESK, crossing, deskOf, makeTraffic, positionOf, RING, roomAt, rooms, route, seatOf, spotsFor, standOf, stepTraffic, visitorOf, walls, type P } from '../src/lib/office-layout';

const divisionIds = ['raka', 'sari', 'bima', 'dewi', 'joko', 'laras'];

// Where two segments cross (strictly), or undefined.
function cross(a: P, b: P, c: P, d: P): P | undefined {
  const r = { x: b.x - a.x, z: b.z - a.z }, s = { x: d.x - c.x, z: d.z - c.z };
  const den = r.x * s.z - r.z * s.x;
  if (Math.abs(den) < 1e-9) return undefined;
  const t = ((c.x - a.x) * s.z - (c.z - a.z) * s.x) / den, u = ((c.x - a.x) * r.z - (c.z - a.z) * r.x) / den;
  return t > 1e-6 && t < 1 - 1e-6 && u >= 0 && u <= 1 ? { x: a.x + t * r.x, z: a.z + t * r.z } : undefined;
}

test('every division has its own room, in production order', () => {
  for (const id of divisionIds) {
    const room = rooms.find(item => item.id === id)!;
    assert.equal(room.kind, 'division');
    assert.equal(roomAt(seatOf(id))?.id, id);
    assert.equal(roomAt(standOf(id))?.id, id);
    assert.equal(roomAt(visitorOf(id))?.id, id);
    for (const spot of spotsFor(id)) assert.ok(roomAt(spot), spot.name);
  }
  assert.equal(new Set(divisionIds.map(id => roomAt(deskOf(id))?.id)).size, 6);
});

test('walks go through doors, never through a wall or a desk', () => {
  const points: P[] = divisionIds.flatMap(id => [seatOf(id), standOf(id), visitorOf(id), ...spotsFor(id)]);
  let checked = 0;
  for (const from of points) for (const to of points) {
    const path = route(from, to);
    assert.deepEqual(path.at(-1) ?? from, to);
    let at = from;
    for (const step of path) {
      for (const wall of walls) {
        const hit = cross(at, step, { x: wall.x0, z: wall.z0 }, { x: wall.x1, z: wall.z1 });
        if (!hit) continue;
        const along = wall.x0 === wall.x1 ? hit.z : hit.x;
        assert.ok(wall.gaps.some(gap => Math.abs(along - gap.at) <= gap.width / 2 - 0.25), `through a wall at ${JSON.stringify(hit)}`);
      }
      for (const id of divisionIds) {
        const desk = deskOf(id), w = DESK.width / 2 + 0.2, d = DESK.depth / 2 + 0.2;
        const corners = [{ x: desk.x - w, z: desk.z - d }, { x: desk.x + w, z: desk.z - d }, { x: desk.x + w, z: desk.z + d }, { x: desk.x - w, z: desk.z + d }];
        for (let i = 0; i < 4; i++) assert.ok(!cross(at, step, corners[i], corners[(i + 1) % 4]), `through ${id}'s desk`);
      }
      at = step;
      checked++;
    }
  }
  assert.ok(checked > 1000);
});

test('traffic starts clear of the crossing (it stands still with reduced motion)', () => {
  const traffic = makeTraffic();
  assert.ok(traffic.every(vehicle => !crossing(vehicle).inside), traffic.filter(vehicle => crossing(vehicle).inside).map(vehicle => vehicle.id).join());
  for (const a of traffic) for (const b of traffic) {
    if (a === b || a.lane !== b.lane) continue;
    const ahead = ((b.s - a.s) % RING + RING) % RING;
    assert.ok(ahead - (a.length + b.length) / 2 > 2 || ahead > RING / 2);
  }
});

test('traffic never crashes, never jams, and every vehicle keeps crossing', () => {
  const traffic = makeTraffic();
  const travelled = new Map(traffic.map(vehicle => [vehicle.id, 0]));
  const crossings = new Map(traffic.map(vehicle => [vehicle.id, 0]));
  const inside = new Map(traffic.map(vehicle => [vehicle.id, crossing(vehicle).inside]));
  const dt = 1 / 30;
  for (let step = 0; step < 30 * 60 * 15; step++) {
    const before = new Map(traffic.map(vehicle => [vehicle.id, vehicle.s]));
    stepTraffic(traffic, dt);
    for (const vehicle of traffic) {
      travelled.set(vehicle.id, travelled.get(vehicle.id)! + ((vehicle.s - before.get(vehicle.id)! + RING) % RING));
      const now = crossing(vehicle).inside;
      if (now && !inside.get(vehicle.id)) crossings.set(vehicle.id, crossings.get(vehicle.id)! + 1);
      inside.set(vehicle.id, now);
    }
    // Never a main-road and a side-road vehicle in the crossing together.
    const main = traffic.some(vehicle => vehicle.lane.road === 'main' && inside.get(vehicle.id));
    const side = traffic.some(vehicle => vehicle.lane.road === 'side' && inside.get(vehicle.id));
    assert.ok(!(main && side), `crash in the crossing at step ${step}`);
    // Never two vehicles overlapping in a lane.
    for (const a of traffic) for (const b of traffic) {
      if (a === b || a.lane !== b.lane) continue;
      const ahead = ((b.s - a.s) % RING + RING) % RING;
      assert.ok(ahead - (a.length + b.length) / 2 > 0.3 || ahead > RING / 2, `${a.id} into ${b.id}`);
    }
  }
  for (const vehicle of traffic) {
    assert.ok(travelled.get(vehicle.id)! > RING * 8, `${vehicle.id} only travelled ${travelled.get(vehicle.id)}`);
    assert.ok(crossings.get(vehicle.id)! >= 8, `${vehicle.id} crossed ${crossings.get(vehicle.id)} times`);
  }
  // Every vehicle stays on its road.
  for (const vehicle of traffic) {
    const at = positionOf(vehicle);
    if (vehicle.lane.road === 'main') assert.ok(at.z > BOX.z0 && at.z < BOX.z1); else assert.ok(at.x > BOX.x0 && at.x < BOX.x1);
  }
});
