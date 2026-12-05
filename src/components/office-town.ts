import type * as T from 'three';
import { BOX, MAIN_ROAD, SIDE_ROAD, headingOf, makeTraffic, positionOf, stepTraffic, type Vehicle, type VehicleKind } from '@/lib/office-layout';
import { makeHuman, poseHuman, type Human, type HumanLook, type Kit } from './office-people';

// THE NEIGHBOURHOOD around the Virtual Office (components/office-scene.ts): the office's yard with its fence,
// parking and the ASIKO signboxes, the main road in front and a side road with traffic (cars, angkot, motorbikes
// and a box truck, keeping left and taking turns at the crossing: lib/office-layout.ts), and rows of houses, a
// mosque and a warung with neighbours walking the pavements. Everything that never moves is merged into a few
// meshes, so the whole town costs a handful of draw calls.

export const BRAND = { orange: '#FF5A00', ember: '#D94600', charcoal: '#181A1F', white: '#F8F7F4' };
export const BRAND_FONT = '"Plus Jakarta Sans", "Inter", system-ui, sans-serif';

// A small seeded random, so the town is the same on every visit.
function random(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The Asiko monogram (components/brand.tsx) on a canvas: the orange ribbon A, its leg in `leg`.
export function drawMonogram(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, leg: string) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(size / 64, size / 64);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 10;
  ctx.strokeStyle = leg; ctx.stroke(new Path2D('M31 9 51 55'));
  ctx.strokeStyle = BRAND.orange; ctx.stroke(new Path2D('M31 9 14 49Q11.5 56 18.5 52.5L44 34'));
  ctx.strokeStyle = BRAND.ember; ctx.stroke(new Path2D('M14.6 47.6Q11.5 56 18.5 52.5'));
  ctx.fillStyle = BRAND.orange; ctx.fill(new Path2D('M54.5 26.4 48.5 41.9 37.9 27.3z'));
  ctx.restore();
}

// A lit signbox in the brand colours: a charcoal box with an orange frame, the monogram, ASIKO in white and the
// tagline in orange, on both faces. Built facing +z; `vertical` stacks the logo for a pylon.
export function makeSignbox(kit: Kit, width: number, height: number, depth: number, vertical = false) {
  const { THREE } = kit;
  const group = new THREE.Group();
  const ratio = width / height;
  const W = vertical ? 256 : 1024, H = Math.round(W / ratio);
  const face = kit.texture(`sign-${width}-${height}-${vertical}`, W, H, ctx => {
    ctx.fillStyle = BRAND.charcoal; ctx.fillRect(0, 0, W, H);
    const glow = ctx.createLinearGradient(0, 0, 0, H);
    glow.addColorStop(0, 'rgba(255,255,255,.07)'); glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
    const edge = Math.max(6, Math.round(Math.min(W, H) * 0.045));
    ctx.strokeStyle = BRAND.orange; ctx.lineWidth = edge; ctx.strokeRect(edge / 2, edge / 2, W - edge, H - edge);
    ctx.textBaseline = 'alphabetic'; ctx.fillStyle = BRAND.white;
    if (vertical) {
      const mark = W * 0.62;
      drawMonogram(ctx, (W - mark) / 2, H * 0.06, mark, BRAND.white);
      ctx.textAlign = 'center';
      ctx.font = `800 ${Math.round(W * 0.27)}px ${BRAND_FONT}`;
      'ASIKO'.split('').forEach((letter, index) => ctx.fillText(letter, W / 2, H * 0.36 + index * W * 0.3));
      ctx.fillStyle = BRAND.orange; ctx.fillRect(W * 0.2, H * 0.89, W * 0.6, Math.max(4, W * 0.025));
    } else {
      const mark = H * 0.72;
      ctx.font = `800 ${Math.round(H * 0.5)}px ${BRAND_FONT}`;
      const word = ctx.measureText('ASIKO').width;
      ctx.font = `700 ${Math.round(H * 0.13)}px ${BRAND_FONT}`;
      const total = mark + H * 0.14 + word;
      const left = (W - total) / 2;
      drawMonogram(ctx, left, (H - mark) / 2 - H * 0.02, mark, BRAND.white);
      ctx.textAlign = 'left';
      ctx.font = `800 ${Math.round(H * 0.5)}px ${BRAND_FONT}`;
      ctx.fillText('ASIKO', left + mark + H * 0.14, H * 0.62);
      ctx.fillStyle = BRAND.orange;
      ctx.font = `700 ${Math.round(H * 0.13)}px ${BRAND_FONT}`;
      const tag = 'A S I S T E N   K O N T E N';
      ctx.fillText(tag, left + mark + H * 0.15, H * 0.82, word);
    }
  });
  // The faces glow by themselves (a lit box), the sides are orange.
  const lit = new THREE.MeshBasicMaterial({ map: face, toneMapped: false });
  const side = kit.mat(BRAND.orange, { emissive: BRAND.orange, glow: 0.55, rough: 0.4 });
  const body = new THREE.Mesh(kit.geo(`sign-body-${width}-${height}-${depth}`, () => new THREE.BoxGeometry(width, height, depth)), [side, side, side, side, lit, lit]);
  body.castShadow = true;
  group.add(body);
  return group;
}

type Matrix = T.Matrix4;
// Collects the parts that never move and merges them per material.
class Batch {
  private parts = new Map<T.Material, T.BufferGeometry[]>();
  constructor(private kit: Kit) {}
  add(geometry: T.BufferGeometry, material: T.Material, matrix: Matrix) {
    const copy = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    copy.applyMatrix4(matrix);
    let list = this.parts.get(material);
    if (!list) { list = []; this.parts.set(material, list); }
    list.push(copy);
  }
  build(scene: T.Scene, merge: (list: T.BufferGeometry[]) => T.BufferGeometry | null, shadows: boolean) {
    for (const [material, list] of this.parts) {
      const merged = merge(list);
      list.forEach(geometry => geometry.dispose());
      if (!merged) continue;
      const mesh = new this.kit.THREE.Mesh(merged, material);
      mesh.receiveShadow = true; mesh.castShadow = shadows;
      mesh.matrixAutoUpdate = false;
      scene.add(mesh);
    }
    this.parts.clear();
  }
}

const walls = ['#F2E8D5', '#E8D9B5', '#DCE6D2', '#F0D6C8', '#D9E3EC', '#F5F0E6', '#E9DCC9', '#CFE0D8', '#F3E2A9', '#E6D3E0'];
const roofs = ['#B4532A', '#A24A28', '#8E3F22', '#C0623A', '#9A5A3C', '#5E5A57'];
const fences = ['#E8E4DC', '#3C3F44', '#7A8B6E', '#B9B2A6'];
const greens = ['#4F7A3A', '#5E8C45', '#3F6B35', '#6E9A4E'];

type Walker = { human: Human; axis: 'x' | 'z'; at: number; from: number; to: number; speed: number; offset: number; seed: number };
type Ride = { vehicle: Vehicle; group: T.Group; wheels: T.Object3D[]; rider?: Human; radius: number };

export async function buildTown(kit: Kit, scene: T.Scene, options: { reduced: boolean }) {
  const { THREE } = kit;
  const { mergeGeometries } = await import('three/examples/jsm/utils/BufferGeometryUtils.js');
  const batch = new Batch(kit);
  const rand = random(20261205);
  const pick = <X>(list: X[]) => list[Math.floor(rand() * list.length)];
  const box = kit.geo('t-box', () => new THREE.BoxGeometry(1, 1, 1));
  const cylinder = kit.geo('t-cyl', () => new THREE.CylinderGeometry(1, 1, 1, 12));
  const roof = kit.geo('t-roof', () => new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4));
  const blob = kit.geo('t-blob', () => new THREE.SphereGeometry(1, 9, 7));
  const dome = kit.geo('t-dome', () => new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2));
  const plane = kit.geo('t-plane', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3();
  const at = (x: number, y: number, z: number, turn = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(v.set(x, y, z), q.setFromEuler(e.set(0, turn, 0)), s.set(sx, sy, sz));
  // A part placed in a frame (a house's own coordinates, facing +z) given by `frame`.
  const put = (frame: Matrix, geometry: T.BufferGeometry, material: T.Material, x: number, y: number, z: number, sx: number, sy: number, sz: number, turn = 0) =>
    batch.add(geometry, material, frame.clone().multiply(at(x, y, z, turn, sx, sy, sz)));
  const solid = (x: number, y: number, z: number, sx: number, sy: number, sz: number, color: string, extra?: Parameters<Kit['mat']>[1]) =>
    batch.add(box, kit.mat(color, extra), at(x, y, z, 0, sx, sy, sz));

  // Ground: grass, the office's paved yard, asphalt and raised pavements.
  const noise = (base: string, dots: string[], size = 256, count = 2600) => (ctx: CanvasRenderingContext2D) => {
    ctx.fillStyle = base; ctx.fillRect(0, 0, size, size);
    const r = random(base.length * 977);
    for (let i = 0; i < count; i++) { ctx.fillStyle = dots[i % dots.length]; ctx.globalAlpha = 0.25 + r() * 0.35; ctx.fillRect(r() * size, r() * size, 1 + r() * 2.5, 1 + r() * 2.5); }
    ctx.globalAlpha = 1;
  };
  const grass = kit.mat('#FFFFFF', { map: kit.texture('grass', 256, 256, noise('#7FA05A', ['#6E8F4C', '#93B26A', '#5F7F40']), [60, 60]), rough: 1 });
  const asphalt = kit.mat('#FFFFFF', { map: kit.texture('asphalt', 256, 256, noise('#45484E', ['#3A3D42', '#55585E', '#2F3236']), [30, 30]), rough: 0.95 });
  const paving = kit.mat('#FFFFFF', { map: kit.texture('paving', 128, 128, ctx => {
    ctx.fillStyle = '#C9C2B4'; ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = '#B2AA9A'; ctx.lineWidth = 3;
    for (let i = 0; i <= 128; i += 32) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 128); ctx.moveTo(0, i); ctx.lineTo(128, i); ctx.stroke(); }
  }, [14, 9]), rough: 0.9 });
  const ground = new THREE.Mesh(kit.geo('t-ground', () => new THREE.PlaneGeometry(300, 300).rotateX(-Math.PI / 2)), grass);
  ground.position.y = -0.33; ground.receiveShadow = true; scene.add(ground);
  const lot = new THREE.Mesh(plane, paving);
  lot.scale.set(28.5, 1, 18.4); lot.position.set(0.25, -0.3, 0.2); lot.receiveShadow = true; scene.add(lot);
  const strip = (x0: number, x1: number, z0: number, z1: number) => {
    const mesh = new THREE.Mesh(plane, asphalt);
    mesh.scale.set(x1 - x0, 1, z1 - z0); mesh.position.set((x0 + x1) / 2, -0.31, (z0 + z1) / 2); mesh.receiveShadow = true; scene.add(mesh);
  };
  const FAR = 110;
  strip(-FAR, FAR, MAIN_ROAD.z0, MAIN_ROAD.z1);
  strip(SIDE_ROAD.x0, SIDE_ROAD.x1, -FAR, MAIN_ROAD.z0);
  strip(SIDE_ROAD.x0, SIDE_ROAD.x1, MAIN_ROAD.z1, FAR);
  // Pavements (with a kerb) along both roads, cut at the crossing.
  const kerb = '#B8B4AC';
  for (const [z0, z1] of [[MAIN_ROAD.z0 - 1.4, MAIN_ROAD.z0], [MAIN_ROAD.z1, MAIN_ROAD.z1 + 1.4]])
    for (const [x0, x1] of [[-FAR, SIDE_ROAD.x0 - 1.4], [SIDE_ROAD.x1 + 1.4, FAR]]) solid((x0 + x1) / 2, -0.25, (z0 + z1) / 2, x1 - x0, 0.16, z1 - z0, kerb, { rough: 0.95 });
  for (const [x0, x1] of [[SIDE_ROAD.x0 - 1.4, SIDE_ROAD.x0], [SIDE_ROAD.x1, SIDE_ROAD.x1 + 1.4]])
    for (const [z0, z1] of [[-FAR, MAIN_ROAD.z0 - 1.4], [MAIN_ROAD.z1 + 1.4, FAR]]) solid((x0 + x1) / 2, -0.25, (z0 + z1) / 2, x1 - x0, 0.16, z1 - z0, kerb, { rough: 0.95 });
  // Road markings, drawn just above the asphalt.
  const paint = new THREE.MeshStandardMaterial({ color: '#F1EFE8', roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const mark = (x: number, z: number, sx: number, sz: number) => batch.add(plane, paint, at(x, -0.305, z, 0, sx, 1, sz));
  const centreZ = (MAIN_ROAD.z0 + MAIN_ROAD.z1) / 2, centreX = (SIDE_ROAD.x0 + SIDE_ROAD.x1) / 2;
  for (let x = -FAR + 2; x < FAR; x += 5) if (x + 1.5 < BOX.x0 - 2.5 || x - 1.5 > BOX.x1) mark(x, centreZ, 2.6, 0.14);
  for (let z = -FAR + 2; z < FAR; z += 5) if (z + 1.5 < BOX.z0 - 2.5 || z - 1.5 > BOX.z1 + 2.5) mark(centreX, z, 0.14, 2.6);
  for (const z of [MAIN_ROAD.z0 + 0.25, MAIN_ROAD.z1 - 0.25]) { mark((-FAR + BOX.x0) / 2, z, BOX.x0 + FAR, 0.12); mark((BOX.x1 + FAR) / 2, z, FAR - BOX.x1, 0.12); }
  for (const x of [SIDE_ROAD.x0 + 0.25, SIDE_ROAD.x1 - 0.25]) { mark(x, (-FAR + BOX.z0) / 2, 0.12, BOX.z0 + FAR); mark(x, (BOX.z1 + FAR) / 2, 0.12, FAR - BOX.z1); }
  // Zebra crossings beside the crossing.
  for (let z = MAIN_ROAD.z0 + 0.5; z < MAIN_ROAD.z1 - 0.3; z += 0.9) mark(BOX.x0 - 1.3, z, 1.8, 0.45);
  for (let x = SIDE_ROAD.x0 + 0.5; x < SIDE_ROAD.x1 - 0.3; x += 0.9) mark(x, BOX.z0 - 1.3, 0.45, 1.8);

  // The office's yard: a low fence with a gate, parking bays, a row of motorbikes, the flag and the signbox pylon.
  const fenceWall = '#E9E4DA', fenceCap = '#8E8A84';
  const fenceRun = (x0: number, z0: number, x1: number, z1: number) => {
    const length = Math.hypot(x1 - x0, z1 - z0), turn = Math.atan2(x1 - x0, z1 - z0) - Math.PI / 2;
    batch.add(box, kit.mat(fenceWall), at((x0 + x1) / 2, 0.15, (z0 + z1) / 2, turn, length, 0.9, 0.18));
    batch.add(box, kit.mat(fenceCap), at((x0 + x1) / 2, 0.62, (z0 + z1) / 2, turn, length + 0.05, 0.06, 0.24));
    for (let i = 0; i <= Math.floor(length / 2.6); i++) {
      const f = Math.min(1, (i * 2.6) / length);
      solid(x0 + (x1 - x0) * f, 0.22, z0 + (z1 - z0) * f, 0.3, 1.1, 0.3, fenceCap);
    }
  };
  fenceRun(-14, 9.4, 8.6, 9.4); fenceRun(13.2, 9.4, 14.5, 9.4);
  fenceRun(-14, -9, 14.5, -9); fenceRun(-14, -9, -14, 9.4); fenceRun(14.5, -9, 14.5, 9.4);
  // Driveway through the gate to the road.
  solid(10.9, -0.295, 10.3, 4.6, 0.03, 1.4, '#9C978D');
  for (const z of [-5.4, -2.6, 0.2, 3.0, 5.8]) solid(12.9, -0.297, z, 2.6, 0.01, 0.08, '#F4F2EC');
  // Plants along the building front.
  for (let x = -10.4; x < 8.6; x += 2.2) {
    solid(x, -0.15, 7.05, 1.4, 0.3, 0.6, '#8E8A84');
    batch.add(blob, kit.mat(pick(greens), { rough: 1 }), at(x, 0.2, 7.05, 0, 0.62, 0.42, 0.34));
  }
  // The flag of Indonesia.
  solid(5.4, 3.2, 8.3, 0.08, 7, 0.08, '#D8D8D8', { metal: 0.6, rough: 0.3 });
  const flag = new THREE.Group();
  const red = new THREE.Mesh(box, kit.mat('#D8232A', { double: true })), white = new THREE.Mesh(box, kit.mat('#F6F6F4', { double: true }));
  red.scale.set(1.5, 0.5, 0.02); red.position.set(0.75, 0.25, 0); white.scale.set(1.5, 0.5, 0.02); white.position.set(0.75, -0.25, 0);
  flag.add(red, white); flag.position.set(5.44, 6.2, 8.3); scene.add(flag);
  // The signbox pylon at the gate.
  const pylon = makeSignbox(kit, 1.1, 4.2, 0.45, true);
  pylon.position.set(13.85, 2.0, 8.6); pylon.rotation.y = -0.35; scene.add(pylon);
  solid(13.85, -0.1, 8.6, 1.5, 0.4, 0.8, '#3A3D42');

  // Houses: rows facing the roads and the alleys, each with walls, a hip roof of clay tiles, a door, windows, a
  // porch and a fence; now and then a two-storey house, a mosque and a warung.
  const alley = '#B6B0A4';
  solid(0, -0.31, -10.6, 2 * FAR, 0.02, 2, alley);
  solid(-15.5, -0.31, -0.6, 2, 0.02, 21, alley);
  const house = (frame: Matrix, width: number, depth: number) => {
    const storeys = rand() < 0.25 ? 2 : 1, height = storeys * 3.1;
    const wall = kit.mat(pick(walls), { rough: 0.9 }), trim = kit.mat('#F7F5F0'), dark = kit.mat('#2B3440', { rough: 0.2, metal: 0.2 });
    put(frame, box, wall, 0, height / 2, 0, width, height, depth);
    put(frame, box, kit.mat('#8F877B'), 0, 0.2, 0, width + 0.08, 0.4, depth + 0.08);
    put(frame, roof, kit.mat(pick(roofs), { rough: 0.85 }), 0, height + 0.85, 0, width + 1.1, 1.7, depth + 1.1);
    for (let storey = 0; storey < storeys; storey++) {
      const y = storey * 3.1;
      if (storey === 0) { put(frame, box, kit.mat('#6B4A32'), -width * 0.18, 1.05, depth / 2 + 0.02, 0.95, 2.05, 0.06); }
      for (const x of storey === 0 ? [width * 0.22] : [-width * 0.22, width * 0.22]) {
        put(frame, box, trim, x, y + 1.55, depth / 2 + 0.02, 1.25, 1.15, 0.05);
        put(frame, box, dark, x, y + 1.55, depth / 2 + 0.05, 1.05, 0.95, 0.04);
      }
    }
    // Porch roof on two posts.
    put(frame, box, kit.mat(pick(roofs)), -width * 0.18, 2.55, depth / 2 + 0.75, 2.4, 0.1, 1.5);
    for (const x of [-width * 0.18 - 1.05, -width * 0.18 + 1.05]) put(frame, box, trim, x, 1.25, depth / 2 + 1.4, 0.12, 2.5, 0.12);
    // Front yard fence with a gate.
    const fenceColor = kit.mat(pick(fences));
    put(frame, box, fenceColor, -width * 0.32 - 0.6, 0.35, depth / 2 + 2.1, width * 0.36, 0.7, 0.08);
    put(frame, box, fenceColor, width * 0.32, 0.35, depth / 2 + 2.1, width * 0.36, 0.7, 0.08);
    if (rand() < 0.45) tree(frame.clone().multiply(at(width / 2 + 1.0, 0, depth / 2 + 0.6)), 0.8 + rand() * 0.5);
  };
  const tree = (frame: Matrix, size = 1) => {
    put(frame, cylinder, kit.mat('#6B4D33'), 0, 1.3 * size, 0, 0.14 * size, 2.6 * size, 0.14 * size);
    const leaves = kit.mat(pick(greens), { rough: 1 });
    put(frame, blob, leaves, 0, 3.1 * size, 0, 1.35 * size, 1.15 * size, 1.35 * size);
    put(frame, blob, leaves, 0.6 * size, 2.7 * size, 0.2 * size, 0.9 * size, 0.8 * size, 0.9 * size);
    put(frame, blob, leaves, -0.5 * size, 2.8 * size, -0.3 * size, 0.95 * size, 0.8 * size, 0.95 * size);
  };
  const mosque = (frame: Matrix) => {
    const wall = kit.mat('#F4F1EA'), green = kit.mat('#2F7D57', { rough: 0.5, metal: 0.2 }), gold = kit.mat('#D4A637', { rough: 0.3, metal: 0.6 });
    put(frame, box, wall, 0, 2.2, 0, 9, 4.4, 9);
    put(frame, box, kit.mat('#8F877B'), 0, 0.25, 0, 9.3, 0.5, 9.3);
    put(frame, cylinder, wall, 0, 4.7, 0, 2.6, 0.6, 2.6);
    put(frame, dome, green, 0, 5.0, 0, 2.9, 2.6, 2.9);
    put(frame, cylinder, gold, 0, 7.9, 0, 0.06, 0.8, 0.06);
    put(frame, cylinder, wall, 5.6, 4.5, 3.4, 0.55, 9, 0.55);
    put(frame, dome, green, 5.6, 9.0, 3.4, 0.62, 1.1, 0.62);
    for (const x of [-2.5, 0, 2.5]) { put(frame, box, kit.mat('#2B3440'), x, 1.8, 4.52, 1.1, 2.4, 0.06); put(frame, dome, green, x, 3.0, 4.53, 0.55, 0.5, 0.06); }
  };
  const warungSpots: { frame: Matrix; x: number; z: number; seated: boolean }[] = [];
  const warung = (frame: Matrix) => {
    const awning = kit.mat('#FFFFFF', { map: kit.texture('awning', 128, 32, ctx => {
      for (let i = 0; i < 8; i++) { ctx.fillStyle = i % 2 ? '#F6F3EC' : '#2E8B57'; ctx.fillRect(i * 16, 0, 16, 32); }
    }), double: true });
    put(frame, box, kit.mat('#E7C98E'), 0, 1.5, -0.6, 6, 3, 4.6);
    put(frame, roof, kit.mat('#A24A28'), 0, 3.6, -0.6, 7, 1.3, 5.6);
    put(frame, box, awning, 0, 2.5, 2.4, 6.2, 0.06, 1.8);
    put(frame, box, kit.mat('#6B4A32'), 0, 0.55, 1.75, 5, 1.1, 0.6);
    put(frame, box, kit.mat('#2B3440'), 0, 1.9, 1.66, 4.6, 0.9, 0.05);
    for (const x of [-1.4, 1.4]) {
      put(frame, box, kit.mat('#8A6A45'), x, 0.42, 3.0, 1.8, 0.06, 0.45);
      for (const end of [-0.8, 0.8]) put(frame, box, kit.mat('#5A4630'), x + end, 0.2, 3.0, 0.06, 0.4, 0.4);
    }
    // A neighbour on the bench and the owner behind the counter.
    warungSpots.push({ frame: frame.clone(), x: -1.4, z: 3.0, seated: true }, { frame: frame.clone(), x: 0.6, z: 1.15, seated: false });
    const sign = kit.texture('warung-sign', 256, 64, ctx => {
      ctx.fillStyle = '#C0392B'; ctx.fillRect(0, 0, 256, 64);
      ctx.fillStyle = '#FFF7E6'; ctx.font = `800 30px ${BRAND_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('WARUNG MAKAN', 128, 34);
    });
    put(frame, box, kit.mat('#FFFFFF', { map: sign }), 0, 3.0, 1.7, 3.2, 0.8, 0.06);
  };
  // A frame for a plot whose front faces `facing` (+z: 0, -z: PI, +x: PI/2, -x: -PI/2) at (x, z).
  const plot = (x: number, z: number, facing: number) => at(x, -0.3, z, facing);
  const row = (from: number, to: number, line: number, facing: number, axis: 'x' | 'z', specials: Record<number, 'mosque' | 'warung'> = {}) => {
    let cursor = from;
    for (;;) {
      const special = Object.entries(specials).find(([key]) => Math.abs(Number(key) - cursor) < 4)?.[1];
      const width = special === 'mosque' ? 12 : special === 'warung' ? 7 : 5.6 + rand() * 2;
      // `to` is a hard limit: no house reaches into a road.
      if (cursor + width > to) break;
      const depth = special === 'mosque' ? 10 : 6 + rand() * 2;
      const centre = cursor + width / 2;
      // `line` is where the front yards begin; the house stands behind its 2.4 m front yard.
      const back = depth / 2 + 2.4;
      const offset = facing === Math.PI || facing === -Math.PI / 2 ? back : -back;
      const frame = axis === 'x' ? plot(centre, line + offset, facing) : plot(line + offset, centre, facing);
      if (special === 'mosque') mosque(frame); else if (special === 'warung') warung(frame); else house(frame, width, depth);
      cursor += width + 1.2 + rand() * 1.8;
    }
  };
  const near = MAIN_ROAD.z1 + 1.4 + 0.4;
  row(-FAR, SIDE_ROAD.x0 - 2.5, near, Math.PI, 'x', { [-36]: 'mosque', [-6]: 'warung' });
  row(SIDE_ROAD.x1 + 4, FAR, near, Math.PI, 'x');
  row(-FAR, SIDE_ROAD.x0 - 2.5, -11.8, 0, 'x');
  row(-FAR, SIDE_ROAD.x0 - 2.5, -24.5, 0, 'x');
  row(-FAR, SIDE_ROAD.x0 - 2.5, near + 13, Math.PI, 'x');
  row(-8.5, 7.5, -16.8, Math.PI / 2, 'z');
  row(-FAR, MAIN_ROAD.z0 - 2.5, SIDE_ROAD.x1 + 1.8, -Math.PI / 2, 'z');
  // Trees along the far pavement and around the yard.
  for (let x = -FAR + 4; x < FAR; x += 9 + rand() * 6) if (Math.abs(x - (BOX.x0 + BOX.x1) / 2) > 7) tree(at(x, -0.17, MAIN_ROAD.z1 + 1.2), 0.9 + rand() * 0.4);
  for (const [x, z, size] of [[-12.6, 8.2, 1.1], [-13, -7.6, 1.2], [13.2, -7.8, 1], [7.4, 8.3, 0.85], [-13, 0.4, 1]] as const) tree(at(x, -0.3, z), size);
  // Street lamps on the near pavement and power poles with their cables on the far one.
  const lampPost = kit.mat('#5B6068', { metal: 0.5, rough: 0.4 }), lampHead = kit.mat('#FFF4C9', { emissive: '#FFE8A3', glow: 0.6 });
  for (let x = -FAR + 6; x < FAR; x += 18) {
    // None in front of the office, where they would stand between the camera and the rooms.
    if (x > BOX.x0 - 3 && x < BOX.x1 + 3 || x > -16 && x < 16) continue;
    const z = MAIN_ROAD.z0 - 0.25;
    batch.add(cylinder, lampPost, at(x, 2.9, z, 0, 0.07, 6.4, 0.07));
    batch.add(box, lampPost, at(x, 6.05, z + 0.6, 0, 0.08, 0.08, 1.3));
    batch.add(box, lampHead, at(x, 5.95, z + 1.2, 0, 0.3, 0.1, 0.5));
  }
  const tops: number[] = [];
  for (let x = -FAR + 3; x < FAR; x += 24) {
    if (x > BOX.x0 - 3 && x < BOX.x1 + 3) continue;
    batch.add(cylinder, kit.mat('#8D8A84', { rough: 0.9 }), at(x, 3.4, MAIN_ROAD.z1 + 0.25, 0, 0.13, 7.4, 0.13));
    batch.add(box, kit.mat('#5D5A55'), at(x, 6.9, MAIN_ROAD.z1 + 0.25, 0, 1.4, 0.1, 0.1));
    tops.push(x);
  }
  const cable: number[] = [];
  for (let i = 0; i + 1 < tops.length; i++) {
    if (tops[i + 1] - tops[i] > 30) continue;
    for (const dx of [-0.6, 0, 0.6]) for (let k = 0; k < 8; k++) {
      const a = k / 8, b = (k + 1) / 8, sag = (f: number) => 6.95 - Math.sin(f * Math.PI) * 0.45;
      const xa = tops[i] + (tops[i + 1] - tops[i]) * a, xb = tops[i] + (tops[i + 1] - tops[i]) * b;
      cable.push(xa, sag(a), MAIN_ROAD.z1 + 0.25 + dx * 0.2, xb, sag(b), MAIN_ROAD.z1 + 0.25 + dx * 0.2);
    }
  }
  const wires = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(cable, 3)), new THREE.LineBasicMaterial({ color: '#2A2A2A' }));
  scene.add(wires);
  batch.build(scene, list => mergeGeometries(list, false), true);

  // Vehicles: built facing +z with their wheels on the road.
  const colours: Record<VehicleKind, string[]> = {
    car: ['#C9CED6', '#F4F4F2', '#1E2126', '#9E1B1B', '#2B4C7E'], mpv: ['#E9E9E6', '#8D8F93', '#3A3D43', '#6E1E1E'],
    angkot: ['#1F7AC2', '#2E9D57', '#E3B72C'], bike: ['#C62828', '#1E1E1E', '#1565C0', '#F5F5F5'], truck: ['#E8E6E1'],
  };
  const glass = kit.mat('#1F2A36', { rough: 0.15, metal: 0.3 }), tyre = kit.mat('#17181A', { rough: 0.9 }), rim = kit.mat('#A9ADB3', { metal: 0.7, rough: 0.3 });
  const headlight = kit.mat('#FFF8E1', { emissive: '#FFF3C4', glow: 0.8 }), taillight = kit.mat('#B71C1C', { emissive: '#E53935', glow: 0.6 });
  const wheelGeometry = kit.geo('t-wheel', () => new THREE.CylinderGeometry(1, 1, 1, 14).rotateZ(Math.PI / 2));
  const makeVehicle = (kind: VehicleKind, colour: string) => {
    const group = new THREE.Group();
    const paintMat = kit.mat(colour, { rough: 0.35, metal: 0.35 });
    const part = (material: T.Material, x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const mesh = new THREE.Mesh(box, material); mesh.position.set(x, y, z); mesh.scale.set(sx, sy, sz); mesh.castShadow = true; group.add(mesh); return mesh;
    };
    const wheels: T.Object3D[] = [];
    const wheel = (x: number, z: number, radius: number, width: number) => {
      const holder = new THREE.Group(); holder.position.set(x, radius, z);
      const tire = new THREE.Mesh(wheelGeometry, tyre); tire.scale.set(width, radius, radius); tire.castShadow = true;
      const hub = new THREE.Mesh(box, rim); hub.scale.set(width + 0.02, radius * 0.9, radius * 0.25);
      holder.add(tire, hub); group.add(holder); wheels.push(holder);
    };
    let rider: Human | undefined, radius = 0.33;
    if (kind === 'bike') {
      radius = 0.3;
      part(paintMat, 0, 0.62, 0.05, 0.26, 0.34, 1.05);
      part(kit.mat('#1A1A1A'), 0, 0.84, -0.18, 0.26, 0.08, 0.6);
      part(kit.mat('#3A3A3A', { metal: 0.6 }), 0, 0.98, 0.5, 0.62, 0.04, 0.04);
      part(headlight, 0, 0.88, 0.62, 0.14, 0.1, 0.05);
      part(taillight, 0, 0.75, -0.52, 0.12, 0.06, 0.04);
      wheel(0, 0.62, radius, 0.1); wheel(0, -0.6, radius, 0.12);
      rider = makeHuman(kit, { ...pick(riderLooks), helmet: pick(['#F5F5F5', '#C62828', '#1565C0', '#212121', '#F9A825']) }, { detail: false });
      rider.root.position.set(0, 0.1, -0.18); group.add(rider.root);
    } else if (kind === 'truck') {
      part(paintMat, 0, 1.25, 1.85, 1.95, 1.6, 1.7);
      part(glass, 0, 1.55, 2.71, 1.75, 0.7, 0.04);
      part(kit.mat('#F2C230', { rough: 0.6 }), 0, 1.6, -0.9, 2.1, 2.25, 3.8);
      part(kit.mat('#2B2B2B'), 0, 0.55, 0, 1.6, 0.25, 5.4);
      part(headlight, 0.7, 0.8, 2.71, 0.3, 0.16, 0.04); part(headlight, -0.7, 0.8, 2.71, 0.3, 0.16, 0.04);
      for (const z of [1.9, -1.4, -2.3]) { wheel(0.88, z, 0.42, 0.3); wheel(-0.88, z, 0.42, 0.3); }
      radius = 0.42;
    } else {
      const tall = kind === 'angkot', mpv = kind === 'mpv';
      const length = kind === 'car' ? 4.2 : mpv ? 4.5 : 4.1, bodyHeight = tall ? 1.5 : mpv ? 0.72 : 0.62;
      part(paintMat, 0, 0.28 + bodyHeight / 2, 0, 1.76, bodyHeight, length);
      if (tall) {
        part(glass, 0, 1.45, -0.35, 1.78, 0.45, 2.7);
        part(kit.mat('#F7F7F2'), 0, 0.9, 0, 1.78, 0.12, length + 0.02);
        part(glass, 0, 1.4, length / 2 + 0.01, 1.6, 0.6, 0.04);
        part(paintMat, 0, 2.08, 0, 1.6, 0.08, length - 0.3);
      } else {
        const cabin = mpv ? 3.0 : 2.2, cabinHeight = mpv ? 0.68 : 0.55, top = 0.28 + bodyHeight;
        part(glass, 0, top + cabinHeight / 2, mpv ? -0.35 : -0.25, 1.6, cabinHeight, cabin);
        part(paintMat, 0, top + cabinHeight + 0.03, mpv ? -0.4 : -0.3, 1.62, 0.07, cabin - 0.25);
      }
      part(kit.mat('#2E3136'), 0, 0.33, length / 2 + 0.02, 1.7, 0.2, 0.1);
      part(kit.mat('#2E3136'), 0, 0.33, -length / 2 - 0.02, 1.7, 0.2, 0.1);
      for (const x of [-0.62, 0.62]) { part(headlight, x, 0.6, length / 2 + 0.01, 0.34, 0.14, 0.04); part(taillight, x, 0.62, -length / 2 - 0.01, 0.3, 0.14, 0.04); }
      const axle = length / 2 - 0.85;
      for (const z of [axle, -axle]) { wheel(0.84, z, radius, 0.24); wheel(-0.84, z, radius, 0.24); }
    }
    return { group, wheels, rider, radius };
  };
  const riderLooks: HumanLook[] = [
    { skin: '#C68B5E', hair: '#111', top: '#2F4F6F', bottom: '#2A2A2A', shoes: '#222', longSleeves: true },
    { skin: '#D9A47A', hair: '#111', top: '#7B1E3A', bottom: '#333', shoes: '#333', female: true, longSleeves: true },
    { skin: '#B97E53', hair: '#111', top: '#1E7D4F', bottom: '#3B3B3B', shoes: '#2A2A2A' },
    { skin: '#C9925F', hair: '#111', top: '#F2B705', bottom: '#2B2B2B', shoes: '#1E1E1E', longSleeves: true },
  ];

  const traffic = makeTraffic();
  const rides: Ride[] = traffic.map(vehicle => {
    const built = makeVehicle(vehicle.kind, pick(colours[vehicle.kind]));
    scene.add(built.group);
    return { vehicle, ...built };
  });
  // Parked: three cars in the bays and a row of motorbikes in front of the office.
  const parked: T.Group[] = [];
  for (const z of [-4.0, -1.2, 4.4]) { const car = makeVehicle(pick(['car', 'mpv'] as const), pick(colours.car)); car.group.position.set(12.9, -0.3, z); car.group.rotation.y = -Math.PI / 2; parked.push(car.group); }
  for (let i = 0; i < 6; i++) {
    const bike = makeVehicle('bike', pick(colours.bike));
    if (bike.rider) bike.group.remove(bike.rider.root);
    bike.group.position.set(-9.2 + i * 1.05, -0.3, 8.4); bike.group.rotation.y = Math.PI + 0.25; parked.push(bike.group);
  }
  parked.forEach(group => scene.add(group));

  // Neighbours: walking the pavements (to and fro), and two at the warung.
  const people: HumanLook[] = [
    { skin: '#C68B5E', hair: '#111', top: '#E3E7EA', bottom: '#2F3B4C', shoes: '#222' },
    { skin: '#D9A47A', hair: '#111', top: '#9C6B98', bottom: '#4A4458', shoes: '#4A3A2F', hijab: '#5D7A9B', female: true, longSleeves: true, tunic: true },
    { skin: '#B97E53', hair: '#6B6B6B', top: '#F5F5F0', bottom: '#5E5040', shoes: '#3B2F25', hairStyle: 'neat' },
    { skin: '#DDAA80', hair: '#111', top: '#E07A5F', bottom: '#2E3440', shoes: '#F5F5F5', hijab: '#F2CC8F', female: true, longSleeves: true },
    { skin: '#C9925F', hair: '#111', top: '#3D5A80', bottom: '#2A2A2A', shoes: '#1E1E1E' },
    { skin: '#D39B6E', hair: '#141416', top: '#81B29A', bottom: '#3D405B', shoes: '#4B3A2F', hairStyle: 'long', female: true },
  ];
  const pavementNear = MAIN_ROAD.z0 - 1.0, pavementFar = MAIN_ROAD.z1 + 0.75;
  const walkers: Walker[] = [
    { axis: 'x', at: pavementNear, from: -55, to: SIDE_ROAD.x0 - 2.5, speed: 1.25, offset: 10 },
    { axis: 'x', at: pavementNear, from: -50, to: SIDE_ROAD.x0 - 2.5, speed: 1.1, offset: 61 },
    { axis: 'x', at: pavementFar, from: -55, to: SIDE_ROAD.x0 - 2.5, speed: 1.3, offset: 30 },
    { axis: 'x', at: pavementFar, from: -45, to: SIDE_ROAD.x0 - 2.5, speed: 1.0, offset: 75 },
    { axis: 'z', at: SIDE_ROAD.x1 + 0.7, from: -50, to: MAIN_ROAD.z0 - 2.5, speed: 1.2, offset: 20 },
  ].map((walker, index) => {
    const human = makeHuman(kit, people[index % people.length], { detail: false });
    scene.add(human.root);
    return { ...walker, axis: walker.axis as 'x' | 'z', human, seed: index * 1.7 };
  });
  const sitters = warungSpots.map((spot, index) => {
    const human = makeHuman(kit, index ? people[2] : people[5], { detail: false });
    // In the warung's own frame (facing the road): its rotation comes from the frame.
    const holder = new THREE.Group();
    holder.matrixAutoUpdate = false; holder.matrix.copy(spot.frame);
    human.root.position.set(spot.x, spot.seated ? -0.02 : 0, spot.z);
    holder.add(human.root); scene.add(holder);
    return { human, seated: spot.seated };
  });

  return {
    update: (dt: number, t: number) => {
      if (!options.reduced) stepTraffic(traffic, dt);
      for (const ride of rides) {
        const where = positionOf(ride.vehicle);
        ride.group.position.set(where.x, -0.31, where.z);
        ride.group.rotation.y = headingOf(ride.vehicle.lane);
        for (const wheel of ride.wheels) wheel.rotation.x += (ride.vehicle.v * dt) / ride.radius;
        if (ride.rider) poseHuman(ride.rider, 'ride', t, 0, true);
      }
      for (const walker of walkers) {
        const length = walker.to - walker.from;
        const u = options.reduced ? length / 2 : ((t * walker.speed + walker.offset) % (2 * length) + 2 * length) % (2 * length);
        const forward = u < length;
        const c = forward ? walker.from + u : walker.to - (u - length);
        walker.human.root.position.set(walker.axis === 'x' ? c : walker.at, -0.17, walker.axis === 'x' ? walker.at : c);
        walker.human.root.rotation.y = walker.axis === 'x' ? (forward ? Math.PI / 2 : -Math.PI / 2) : (forward ? 0 : Math.PI);
        poseHuman(walker.human, options.reduced ? 'stand' : 'walk', t, walker.seed, options.reduced);
      }
      sitters.forEach((sitter, index) => poseHuman(sitter.human, sitter.seated ? 'sit' : 'talk', t, index + 1, options.reduced));
      flag.rotation.y = options.reduced ? 0.2 : 0.2 + Math.sin(t * 1.3) * 0.25;
    },
  };
}
