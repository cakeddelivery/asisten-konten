import type * as T from 'three';
import { divisions, type Crew, type CrewState } from '@/lib/virtual-office';
import { BUILDING, DESK, ENTRANCE, centreOf, deskOf, rooms, route, seatOf, spotsFor, standOf, visitorOf, walls, type P, type Spot } from '@/lib/office-layout';
import { makeHuman, makeKit, poseHuman, type Human, type HumanLook, type Kit, type Pose } from './office-people';
import { BRAND, BRAND_FONT, buildTown, drawMonogram, makeSignbox } from './office-town';
import { clampOfficeDistance, dragPolar, dragTurn, pinchDistance, wheelDistance } from '@/lib/office-gesture';

// THE 3D OFFICE behind components/virtual-office.tsx, in plain three.js. The ASIKO office building, seen from above
// like a doll's house (the outer walls facing the camera drop away): a corridor through the middle and one glass-
// walled room per division (lib/office-layout.ts), plus the server room with the PC connector and the lobby with
// the pantry. Around it the neighbourhood with its roads and traffic (office-town.ts). The team members
// (office-people.ts) work at their desks while their step of the production line is busy, wander to the pantry or
// the window when idle, carry finished work through the corridor to the next division's room, and wave for help
// with a red ring when something blocks them. The habits and the state colours follow Hermes3D's office (MIT,
// github.com/iamlukethedev/Hermes3D), whose furniture models are in public/office-assets.

const looks: Record<string, HumanLook> = {
  raka: { skin: '#C68B5E', hair: '#18181B', top: '#F3F1EA', overshirt: '#5B6B3A', bottom: '#2F3B4C', shoes: '#26282C' },
  sari: { skin: '#D9A47A', hair: '#18181B', top: '#F5F1EA', bottom: '#5E5470', shoes: '#3B3036', hijab: '#D9A3A6', female: true, longSleeves: true, tunic: true },
  bima: { skin: '#C9925F', hair: '#111114', top: '#22252B', bottom: '#3B4A5E', shoes: '#1F2937', glasses: true },
  dewi: { skin: '#D39B6E', hair: '#141416', top: '#7FA6CF', bottom: '#2E3440', shoes: '#4B3A2F', hairStyle: 'long', female: true, longSleeves: true },
  joko: { skin: '#B97E53', hair: '#6B6B6B', top: '#8A5426', batik: true, bottom: '#3A3A3A', shoes: '#2A221C', hairStyle: 'neat' },
  laras: { skin: '#DDAA80', hair: '#18181B', top: '#EFE3CC', bottom: '#7A6A58', shoes: '#5A4636', hijab: '#C9B48C', female: true, longSleeves: true, tunic: true },
};
const stateColor: Record<CrewState, string> = { working: '#22C55E', idle: '#F59E0B', attention: '#FB923C', error: '#EF4444', away: '#94A3B8' };

type Agent = {
  // `holder` moves (with the ring and the labels on it); `human.root` inside it turns.
  id: string; holder: T.Group; human: Human; ring: T.Mesh; ringMat: T.MeshBasicMaterial; label: T.Sprite; bubble: T.Sprite;
  lamp: T.MeshStandardMaterial; screen: T.MeshStandardMaterial;
  pos: P; yaw: number; path: P[]; after?: () => void; posture: 'seated' | 'standing'; activity?: Pose; busyUntil: number; nextWander: number; errand: boolean;
};
export type OfficeHandle = { dispose: () => void; handoff: (from: string, to: string) => void; turn: (step: number) => void; zoom: (step: number) => void; focus: (id: string | null) => void };

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function fit(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(cut + '…').width > max) cut = cut.slice(0, -1);
  return cut + '…';
}
// The speech bubble of one agent: dark, with a border in the colour of its state (as in Hermes3D).
function paintBubble(ctx: CanvasRenderingContext2D, text: string, state: CrewState) {
  ctx.clearRect(0, 0, 512, 120);
  ctx.font = `700 34px ${BRAND_FONT}`;
  const shown = fit(ctx, (state === 'error' ? '! ' : '') + text, 440);
  const width = Math.min(500, ctx.measureText(shown).width + 56);
  const x = (512 - width) / 2;
  rounded(ctx, x, 8, width, 76, 26);
  ctx.fillStyle = state === 'error' ? 'rgba(58,16,22,.94)' : state === 'attention' ? 'rgba(58,34,10,.94)' : state === 'working' ? 'rgba(20,42,26,.92)' : 'rgba(26,32,48,.92)';
  ctx.fill();
  ctx.lineWidth = 5; ctx.strokeStyle = stateColor[state]; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(246, 84); ctx.lineTo(256, 104); ctx.lineTo(266, 84); ctx.closePath();
  ctx.fillStyle = stateColor[state]; ctx.fill();
  ctx.fillStyle = '#F8FAFC'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(shown, 256, 47);
}

// What hangs on each division's board.
function drawBoard(id: string, color: string, name: string) {
  return (ctx: CanvasRenderingContext2D) => {
    const W = 512, H = 320;
    ctx.fillStyle = '#FBFBF8'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = color; ctx.fillRect(0, 0, W, 46);
    ctx.fillStyle = '#FFFFFF'; ctx.font = `800 26px ${BRAND_FONT}`; ctx.textBaseline = 'middle'; ctx.fillText(name.toUpperCase(), 18, 25);
    ctx.lineWidth = 4;
    switch (id) {
      case 'raka': {
        ctx.strokeStyle = '#D0D4DA'; for (let y = 90; y < 300; y += 50) { ctx.beginPath(); ctx.moveTo(30, y); ctx.lineTo(480, y); ctx.stroke(); }
        ctx.strokeStyle = color; ctx.lineWidth = 7; ctx.beginPath();
        [[40, 270], [110, 250], [180, 258], [250, 200], [320, 180], [390, 120], [470, 80]].forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.stroke();
        ctx.fillStyle = '#181A1F'; ctx.font = `700 22px ${BRAND_FONT}`; ctx.fillText('#viral  #fyp  #racun', 40, 300);
        break;
      }
      case 'sari':
        ['#FFE680', '#FFB3C7', '#B3E5FC', '#C8F7C5', '#FFE680', '#FFB3C7'].forEach((note, i) => {
          const x = 30 + (i % 3) * 160, y = 70 + Math.floor(i / 3) * 120;
          ctx.fillStyle = note; ctx.fillRect(x, y, 130, 100);
          ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = 3;
          for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.moveTo(x + 14, y + 28 + k * 24); ctx.lineTo(x + 116 - k * 18, y + 28 + k * 24); ctx.stroke(); }
        });
        break;
      case 'bima':
        ['#2B2D42', '#8D99AE', '#EF233C', '#F4A261', '#2A9D8F', '#E9C46A'].forEach((swatch, i) => { ctx.fillStyle = swatch; ctx.fillRect(30 + i * 76, 70, 64, 64); });
        for (let i = 0; i < 4; i++) { ctx.strokeStyle = '#181A1F'; ctx.lineWidth = 3; ctx.strokeRect(30 + i * 116, 165, 100, 120); ctx.fillStyle = '#E4E7EB'; ctx.fillRect(36 + i * 116, 171, 88, 70); }
        break;
      case 'dewi':
        [0.92, 0.64, 0.35, 0.12].forEach((done, i) => {
          const y = 80 + i * 58;
          ctx.fillStyle = '#E4E7EB'; ctx.fillRect(30, y, 380, 30);
          ctx.fillStyle = color; ctx.fillRect(30, y, 380 * done, 30);
          ctx.fillStyle = '#181A1F'; ctx.font = `700 22px ${BRAND_FONT}`; ctx.fillText(Math.round(done * 100) + '%', 425, y + 16);
        });
        break;
      case 'joko':
        ['#8B5CF6', '#10B981', '#0EA5E9', '#F59E0B'].forEach((track, i) => {
          const y = 75 + i * 58;
          ctx.fillStyle = '#2B2D35'; ctx.fillRect(20, y, 472, 40);
          for (let k = 0; k < 5; k++) { ctx.fillStyle = track; ctx.fillRect(28 + k * 94 + (i * 17) % 30, y + 6, 70 - (k * 13) % 25, 28); }
        });
        ctx.fillStyle = '#EF4444'; ctx.fillRect(300, 64, 4, 250);
        break;
      default:
        for (let i = 0; i < 14; i++) {
          const x = 24 + (i % 7) * 68, y = 70 + Math.floor(i / 7) * 120;
          ctx.fillStyle = '#E4E7EB'; ctx.fillRect(x, y, 58, 100);
          ctx.fillStyle = ['#FE2C55', '#25F4EE', color][i % 3]; ctx.fillRect(x + 8, y + 10, 42, 56);
          ctx.fillStyle = '#181A1F'; ctx.font = `700 16px ${BRAND_FONT}`; ctx.fillText(String(i + 1), x + 8, y + 84);
        }
    }
  };
}

export async function createOffice(host: HTMLElement, crewRef: { current: Crew[] }, events: { select: (id: string | null) => void; reduced: boolean; touch: boolean; gestureUsed?: () => void }): Promise<OfficeHandle> {
  const THREE = await import('three');
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  // The signs are drawn in the brand font: wait for it (briefly) so the canvases don't fall back.
  await Promise.race([document.fonts?.load(`800 40px ${BRAND_FONT}`).catch(() => undefined), new Promise(done => setTimeout(done, 1500))]);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: events.touch ? 'low-power' : 'default' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, events.touch ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  renderer.domElement.className = 'office-canvas';
  host.append(renderer.domElement);

  const kit: Kit = makeKit(THREE);
  const scene = new THREE.Scene();
  const sky = new THREE.Color('#CFE4F2');
  scene.background = sky;
  scene.fog = new THREE.Fog(sky, 70, 170);
  const camera = new THREE.PerspectiveCamera(34, 1, 0.3, 320);
  const home = new THREE.Vector3(1.5, 0.4, 4);
  const target = home.clone();
  const view = { aimTurn: 0, turned: 0, aimDistance: 32, aimPolar: 0.92, focus: null as string | null };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (run: () => void, ms: number) => { const id = setTimeout(() => { timers.delete(id); run(); }, ms); timers.add(id); };

  // Daylight: a soft sky, a warm sun with shadows over the office, and a little bounce light.
  scene.add(new THREE.HemisphereLight(0xe3efff, 0x7a6a55, 1.5));
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
  sun.position.set(16, 26, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(events.touch ? 1024 : 2048, events.touch ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 15, bottom: -15, near: 2, far: 80 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const bounce = new THREE.DirectionalLight(0xffe2c4, 0.45);
  bounce.position.set(-12, 8, -6);
  scene.add(bounce);

  const unit = kit.geo('o-box', () => new THREE.BoxGeometry(1, 1, 1));
  const flat = kit.geo('o-plane', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
  const block = (size: [number, number, number], material: T.Material, at: [number, number, number], parent: T.Object3D = scene, cast = true) => {
    const mesh = new THREE.Mesh(unit, material);
    mesh.scale.set(...size); mesh.position.set(...at);
    mesh.castShadow = cast; mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const floorPiece = (material: T.Material, x0: number, x1: number, z0: number, z1: number, y = 0.004) => {
    const mesh = new THREE.Mesh(flat, material);
    mesh.scale.set(x1 - x0, 1, z1 - z0); mesh.position.set((x0 + x1) / 2, y, (z0 + z1) / 2); mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  };

  // The neighbourhood first: roads, houses, traffic and people.
  const town = await buildTown(kit, scene, { reduced: events.reduced });

  // The building's base and floors: oak in the division rooms, stone tiles in the corridor and the lobby.
  block([BUILDING.x1 - BUILDING.x0 + 0.4, 0.32, BUILDING.z1 - BUILDING.z0 + 0.4], kit.mat('#8F8B84', { rough: 0.9 }), [0, -0.16, 0], scene, false);
  block([ENTRANCE.x1 - ENTRANCE.x0 + 1, 0.16, 0.7], kit.mat('#A39E95'), [(ENTRANCE.x0 + ENTRANCE.x1) / 2, -0.08, BUILDING.z1 + 0.45], scene, false);
  const tileMaterial = (key: string, base: string, line: string, size: number, repeat: [number, number]) => kit.mat('#FFFFFF', { rough: 0.55, map: kit.texture(key, size, size, ctx => {
    ctx.fillStyle = base; ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = line; ctx.lineWidth = 2; ctx.strokeRect(1, 1, size - 2, size - 2);
  }, repeat) });
  const oak = kit.mat('#FFFFFF', { rough: 0.6, map: kit.texture('oak', 256, 256, ctx => {
    const tones = ['#C9A27A', '#BF9670', '#D2AC84', '#B88E66'];
    for (let row = 0; row < 8; row++) {
      for (let piece = 0; piece < 3; piece++) {
        ctx.fillStyle = tones[(row * 3 + piece) % tones.length];
        const x = ((row % 2) * 43 + piece * 128) % 256;
        ctx.fillRect(x, row * 32, 128, 32); if (x + 128 > 256) ctx.fillRect(x - 256, row * 32, 128, 32);
      }
      ctx.fillStyle = 'rgba(80,52,28,.35)'; ctx.fillRect(0, row * 32, 256, 2);
    }
  }, [2.2, 2.2]) });
  floorPiece(tileMaterial('corridor', '#D9D6D0', '#C3BFB7', 128, [22, 2.4]), BUILDING.x0, BUILDING.x1, -BUILDING.corridor, BUILDING.corridor);
  for (const room of rooms) {
    const z0 = room.back ? BUILDING.z0 : BUILDING.corridor, z1 = room.back ? -BUILDING.corridor : BUILDING.z1;
    const material = room.kind === 'division' ? oak : room.kind === 'server' ? tileMaterial('server-floor', '#9CA3AF', '#868D99', 64, [9, 9]) : tileMaterial('lobby-floor', '#EDE6DA', '#D8CFC0', 128, [6, 6]);
    floorPiece(material, room.x0, room.x1, z0, z1);
  }

  // Outer walls (solid, with windows) and the glass walls of the rooms and the corridor. The outer walls that face
  // the camera drop to a low parapet so the rooms stay visible from every side.
  type Outer = { group: T.Group; normal: T.Vector3; windows: T.Object3D[] };
  const outers: Outer[] = [];
  const wallPaint = kit.mat('#F1ECE2', { rough: 0.9 }), cap = kit.mat('#C9C2B4');
  const windowGlass = kit.mat('#8FB8D4', { rough: 0.1, metal: 0.3, emissive: '#9CC8E6', glow: 0.25 }), windowFrame = kit.mat('#3E4349', { metal: 0.4, rough: 0.4 });
  const glass = kit.mat('#CFE7F2', { opacity: 0.14, rough: 0.05 }), frameDark = kit.mat('#4A4F57', { metal: 0.5, rough: 0.35 }), alu = kit.mat('#B9C0C8', { metal: 0.6, rough: 0.35 });
  const doorAt = (gaps: { at: number; width: number }[], from: number, to: number) => {
    // The solid stretches of a wall between its door gaps.
    const cuts = gaps.map(gap => [gap.at - gap.width / 2, gap.at + gap.width / 2]).sort((a, b) => a[0] - b[0]);
    const stretches: [number, number][] = [];
    let cursor = from;
    for (const [a, b] of cuts) { if (a > cursor) stretches.push([cursor, a]); cursor = b; }
    if (cursor < to) stretches.push([cursor, to]);
    return stretches;
  };
  const H = BUILDING.height;
  for (const wall of walls) {
    const alongX = wall.z0 === wall.z1;
    const from = alongX ? Math.min(wall.x0, wall.x1) : Math.min(wall.z0, wall.z1), to = alongX ? Math.max(wall.x0, wall.x1) : Math.max(wall.z0, wall.z1);
    const fixed = alongX ? wall.z0 : wall.x0;
    const piece = (a: number, b: number, y: number, height: number, depth: number, material: T.Material, parent: T.Object3D, cast = true) =>
      block(alongX ? [b - a, height, depth] : [depth, height, b - a], material, alongX ? [(a + b) / 2, y, fixed] : [fixed, y, (a + b) / 2], parent, cast);
    if (wall.outer) {
      const group = new THREE.Group();
      const normal = alongX ? new THREE.Vector3(0, 0, Math.sign(fixed)) : new THREE.Vector3(Math.sign(fixed), 0, 0);
      const windows: T.Object3D[] = [];
      for (const [a, b] of doorAt(wall.gaps, from - 0.1, to + 0.1)) {
        piece(a, b, H / 2, H, 0.22, wallPaint, group);
        piece(a, b, H + 0.04, 0.08, 0.3, cap, group);
        // Windows every 2.75 m, between the room walls.
        for (let c = Math.ceil((a + 1.4) / 2.75) * 2.75 - 1.375; c < b - 1; c += 2.75) {
          if (c - 0.85 < a || c + 0.85 > b) continue;
          windows.push(piece(c - 0.85, c + 0.85, 1.65, 1.35, 0.26, windowGlass, group, false), piece(c - 0.92, c + 0.92, 0.92, 0.08, 0.3, windowFrame, group, false));
        }
      }
      if (wall.gaps.length) for (const gap of wall.gaps) {
        // The entrance: a glass sliding door, open, and a header above it.
        piece(gap.at - gap.width / 2, gap.at + gap.width / 2, H - 0.3, 0.6, 0.22, wallPaint, group);
        piece(gap.at - gap.width / 2 - 0.05, gap.at - gap.width / 2 + 0.55, 1.2, 2.4, 0.06, glass, group, false);
        piece(gap.at + gap.width / 2 - 0.55, gap.at + gap.width / 2 + 0.05, 1.2, 2.4, 0.06, glass, group, false);
      }
      scene.add(group);
      outers.push({ group, normal, windows });
    } else {
      // Glass: a dark skirting, the pane, mullions and a top rail; along the corridor a band in the room's colour.
      for (const [a, b] of doorAt(wall.gaps, from, to)) {
        piece(a, b, 0.05, 0.1, 0.08, frameDark, scene, false);
        piece(a, b, 1.3, 2.4, 0.03, glass, scene, false);
        piece(a, b, 2.53, 0.06, 0.06, alu, scene, false);
        for (const m of [a, b]) piece(m - 0.02, m + 0.02, 1.28, 2.5, 0.05, alu, scene, false);
        if (alongX) {
          const side = fixed < 0;
          for (const room of rooms.filter(item => item.back === side)) {
            const lo = Math.max(a, room.x0 + 0.05), hi = Math.min(b, room.x1 - 0.05);
            if (hi - lo < 0.1) continue;
            const color = room.kind === 'division' ? divisions.find(item => item.id === room.id)!.color : room.kind === 'server' ? '#64748B' : BRAND.orange;
            piece(lo, hi, 1.12, 0.22, 0.05, kit.mat(color, { opacity: 0.75 }), scene, false);
          }
        }
      }
      for (const gap of wall.gaps) {
        // Door frame and, above the door on both sides, the room's name plate.
        piece(gap.at - gap.width / 2 - 0.035, gap.at - gap.width / 2 + 0.035, 1.28, 2.5, 0.1, frameDark, scene, false);
        piece(gap.at + gap.width / 2 - 0.035, gap.at + gap.width / 2 + 0.035, 1.28, 2.5, 0.1, frameDark, scene, false);
        piece(gap.at - gap.width / 2, gap.at + gap.width / 2, 2.25, 0.08, 0.1, frameDark, scene, false);
        const room = rooms.find(item => item.doorX === gap.at && item.back === fixed < 0);
        if (room && alongX) {
          const color = room.kind === 'division' ? divisions.find(item => item.id === room.id)!.color : room.kind === 'server' ? '#64748B' : BRAND.orange;
          const plate = kit.texture(`plate-${room.id}`, 384, 96, ctx => {
            rounded(ctx, 2, 2, 380, 92, 16); ctx.fillStyle = BRAND.charcoal; ctx.fill();
            ctx.fillStyle = color; ctx.fillRect(18, 24, 10, 48);
            ctx.fillStyle = '#FFFFFF'; ctx.font = `800 30px ${BRAND_FONT}`; ctx.textBaseline = 'middle';
            ctx.fillText(fit(ctx, room.name.replace('Divisi ', ''), 330), 42, 50);
          });
          const sign = new THREE.Mesh(kit.geo('o-plate', () => new THREE.PlaneGeometry(1.2, 0.3)), new THREE.MeshBasicMaterial({ map: plate, toneMapped: false, side: THREE.DoubleSide }));
          sign.position.set(gap.at, 2.4, fixed + (fixed < 0 ? 0.07 : -0.07));
          if (fixed > 0) sign.rotation.y = Math.PI;
          scene.add(sign);
        }
      }
    }
  }

  // The rooftop signbox over the back wall, and one over the entrance canopy, in the brand colours.
  const roofSign = makeSignbox(kit, 8.4, 1.75, 0.45);
  roofSign.position.set(-1.5, H + 1.55, BUILDING.z0 + 0.15);
  for (const x of [-4.6, 1.6]) block([0.12, 0.7, 0.12], frameDark, [x, H + 0.35 - 1.55, 0], roofSign);
  scene.add(roofSign);
  // Seen from behind, with the back wall down, the rooftop sign would hide the rooms behind it.
  const backWall = outers.find(outer => outer.normal.z < 0)!;
  const entranceX = (ENTRANCE.x0 + ENTRANCE.x1) / 2;
  block([3.6, 0.16, 1.7], kit.mat('#2B2E34', { metal: 0.3, rough: 0.5 }), [entranceX, H - 0.2, BUILDING.z1 + 0.85]);
  const canopySign = makeSignbox(kit, 3.2, 0.66, 0.22);
  canopySign.position.set(entranceX, H + 0.25, BUILDING.z1 + 1.55);
  scene.add(canopySign);

  // Furniture models (from Hermes3D), each scaled to real size and stood on the floor.
  const loader = new GLTFLoader();
  const models = new Map<string, T.Object3D>();
  const names = ['desk', 'chairDesk', 'computerScreen', 'bookcaseClosed', 'pottedPlant', 'plantSmall1', 'loungeSofa', 'tableCoffee', 'kitchenCabinet', 'kitchenCoffeeMachine', 'kitchenFridgeSmall', 'lampRoundFloor', 'tableRound'];
  await Promise.all(names.map(name => loader.loadAsync(`/office-assets/models/furniture/${name}.glb`)
    .then(gltf => { models.set(name, gltf.scene); }).catch(() => undefined)));
  const place = (name: string, scale: number | [number, number, number], at: [number, number, number], turn = 0, tint?: string) => {
    const model = models.get(name);
    if (!model) return undefined;
    const item = model.clone(true);
    item.traverse(child => {
      const mesh = child as T.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true; mesh.receiveShadow = true;
      if (tint) {
        const material = (mesh.material as T.MeshStandardMaterial).clone();
        material.color.lerp(new THREE.Color(tint), 0.7);
        mesh.material = material;
      }
    });
    const holder = new THREE.Group();
    item.scale.set(...(typeof scale === 'number' ? [scale, scale, scale] as [number, number, number] : scale));
    holder.add(item);
    // Centre the model on its spot with its base on the floor (the models' own origins sit at a corner).
    const bounds = new THREE.Box3().setFromObject(item);
    item.position.set(-(bounds.min.x + bounds.max.x) / 2, -bounds.min.y, -(bounds.min.z + bounds.max.z) / 2);
    holder.position.set(...at);
    holder.rotation.y = turn;
    scene.add(holder);
    return holder;
  };
  const DESK_TOP = 0.75;

  // Each division's room: a rug in its colour, the desk with a monitor, keyboard and lamp, the chair, its board on
  // a stand, a bookcase, plants, its name on the floor, and one thing of its trade.
  const lamps = new Map<string, T.MeshStandardMaterial>(), screens = new Map<string, T.MeshStandardMaterial>();
  for (const division of divisions) {
    const room = rooms.find(item => item.id === division.id)!;
    const cx = centreOf(room), desk = deskOf(room.id), back = room.back ? 1 : -1;
    const wallZ = room.back ? BUILDING.z0 : BUILDING.z1, doorSideZ = room.back ? -BUILDING.corridor : BUILDING.corridor;
    const rug = new THREE.Mesh(flat, kit.mat('#FFFFFF', { rough: 1, map: kit.texture(`rug-${room.id}`, 320, 256, ctx => {
      ctx.fillStyle = '#EDE6DA'; ctx.fillRect(0, 0, 320, 256);
      ctx.fillStyle = division.color; ctx.globalAlpha = 0.28; ctx.fillRect(0, 0, 320, 256); ctx.globalAlpha = 1;
      ctx.strokeStyle = division.color; ctx.lineWidth = 12; ctx.strokeRect(14, 14, 292, 228);
    }) }));
    rug.scale.set(3.1, 1, 2.6); rug.position.set(cx, 0.008, desk.z - 0.35); rug.receiveShadow = true; scene.add(rug);
    const label = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: kit.texture(`floor-${room.id}`, 640, 120, ctx => {
      ctx.fillStyle = division.color; ctx.font = `800 54px ${BRAND_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(division.division.toUpperCase(), 320, 62);
    }) }));
    label.scale.set(3.2, 1, 0.6); label.position.set(cx - 0.6, 0.012, doorSideZ + (room.back ? -0.55 : 0.55)); scene.add(label);

    place('desk', [1.98, 1.95, 1.98], [desk.x, 0, desk.z], 0, '#8B5E32') ?? block([DESK.width, DESK_TOP, DESK.depth], kit.mat('#8B5E32'), [desk.x, DESK_TOP / 2, desk.z]);
    place('chairDesk', [1.35, 2.1, 1.35], [desk.x, 0, desk.z - 0.82], 0, '#4A5568');
    place('computerScreen', 1.6, [desk.x, DESK_TOP, desk.z + 0.2], Math.PI, '#363C58');
    // The monitor's screen, lit while the division works.
    const screen = kit.mat('#0F1726', { emissive: division.color, glow: 0, unique: true });
    const glow = new THREE.Mesh(kit.geo('o-screen', () => new THREE.PlaneGeometry(0.56, 0.32)), screen);
    glow.position.set(desk.x, DESK_TOP + 0.27, desk.z + 0.13); glow.rotation.y = Math.PI; scene.add(glow);
    screens.set(division.id, screen);
    block([0.46, 0.02, 0.15], kit.mat('#2A2D34'), [desk.x, DESK_TOP + 0.01, desk.z - 0.22]);
    block([0.06, 0.025, 0.1], kit.mat('#2A2D34'), [desk.x + 0.36, DESK_TOP + 0.012, desk.z - 0.22]);
    const mug = new THREE.Mesh(kit.geo('o-mug', () => new THREE.CylinderGeometry(0.04, 0.035, 0.1, 12)), kit.mat(division.color));
    mug.position.set(desk.x - 0.52, DESK_TOP + 0.05, desk.z - 0.1); mug.castShadow = true; scene.add(mug);
    // The desk lamp: its bulb glows in the division's colour while it works.
    block([0.03, 0.38, 0.03], frameDark, [desk.x + 0.58, DESK_TOP + 0.19, desk.z + 0.3]);
    const lamp = kit.mat('#E5E7EB', { emissive: division.color, glow: 0, unique: true });
    const shade = new THREE.Mesh(kit.geo('o-shade', () => new THREE.ConeGeometry(0.11, 0.13, 14, 1, true)), lamp);
    shade.position.set(desk.x + 0.58, DESK_TOP + 0.4, desk.z + 0.3); scene.add(shade);
    lamps.set(division.id, lamp);
    // The board on its stand, by the side wall, facing into the room.
    const boardX = room.x0 + 0.45;
    const board = new THREE.Mesh(kit.geo('o-board', () => new THREE.PlaneGeometry(1.6, 1.0)), kit.mat('#FFFFFF', { rough: 0.5, map: kit.texture(`board-${room.id}`, 512, 320, drawBoard(room.id, division.color, division.division.replace('Divisi ', ''))) }));
    board.position.set(boardX + 0.03, 1.45, desk.z); board.rotation.y = Math.PI / 2; board.castShadow = true; scene.add(board);
    block([0.05, 1.1, 1.7], frameDark, [boardX, 1.45, desk.z]);
    for (const dz of [-0.75, 0.75]) block([0.05, 1.0, 0.05], frameDark, [boardX, 0.5, desk.z + dz]);
    place('bookcaseClosed', [2.1, 2.2, 2.1], [room.x1 - 0.4, 0, desk.z + 0.9 * back], -Math.PI / 2, '#5C3520');
    place('pottedPlant', [1.8, 2.4, 1.8], [room.x0 + 0.45, 0, wallZ + 0.5 * back]);
    // One thing of the division's trade.
    switch (room.id) {
      case 'raka': {
        const globe = new THREE.Mesh(kit.geo('o-globe', () => new THREE.SphereGeometry(0.18, 18, 12)), kit.mat('#3A7CA5', { rough: 0.4 }));
        globe.position.set(cx - 1.2, 1.0, desk.z - 1.2); globe.castShadow = true; scene.add(globe);
        block([0.4, 0.8, 0.4], kit.mat('#6B4A32'), [cx - 1.2, 0.4, desk.z - 1.2]);
        break;
      }
      case 'bima': {
        // A camera on a tripod and a softbox.
        for (const [dx, dz] of [[0.18, 0], [-0.09, 0.16], [-0.09, -0.16]]) { const leg = block([0.025, 1.35, 0.025], frameDark, [cx - 1.5 + dx / 2, 0.66, desk.z - 1.3 + dz / 2]); leg.rotation.set(dz * 0.8, 0, -dx * 0.8); }
        block([0.22, 0.14, 0.12], kit.mat('#1E1E22'), [cx - 1.5, 1.38, desk.z - 1.3]);
        block([0.03, 1.6, 0.03], frameDark, [cx + 1.1, 0.8, desk.z - 1.5]);
        block([0.6, 0.6, 0.12], kit.mat('#FFFFFF', { emissive: '#FFFFFF', glow: 0.5 }), [cx + 1.1, 1.75, desk.z - 1.5]);
        break;
      }
      case 'dewi':
        place('computerScreen', 1.6, [desk.x - 0.45, DESK_TOP, desk.z + 0.25], Math.PI - 0.35, '#363C58');
        block([0.5, 0.5, 0.4], kit.mat('#1F2329'), [desk.x + 0.95, 0.25, desk.z - 0.1]);
        break;
      case 'joko':
        for (const dx of [-0.95, 0.95]) block([0.22, 0.36, 0.22], kit.mat('#1E1E22'), [desk.x + dx, DESK_TOP + 0.18, desk.z + 0.35]);
        break;
      case 'laras': {
        // A ring light with a phone for shooting.
        block([0.03, 1.5, 0.03], frameDark, [cx - 1.5, 0.75, desk.z - 1.3]);
        const ring = new THREE.Mesh(kit.geo('o-ringlight', () => new THREE.TorusGeometry(0.22, 0.03, 8, 28)), kit.mat('#FFFFFF', { emissive: '#FFF7E0', glow: 0.9 }));
        ring.position.set(cx - 1.5, 1.6, desk.z - 1.3); scene.add(ring);
        block([0.07, 0.14, 0.01], kit.mat('#111317'), [cx - 1.5, 1.6, desk.z - 1.3]);
        break;
      }
      default:
        place('bookcaseClosed', [2.1, 2.2, 2.1], [room.x1 - 0.4, 0, desk.z - 0.3 * back], -Math.PI / 2, '#5C3520');
    }
  }

  // The server room: racks with the PC connector, whose lights blink green while it is on and red while it is off.
  const leds: T.MeshStandardMaterial[] = [];
  for (const x of [7.3, 8.2, 9.1]) {
    block([0.8, 2.0, 0.9], kit.mat('#1F2329', { metal: 0.3, rough: 0.5 }), [x, 1.0, BUILDING.z0 + 0.6]);
    for (let row = 0; row < 7; row++) {
      const led = kit.mat('#111111', { emissive: '#22C55E', glow: 1, unique: true });
      block([0.55, 0.04, 0.02], led, [x, 0.35 + row * 0.24, BUILDING.z0 + 1.06], scene, false);
      leds.push(led);
    }
  }
  block([1.4, 0.5, 0.4], kit.mat('#E5E7EB'), [10.3, 2.4, BUILDING.z0 + 0.35]);
  const rackLabel = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, sizeAttenuation: false, map: kit.texture('rack-label', 320, 64, ctx => {
    rounded(ctx, 2, 2, 316, 60, 20); ctx.fillStyle = 'rgba(24,26,31,.9)'; ctx.fill();
    ctx.fillStyle = '#F5F4F1'; ctx.font = `700 28px ${BRAND_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('PC Connector', 160, 33);
  }) }));
  rackLabel.scale.set(0.11, 0.022, 1); rackLabel.center.set(0.5, 0); rackLabel.position.set(8.2, 2.25, BUILDING.z0 + 0.6); rackLabel.renderOrder = 5;
  scene.add(rackLabel);

  // The lobby: reception desk in the brand colours, a sofa corner, and the pantry along the side wall.
  const reception = kit.texture('reception', 512, 128, ctx => {
    ctx.fillStyle = BRAND.charcoal; ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = BRAND.orange; ctx.fillRect(0, 118, 512, 10);
    drawMonogram(ctx, 150, 22, 80, BRAND.white);
    ctx.fillStyle = BRAND.white; ctx.font = `800 58px ${BRAND_FONT}`; ctx.textBaseline = 'middle'; ctx.fillText('ASIKO', 240, 66);
  });
  const counter = new THREE.Mesh(unit, [frameDark, frameDark, kit.mat('#E9E4DA'), frameDark, new THREE.MeshBasicMaterial({ map: reception, toneMapped: false }), frameDark]);
  counter.scale.set(2.0, 1.05, 0.6); counter.position.set(6.5, 0.525, 5.4); counter.castShadow = true; scene.add(counter);
  place('loungeSofa', 1.9, [5.95, 0, 3.4], Math.PI / 2, '#3D5575');
  place('tableCoffee', 2.0, [6.95, 0, 3.4], Math.PI / 2, '#7A5028');
  place('kitchenCabinet', 2.0, [10.55, 0, 2.5], -Math.PI / 2, '#3C4248');
  place('kitchenCabinet', 2.0, [10.55, 0, 3.35], -Math.PI / 2, '#3C4248');
  place('kitchenCoffeeMachine', 1.3, [10.6, 0.9, 2.9], -Math.PI / 2, '#2D2D38');
  place('kitchenFridgeSmall', 2.4, [10.55, 0, 4.25], -Math.PI / 2, '#505A60');
  place('lampRoundFloor', 1.9, [5.9, 0, 4.7], 0, '#C8A060');
  for (const [x, z] of [[BUILDING.x0 + 0.4, 0.75], [BUILDING.x1 - 0.4, -0.75], [5.9, 2.0], [10.6, 6.0]] as const) place('pottedPlant', [1.8, 2.4, 1.8], [x, 0, z]);

  // The team.
  const agents = new Map<string, Agent>();
  for (const division of divisions) {
    const human = makeHuman(kit, looks[division.id], { unique: true });
    const root = human.root;
    const ringMat = new THREE.MeshBasicMaterial({ color: stateColor.idle, transparent: true, opacity: 0.5, depthWrite: false });
    const ring = new THREE.Mesh(kit.geo('o-ring', () => new THREE.RingGeometry(0.36, 0.45, 40).rotateX(-Math.PI / 2)), ringMat);
    ring.position.y = 0.014;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, sizeAttenuation: false, map: kit.texture(`name-${division.id}`, 256, 72, ctx => {
      rounded(ctx, 2, 2, 252, 68, 22); ctx.fillStyle = 'rgba(255,255,255,.94)'; ctx.fill();
      ctx.fillStyle = division.color; ctx.beginPath(); ctx.arc(30, 36, 9, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#181A1F'; ctx.font = `800 34px ${BRAND_FONT}`; ctx.textBaseline = 'middle'; ctx.fillText(division.name, 48, 38);
    }) }));
    label.center.set(0.5, 0); label.scale.set(0.105, 0.0295, 1); label.position.y = 1.95; label.renderOrder = 6;
    const bubbleCanvas = document.createElement('canvas'); bubbleCanvas.width = 512; bubbleCanvas.height = 120;
    const bubbleMap = new THREE.CanvasTexture(bubbleCanvas); bubbleMap.colorSpace = THREE.SRGBColorSpace;
    const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, sizeAttenuation: false, map: bubbleMap }));
    bubble.center.set(0.5, -0.62); bubble.scale.set(0.215, 0.0505, 1); bubble.position.y = 1.95; bubble.renderOrder = 7; bubble.visible = false;
    // The ring and the labels stay upright and unscaled: they hang from a holder that only moves.
    const holder = new THREE.Group();
    holder.add(root, ring, label, bubble);
    const seat = seatOf(division.id);
    holder.position.set(seat.x, 0, seat.z);
    scene.add(holder);
    agents.set(division.id, { id: division.id, holder, human, ring, ringMat, label, bubble, lamp: lamps.get(division.id)!, screen: screens.get(division.id)!,
      pos: { ...seat }, yaw: 0, path: [], posture: 'seated', busyUntil: 0, nextWander: performance.now() + 8000 + Math.random() * 20000, errand: false });
  }

  // Walking: through the doors and along the corridor (lib/office-layout.ts route).
  const walk = (agent: Agent, to: P, after?: () => void) => {
    agent.posture = 'standing'; agent.activity = undefined;
    agent.after = after;
    if (events.reduced) { agent.pos = { ...to }; agent.path = []; agent.after = undefined; after?.(); return; }
    agent.path = route(agent.pos, to);
    if (!agent.path.length) { agent.after = undefined; after?.(); }
  };

  const handoff = (from: string, to: string) => {
    const agent = agents.get(from);
    if (!agent || agent.errand || !agents.get(to)) return;
    agent.errand = true;
    walk(agent, visitorOf(to), () => {
      // Across the receiver's desk, talking it through.
      agent.yaw = Math.PI; agent.activity = 'talk';
      agent.busyUntil = performance.now() + 2800;
      later(() => walk(agent, seatOf(from), () => { agent.errand = false; }), events.reduced ? 0 : 2800);
    });
  };

  // Camera gestur (keputusan Cak 2026-12-25, tanpa tombol di canvas):
  // satu jari/mouse geser = orbit, cubit dua jari = pinch zoom, roda
  // mouse = zoom. touch-action:none hanya di canvas (globals.css),
  // jadi scroll halaman di luar canvas tidak terganggu.
  // Start: from the front right, above the road.
  camera.position.copy(target).add(new THREE.Vector3().setFromSphericalCoords(view.aimDistance, 0.92, 0.5));
  camera.lookAt(target);
  const offset = new THREE.Vector3(), aim = new THREE.Vector3(), orbit = new THREE.Spherical(), toCamera = new THREE.Vector3();

  let framed = false;
  const resize = () => {
    const width = host.clientWidth, height = host.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    // The first framing: a narrow screen sees the whole building from further away. Later resizes keep the zoom.
    if (!framed) { view.aimDistance = width < 560 ? 52 : 40; framed = true; }
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  };
  const resizer = new ResizeObserver(resize);
  resizer.observe(host);
  resize();

  // Picking a team member with a click or tap (bukan sesudah drag/pinch).
  const ray = new THREE.Raycaster();
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchStart: { pinch: number; distance: number } | undefined;
  let down: { x: number; y: number; id: number } | undefined;
  let gestureNotified = false;
  const gestureUsed = () => {
    if (gestureNotified) return;
    gestureNotified = true;
    events.gestureUsed?.();
  };
  const pinchOf = () => {
    const [a, b] = [...pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const onDown = (event: PointerEvent) => {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* pointer sudah lepas */ }
    if (pointers.size === 1) down = { x: event.clientX, y: event.clientY, id: event.pointerId };
    if (pointers.size === 2) {
      pinchStart = { pinch: pinchOf(), distance: view.aimDistance };
      down = undefined;
    }
  };
  const onMove = (event: PointerEvent) => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const dx = event.clientX - previous.x, dy = event.clientY - previous.y;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2 && pinchStart) {
      view.aimDistance = pinchDistance(pinchStart.pinch, pinchOf(), pinchStart.distance);
      gestureUsed();
      return;
    }
    if (pointers.size !== 1 || (!dx && !dy)) return;
    view.aimTurn += dragTurn(dx);
    view.aimPolar = dragPolar(view.aimPolar, -dy);
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8) gestureUsed();
  };
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    view.aimDistance = wheelDistance(view.aimDistance, event.deltaY);
    gestureUsed();
  };
  const onUp = (event: PointerEvent) => {
    const wasPinching = pointers.size > 1;
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinchStart = undefined;
    if (wasPinching || !down || down.id !== event.pointerId
      || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6) { down = undefined; return; }
    down = undefined;
    const rect = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1), camera);
    ray.params.Sprite = { threshold: 0 };
    const roots = [...agents.values()].map(agent => agent.holder);
    const hit = ray.intersectObjects(roots, true).find(item => item.object.visible);
    let picked: string | null = null;
    if (hit) for (const agent of agents.values()) { let node: T.Object3D | null = hit.object; while (node) { if (node === agent.holder) picked = agent.id; node = node.parent; } }
    events.select(picked);
  };
  renderer.domElement.addEventListener('pointerdown', onDown);
  renderer.domElement.addEventListener('pointermove', onMove);
  renderer.domElement.addEventListener('pointerup', onUp);
  renderer.domElement.addEventListener('pointercancel', onUp);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

  // Runs only while the office is on screen and the tab is visible.
  let visible = true, frame = 0, last = performance.now(), disposed = false;
  const watcher = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); });
  watcher.observe(host);

  const shown = new Map<string, string>();
  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    if (!visible || document.hidden) { last = now; return; }
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const t = now / 1000;
    const crew = new Map(crewRef.current.map(item => [item.id, item]));
    const close = orbit.radius > 0 && orbit.radius < 20;

    for (const agent of agents.values()) {
      const info = crew.get(agent.id);
      const state: CrewState = info?.state ?? 'idle';
      // Where the agent belongs: at the desk while working (or away: the seat stays taken), beside it otherwise.
      if (!agent.errand && !agent.path.length && now > agent.busyUntil) {
        const sit = state === 'working' || state === 'away';
        const place = sit ? seatOf(agent.id) : standOf(agent.id);
        const atHome = Math.hypot(agent.pos.x - place.x, agent.pos.z - place.z) < 0.05;
        if (!atHome) walk(agent, place, () => { agent.posture = sit ? 'seated' : 'standing'; agent.yaw = 0; });
        else {
          agent.posture = sit ? 'seated' : 'standing'; agent.yaw = 0; agent.activity = undefined;
          // Idle: now and then a short walk to the pantry, the entrance, the server room or the window.
          if (state === 'idle' && !events.reduced && now > agent.nextWander) {
            const spots = spotsFor(agent.id);
            const spot: Spot = spots[Math.floor(Math.random() * spots.length)];
            agent.errand = true;
            walk(agent, spot, () => {
              agent.yaw = spot.face; agent.activity = spot.name === 'pantry' ? 'drink' : 'stand';
              const stay = 5000 + Math.random() * 4000;
              agent.busyUntil = performance.now() + stay;
              later(() => walk(agent, standOf(agent.id), () => { agent.errand = false; }), stay);
            });
            agent.nextWander = now + 30000 + Math.random() * 40000;
          }
        }
      }
      // Moving along the path.
      const next = agent.path[0];
      let moving = false;
      if (next) {
        const dx = next.x - agent.pos.x, dz = next.z - agent.pos.z, length = Math.hypot(dx, dz), step = 1.35 * dt;
        if (length <= step) { agent.pos = { ...next }; agent.path.shift(); if (!agent.path.length) { const after = agent.after; agent.after = undefined; after?.(); } }
        else { agent.pos.x += (dx / length) * step; agent.pos.z += (dz / length) * step; agent.yaw = Math.atan2(dx, dz); moving = true; }
      }
      agent.holder.position.set(agent.pos.x, 0, agent.pos.z);
      const body = agent.human.root;
      let turn = agent.yaw - body.rotation.y;
      while (turn > Math.PI) turn -= Math.PI * 2;
      while (turn < -Math.PI) turn += Math.PI * 2;
      body.rotation.y += turn * Math.min(1, dt * 9);

      const seated = agent.posture === 'seated' && !moving;
      const pose: Pose = moving ? 'walk' : seated ? (state === 'working' ? 'type' : 'sit') : agent.activity ?? (state === 'error' ? 'alarm' : 'stand');
      poseHuman(agent.human, pose, t, agent.id.length * 1.3, events.reduced);

      // State colours: the floor ring (pulsing while working or blocked), the desk lamp and the screen.
      agent.ringMat.color.set(stateColor[state]);
      const pulse = (Math.sin(t * (state === 'error' ? 6 : 3)) + 1) / 2;
      const strong = state === 'working' || state === 'error' || state === 'attention';
      agent.ring.scale.setScalar(events.reduced ? 1 : strong ? 1 + pulse * 0.3 : 1);
      agent.ringMat.opacity = view.focus === agent.id ? 0.95 : strong ? 0.8 - pulse * 0.4 : 0.35;
      agent.lamp.emissiveIntensity = state === 'working' ? 1.6 + pulse * 0.6 : state === 'error' ? 0.25 : 0;
      agent.screen.emissiveIntensity = state === 'working' ? 0.9 : state === 'away' ? 0 : 0.15;
      const faded = state === 'away';
      for (const material of agent.human.materials) { material.transparent = faded; material.opacity = faded ? 0.45 : 1; }

      // Speech bubble: for blocked or selected agents, and for busy ones when the camera is close.
      const loud = state === 'error' || state === 'attention' || view.focus === agent.id || (state === 'working' && close);
      const text = agent.errand && agent.path.length && !info?.blockers.length ? '' : info && loud ? info.bubble : '';
      const key = text + '|' + state;
      if (shown.get(agent.id) !== key) {
        shown.set(agent.id, key);
        const map = (agent.bubble.material as T.SpriteMaterial).map as T.CanvasTexture;
        const ctx = (map.image as HTMLCanvasElement).getContext('2d');
        if (ctx && text) paintBubble(ctx, text, state);
        map.needsUpdate = true;
      }
      agent.bubble.visible = !!text;
      // Seated people are lower: so are their name tags.
      const tag = seated ? 1.55 : 1.95;
      agent.label.position.y += (tag - agent.label.position.y) * Math.min(1, dt * 8);
      agent.bubble.position.y = agent.label.position.y;
    }

    // Server lights: a soft blink while the PC is on, red while it is off.
    const off = crew.get('dewi')?.state === 'away' || crewRef.current.some(item => item.blockers.some(blocker => blocker.key === 'pc-offline'));
    leds.forEach((led, index) => {
      led.emissive.set(off ? '#EF4444' : '#22C55E');
      led.emissiveIntensity = events.reduced ? 1 : 0.4 + ((Math.sin(t * (off ? 3 : 8) + index * 1.7) + 1) / 2) * 1.3;
    });

    town.update(dt, t);

    // Camera: eases toward the chosen angle and distance, and toward the selected agent.
    const focusAgent = view.focus ? agents.get(view.focus) : undefined;
    if (focusAgent) aim.set(focusAgent.pos.x, 0.9, focusAgent.pos.z); else aim.copy(home);
    const ease = events.reduced ? 1 : Math.min(1, dt * 3);
    offset.copy(camera.position).sub(target);
    target.lerp(aim, ease);
    orbit.setFromVector3(offset);
    const turnStep = (view.aimTurn - view.turned) * ease;
    view.turned += turnStep;
    orbit.theta += turnStep;
    orbit.phi += (view.aimPolar - orbit.phi) * ease;
    orbit.radius += ((focusAgent ? Math.min(view.aimDistance, 10) : view.aimDistance) - orbit.radius) * ease;
    camera.position.copy(target).add(offset.setFromSpherical(orbit));
    camera.lookAt(target);

    // The outer walls between the camera and the rooms drop to a parapet.
    toCamera.copy(camera.position).sub(target).setY(0).normalize();
    for (const outer of outers) {
      const low = outer.normal.dot(toCamera) > 0.2;
      const goal = low ? 0.12 : 1;
      outer.group.scale.y += (goal - outer.group.scale.y) * (events.reduced ? 1 : Math.min(1, dt * 6));
      const show = outer.group.scale.y > 0.6;
      for (const item of outer.windows) item.visible = show;
    }
    roofSign.visible = backWall.group.scale.y > 0.5;
    renderer.render(scene, camera);
  };
  frame = requestAnimationFrame(tick);

  return {
    handoff,
    turn: step => { view.aimTurn += step * (Math.PI / 4); },
    zoom: step => { view.aimDistance = clampOfficeDistance(view.aimDistance * (step > 0 ? 1.25 : 0.8)); },
    focus: id => { view.focus = id; },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout); timers.clear();
      resizer.disconnect(); watcher.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('pointercancel', onUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      const seen = new Set<unknown>();
      scene.traverse(node => {
        const mesh = node as T.Mesh;
        if (mesh.geometry && !seen.has(mesh.geometry)) { seen.add(mesh.geometry); mesh.geometry.dispose(); }
        const list = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
        for (const material of list) if (!seen.has(material)) {
          seen.add(material);
          const map = (material as T.MeshBasicMaterial).map;
          if (map && !seen.has(map)) { seen.add(map); map.dispose(); }
          material.dispose();
        }
      });
      kit.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
