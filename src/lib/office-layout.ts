// THE VIRTUAL OFFICE'S WORLD, as plain data and pure functions (components/office-scene.ts draws it): the office
// building with one room per division, the walking routes of the team inside it, and the traffic on the roads
// around it. Pure so the routes (never through a wall or a desk) and the traffic (no crashes, no jams) are tested.
// Units are metres; x runs left to right, z from the back of the building (-) to the main road in front (+).

export type P = { x: number; z: number };

// ---------------------------------------------------------------------------------------------------------------
// The building: 22 x 13 m. A corridor runs through the middle; four rooms behind it and four in front of it.
// Production runs as a snake: the back row left to right (Riset Tren, Copywriting, Kreatif Visual), then the front
// row right to left (Produksi Render, Editing & QC, Publikasi). The fourth column holds the server room (the PC
// connector) and the lobby with the entrance and the pantry.
export const BUILDING = { x0: -11, x1: 11, z0: -6.5, z1: 6.5, corridor: 1.2, height: 3 };
export type RoomKind = 'division' | 'server' | 'lobby';
export type Room = { id: string; kind: RoomKind; name: string; x0: number; x1: number; back: boolean; doorX: number; doorWidth: number };

const column = (index: number) => ({ x0: BUILDING.x0 + index * 5.5, x1: BUILDING.x0 + (index + 1) * 5.5 });
const divisionRoom = (id: string, name: string, index: number, back: boolean): Room =>
  ({ id, kind: 'division', name, ...column(index), back, doorX: column(index).x0 + 4.35, doorWidth: 1.1 });
export const rooms: Room[] = [
  divisionRoom('raka', 'Divisi Riset Tren', 0, true),
  divisionRoom('sari', 'Divisi Copywriting', 1, true),
  divisionRoom('bima', 'Divisi Kreatif Visual', 2, true),
  { id: 'server', kind: 'server', name: 'Ruang Server', ...column(3), back: true, doorX: 8, doorWidth: 1.1 },
  divisionRoom('laras', 'Divisi Publikasi', 0, false),
  divisionRoom('joko', 'Divisi Editing & QC', 1, false),
  divisionRoom('dewi', 'Divisi Produksi Render', 2, false),
  { id: 'lobby', kind: 'lobby', name: 'Lobi & Pantry', ...column(3), back: false, doorX: 8, doorWidth: 2 },
];
export const roomById = (id: string) => rooms.find(room => room.id === id);
export const centreOf = (room: Room) => (room.x0 + room.x1) / 2;
// Just inside a room's door, where a walk turns between the room and the corridor.
export const innerZ = (room: Room) => (room.back ? -1.9 : 1.9);
export const ENTRANCE = { x0: 9.2, x1: 10.8 };

// A division room: the desk in the middle of the room, its chair behind it, so whoever works there faces the front
// of the building (and the camera). The desk is 1.45 x 1.1 m.
export const DESK = { width: 1.45, depth: 1.1 };
const deskZ = (room: Room) => (room.back ? -4.1 : 3.9);
export function deskOf(id: string): P {
  const room = roomById(id)!;
  return { x: centreOf(room), z: deskZ(room) };
}
export const seatOf = (id: string): P => { const desk = deskOf(id); return { x: desk.x, z: desk.z - 0.8 }; };
// Standing beside the desk while idle.
export const standOf = (id: string): P => { const seat = seatOf(id); return { x: seat.x + 0.85, z: seat.z }; };
// Across the desk from the one who sits there: where a colleague stands to hand over work (facing the desk).
export const visitorOf = (id: string): P => { const desk = deskOf(id); return { x: desk.x, z: desk.z + 0.95 }; };

// Places an idle team member walks to for a moment, and which way they face there.
export type Spot = P & { face: number; name: string };
export function spotsFor(id: string): Spot[] {
  const room = roomById(id)!;
  return [
    { x: 9.9, z: 2.9, face: Math.PI / 2, name: 'pantry' },
    { x: 10.1, z: 5.9, face: 0, name: 'teras' },
    { x: 8.2, z: -4.9, face: Math.PI, name: 'server' },
    { x: centreOf(room) - 1.2, z: room.back ? -5.9 : 5.9, face: room.back ? Math.PI : 0, name: 'jendela' },
  ];
}

// Walls, as lines with door gaps: the corridor walls and the walls between rooms are glass, the outer walls solid.
export type Wall = { x0: number; z0: number; x1: number; z1: number; outer: boolean; gaps: { at: number; width: number }[] };
export const walls: Wall[] = [
  { x0: BUILDING.x0, z0: BUILDING.z0, x1: BUILDING.x1, z1: BUILDING.z0, outer: true, gaps: [] },
  { x0: BUILDING.x0, z0: BUILDING.z1, x1: BUILDING.x1, z1: BUILDING.z1, outer: true, gaps: [{ at: (ENTRANCE.x0 + ENTRANCE.x1) / 2, width: ENTRANCE.x1 - ENTRANCE.x0 }] },
  { x0: BUILDING.x0, z0: BUILDING.z0, x1: BUILDING.x0, z1: BUILDING.z1, outer: true, gaps: [] },
  { x0: BUILDING.x1, z0: BUILDING.z0, x1: BUILDING.x1, z1: BUILDING.z1, outer: true, gaps: [] },
  ...[-1, 1].map(side => ({ x0: BUILDING.x0, z0: side * BUILDING.corridor, x1: BUILDING.x1, z1: side * BUILDING.corridor, outer: false,
    gaps: rooms.filter(room => room.back === (side < 0)).map(room => ({ at: room.doorX, width: room.doorWidth })) })),
  ...[-5.5, 0, 5.5].flatMap(x => [
    { x0: x, z0: BUILDING.z0, x1: x, z1: -BUILDING.corridor, outer: false, gaps: [] },
    { x0: x, z0: BUILDING.corridor, x1: x, z1: BUILDING.z1, outer: false, gaps: [] },
  ]),
];

export function roomAt(point: P): Room | undefined {
  if (Math.abs(point.z) <= BUILDING.corridor) return undefined;
  return rooms.find(room => point.x >= room.x0 && point.x < room.x1 && (point.z < 0) === room.back);
}

// The way from one point in the building to another: inside a room along its door column (clear of the desk),
// through the doors, and along the middle of the corridor.
export function route(from: P, to: P): P[] {
  const a = roomAt(from), b = roomAt(to);
  const path: P[] = [];
  if (a && b && a.id === b.id) {
    if (Math.abs(from.z - to.z) > 0.3) path.push({ x: a.doorX, z: from.z }, { x: a.doorX, z: to.z });
  } else {
    if (a) path.push({ x: a.doorX, z: from.z }, { x: a.doorX, z: innerZ(a) }, { x: a.doorX, z: 0 });
    else path.push({ x: from.x, z: 0 });
    if (b) path.push({ x: b.doorX, z: 0 }, { x: b.doorX, z: innerZ(b) }, { x: b.doorX, z: to.z });
    else path.push({ x: to.x, z: 0 });
  }
  path.push(to);
  // Drop steps of no length.
  const out: P[] = [];
  let at = from;
  for (const point of path) if (Math.hypot(point.x - at.x, point.z - at.z) > 0.01) { out.push(point); at = point; }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The streets: the main road in front of the building (along x) and a side road to its right (along z), crossing
// at an intersection. Traffic keeps to the left, as in Indonesia. Each lane is a loop of RING metres that fades
// into the haze at both ends.
export const MAIN_ROAD = { z0: 11, z1: 17 };
export const SIDE_ROAD = { x0: 17, x1: 23 };
export const RING = 150;
export type Lane = { id: string; axis: 'x' | 'z'; dir: 1 | -1; at: number; road: 'main' | 'side' };
export const lanes: Lane[] = [
  { id: 'east', axis: 'x', dir: 1, at: 12.5, road: 'main' },
  { id: 'west', axis: 'x', dir: -1, at: 15.5, road: 'main' },
  { id: 'south', axis: 'z', dir: 1, at: 21.5, road: 'side' },
  { id: 'north', axis: 'z', dir: -1, at: 18.5, road: 'side' },
];
// The crossing, a little wider than the roads.
export const BOX = { x0: SIDE_ROAD.x0 - 0.4, x1: SIDE_ROAD.x1 + 0.4, z0: MAIN_ROAD.z0 - 0.4, z1: MAIN_ROAD.z1 + 0.4 };

export type VehicleKind = 'car' | 'mpv' | 'angkot' | 'bike' | 'truck';
export const vehicleSpecs: Record<VehicleKind, { length: number; top: number }> = {
  car: { length: 4.2, top: 9 }, mpv: { length: 4.5, top: 8.5 }, angkot: { length: 4.1, top: 7.5 }, bike: { length: 1.9, top: 10 }, truck: { length: 5.6, top: 6.5 },
};
export type Vehicle = { id: string; kind: VehicleKind; lane: Lane; s: number; v: number; top: number; length: number; go: boolean; waited: number };

const laneById = (id: string) => lanes.find(lane => lane.id === id)!;
// The coordinate along the lane's axis for a distance s along the loop.
export const along = (lane: Lane, s: number) => lane.dir === 1 ? -RING / 2 + s : RING / 2 - s;
export function positionOf(vehicle: Vehicle): P {
  const c = along(vehicle.lane, vehicle.s);
  return vehicle.lane.axis === 'x' ? { x: c, z: vehicle.lane.at } : { x: vehicle.lane.at, z: c };
}
// Heading as a rotation about y for a model that faces +z.
export const headingOf = (lane: Lane) => lane.axis === 'x' ? (lane.dir === 1 ? Math.PI / 2 : -Math.PI / 2) : (lane.dir === 1 ? 0 : Math.PI);

// The traffic, spread over the four lanes.
export function makeTraffic(): Vehicle[] {
  const plan: [string, VehicleKind[]][] = [
    ['east', ['car', 'bike', 'mpv', 'bike']], ['west', ['angkot', 'bike', 'car', 'truck']],
    ['south', ['car', 'bike']], ['north', ['mpv', 'bike', 'angkot']],
  ];
  const traffic = plan.flatMap(([laneId, kinds]) => kinds.map((kind, index) => {
    const spec = vehicleSpecs[kind];
    return { id: `${laneId}-${index}`, kind, lane: laneById(laneId), s: (index * RING) / kinds.length + (laneId.length * 7) % 20, v: spec.top * 0.8,
      top: spec.top * (0.9 + ((index * 37) % 10) / 50), length: spec.length, go: false, waited: 0 };
  }));
  // Nobody starts inside the crossing (with reduced motion the traffic stands still where it starts).
  for (const vehicle of traffic) while (crossing(vehicle).inside || crossing(vehicle).distance >= 0 && crossing(vehicle).distance < 3) vehicle.s = (vehicle.s - 2 + RING) % RING;
  return traffic;
}

const boxAlong = (lane: Lane) => lane.axis === 'x' ? [BOX.x0, BOX.x1] : [BOX.z0, BOX.z1];
// How far the front of a vehicle still is from the crossing (negative once it has reached it), and whether any part
// of it is inside the crossing.
export function crossing(vehicle: Vehicle) {
  const c = along(vehicle.lane, vehicle.s);
  const [lo, hi] = boxAlong(vehicle.lane);
  const front = c + vehicle.lane.dir * vehicle.length / 2, rear = c - vehicle.lane.dir * vehicle.length / 2;
  const distance = vehicle.lane.dir === 1 ? lo - front : front - hi;
  const inside = Math.max(front, rear) > lo && Math.min(front, rear) < hi;
  const past = vehicle.lane.dir === 1 ? rear >= hi : rear <= lo;
  return { distance, inside, past };
}

const STOP_GAP = 2, LINE = 1, DECIDE = 7, PATIENCE = 3, ACCEL = 3;
// One step of the traffic. Main road and side road take turns at the crossing: a side-road vehicle waits for a gap
// in the main road, and once it has waited PATIENCE seconds the main road lets it through. A vehicle cleared to
// cross ("go") never stops for the crossing again until it has passed it, so the crossing never jams.
export function stepTraffic(vehicles: Vehicle[], dt: number) {
  const info = new Map(vehicles.map(vehicle => [vehicle.id, crossing(vehicle)]));
  const on = (road: Lane['road']) => vehicles.filter(vehicle => vehicle.lane.road === road);
  const busy = (road: Lane['road']) => on(road).some(vehicle => info.get(vehicle.id)!.inside || vehicle.go);
  for (const vehicle of vehicles) {
    const here = info.get(vehicle.id)!;
    if (vehicle.go && here.past) vehicle.go = false;
    if (vehicle.go || here.past || here.distance > DECIDE) continue;
    // Deciding whether to cross.
    const other = vehicle.lane.road === 'main' ? 'side' : 'main';
    let clear = !busy(other);
    if (clear && vehicle.lane.road === 'main') clear = !on('side').some(item => item.waited > PATIENCE);
    if (clear && vehicle.lane.road === 'side' && vehicle.waited <= PATIENCE)
      clear = !on('main').some(item => { const there = info.get(item.id)!; return !there.past && there.distance > 0 && there.distance < 12 && item.v > 0.5; });
    if (clear) { vehicle.go = true; vehicle.waited = 0; } else vehicle.waited += dt;
  }
  for (const vehicle of vehicles) {
    let limit = vehicle.top;
    // Keep a distance to the vehicle ahead in the same lane.
    for (const other of vehicles) {
      if (other === vehicle || other.lane !== vehicle.lane) continue;
      const ahead = ((other.s - vehicle.s) % RING + RING) % RING;
      const gap = ahead - (other.length + vehicle.length) / 2;
      limit = Math.min(limit, Math.max(0, (gap - STOP_GAP) * 1.5));
    }
    // Stop at the line when not cleared to cross.
    const here = info.get(vehicle.id)!;
    if (!vehicle.go && !here.past && here.distance >= 0 && here.distance <= DECIDE + 8) limit = Math.min(limit, Math.max(0, (here.distance - LINE) * 1.5));
    vehicle.v = Math.min(limit, vehicle.v + ACCEL * dt);
    vehicle.s = (vehicle.s + vehicle.v * dt) % RING;
  }
}
