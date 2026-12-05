import type * as T from 'three';
import { divisions, type Crew, type CrewState } from '@/lib/virtual-office';

// THE 3D OFFICE behind components/virtual-office.tsx, written with plain three.js. The look follows Hermes3D's
// retro office (MIT, github.com/iamlukethedev/Hermes3D): its furniture models (public/office-assets), its blocky
// agents with a status dot and a pulsing ring, and its habits — working agents sit and type, idle ones stand and
// now and then walk to the coffee machine or the window, blocked ones stand up with a red ring. Here every desk is
// one Asiko division, and a video that moves down the line is carried by its sender to the next division's desk.

type Look = { skin: string; top: string; bottom: string; shoes: string; hair: string; hijab?: string; glasses?: boolean; long?: boolean; trim?: string };
const looks: Record<string, Look> = {
  raka: { skin: '#C68B5E', top: '#5B6B3A', trim: '#F3F1EA', bottom: '#2F3B4C', shoes: '#26282C', hair: '#18181B' },
  sari: { skin: '#D9A47A', top: '#F5F1EA', bottom: '#5E5470', shoes: '#3B3036', hair: '#18181B', hijab: '#D9A3A6' },
  bima: { skin: '#C9925F', top: '#22252B', bottom: '#3B4A5E', shoes: '#1F2937', hair: '#111114', glasses: true },
  dewi: { skin: '#D39B6E', top: '#7FA6CF', bottom: '#2E3440', shoes: '#4B3A2F', hair: '#141416', long: true },
  joko: { skin: '#B97E53', top: '#8A5426', trim: '#E2B66B', bottom: '#3A3A3A', shoes: '#2A221C', hair: '#6B6B6B' },
  laras: { skin: '#DDAA80', top: '#EFE3CC', bottom: '#7A6A58', shoes: '#5A4636', hair: '#18181B', hijab: '#C9B48C' },
};
const stateColor: Record<CrewState, string> = { working: '#22C55E', idle: '#F59E0B', attention: '#FB923C', error: '#EF4444', away: '#94A3B8' };

// Floor plan (meters). Two rows of three desks, in production order as a snake: the back row left to right, then
// the front row right to left. Everyone sits behind their desk facing the camera and walks along the middle aisle.
const AISLE = -0.6;
const pods: Record<string, { x: number; z: number }> = {
  raka: { x: -5.2, z: -2.0 }, sari: { x: -1.2, z: -2.0 }, bima: { x: 2.8, z: -2.0 },
  dewi: { x: 2.8, z: 1.6 }, joko: { x: -1.2, z: 1.6 }, laras: { x: -5.2, z: 1.6 },
};
const seatOf = (id: string) => ({ x: pods[id].x, z: pods[id].z - 0.78 });
const standOf = (id: string) => ({ x: pods[id].x + 0.7, z: pods[id].z - 0.78 });
const sideOf = (id: string) => ({ x: pods[id].x + 0.95, z: pods[id].z - 0.78 });
// Where idle agents go for a moment.
const spots = [{ x: 6.2, z: -3.75, face: Math.PI }, { x: 0.8, z: -4.25, face: Math.PI }, { x: 5.8, z: 2.75, face: 0.6 }, { x: -6.6, z: -3.55, face: Math.PI }];

type P = { x: number; z: number };
type Agent = {
  id: string; root: T.Group; body: T.Group; legs: [T.Group, T.Group]; arms: [T.Group, T.Group];
  dot: T.MeshBasicMaterial; ring: T.Mesh; ringMat: T.MeshBasicMaterial; materials: T.MeshStandardMaterial[];
  label: T.Sprite; bubble: T.Sprite; bubbleText: string; lamp: T.MeshStandardMaterial;
  pos: P; yaw: number; path: P[]; after?: () => void; posture: 'seated' | 'standing'; busyUntil: number; nextWander: number; errand: boolean;
};
export type OfficeHandle = { dispose: () => void; handoff: (from: string, to: string) => void; turn: (step: number) => void; zoom: (step: number) => void; focus: (id: string | null) => void };

function canvasTexture(THREE: typeof T, width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
const FONT = '"Plus Jakarta Sans", "Inter", system-ui, sans-serif';
function fit(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(cut + '…').width > max) cut = cut.slice(0, -1);
  return cut + '…';
}

// Draws the speech bubble of one agent: dark, with a border in the colour of its state (as in Hermes3D).
function paintBubble(ctx: CanvasRenderingContext2D, text: string, state: CrewState) {
  ctx.clearRect(0, 0, 512, 120);
  ctx.font = `700 34px ${FONT}`;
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

export async function createOffice(host: HTMLElement, crewRef: { current: Crew[] }, events: { select: (id: string | null) => void; reduced: boolean; touch: boolean }): Promise<OfficeHandle> {
  const THREE = await import('three');
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js');

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.setAttribute('aria-hidden', 'true');
  renderer.domElement.className = 'office-canvas';
  host.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  const target = new THREE.Vector3(0, 0.4, -0.4);
  const view = { aimTurn: 0, turned: 0, aimDistance: 21, focus: null as string | null };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (run: () => void, ms: number) => { const id = setTimeout(() => { timers.delete(id); run(); }, ms); timers.add(id); };
  const textures: T.Texture[] = [];
  const own = <X extends T.Texture>(texture: X) => { textures.push(texture); return texture; };

  // Light: warm sky, a sun that casts soft shadows, and a little fill.
  scene.add(new THREE.HemisphereLight(0xfff4e6, 0x6b5a44, 1.9));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(6, 12, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 8, bottom: -8, near: 1, far: 40 });
  sun.shadow.bias = -0.0005;
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xffd7b0, 0.5);
  fill.position.set(-8, 6, -4);
  scene.add(fill);

  const box = (size: [number, number, number], color: string, at: [number, number, number], options: { emissive?: string; cast?: boolean; parent?: T.Object3D } = {}) => {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.78, ...(options.emissive ? { emissive: new THREE.Color(options.emissive), emissiveIntensity: 0.8 } : {}) });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.position.set(...at);
    mesh.castShadow = options.cast ?? true; mesh.receiveShadow = true;
    (options.parent ?? scene).add(mesh);
    return mesh;
  };

  // Floor: warm checker tiles (a procedural texture, like Hermes3D's), and two walls with windows.
  const tiles = own(canvasTexture(THREE, 256, 256, ctx => {
    ctx.fillStyle = '#E4D5BC'; ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = '#D9C7AA'; ctx.fillRect(0, 0, 128, 128); ctx.fillRect(128, 128, 128, 128);
    ctx.strokeStyle = 'rgba(120,96,64,.18)'; ctx.lineWidth = 2; ctx.strokeRect(0, 0, 256, 256); ctx.strokeRect(0, 0, 128, 128); ctx.strokeRect(128, 128, 128, 128);
  }));
  tiles.wrapS = tiles.wrapT = THREE.RepeatWrapping;
  tiles.repeat.set(8, 5);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(16, 10), new THREE.MeshStandardMaterial({ map: tiles, roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  box([16, 2.6, 0.2], '#EFE6D8', [0, 1.3, -5.1], { cast: false });
  box([0.2, 2.6, 10], '#E7DCCB', [-8.1, 1.3, 0], { cast: false });
  box([16, 0.14, 0.24], '#C9B79C', [0, 0.07, -4.98], { cast: false });
  for (const x of [-4.6, 0.8, 4.6]) {
    box([2.4, 1.2, 0.05], '#BFDDF2', [x, 1.55, -4.99], { emissive: '#9CCBEA', cast: false });
    box([2.55, 0.08, 0.1], '#FFFFFF', [x, 0.93, -4.96], { cast: false });
  }
  // The company sign on the back wall.
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 0.8), new THREE.MeshBasicMaterial({ transparent: true, map: own(canvasTexture(THREE, 640, 160, ctx => {
    rounded(ctx, 4, 4, 632, 152, 28); ctx.fillStyle = '#181A1F'; ctx.fill();
    ctx.fillStyle = '#FF5A00'; ctx.font = `800 70px ${FONT}`; ctx.textBaseline = 'middle'; ctx.fillText('ASIKO', 40, 82);
    ctx.fillStyle = '#F5F4F1'; ctx.font = `600 34px ${FONT}`; ctx.fillText('Virtual Office', 300, 84);
  })) }));
  sign.position.set(-2.0, 2.15, -4.98);
  scene.add(sign);

  // Furniture models (from Hermes3D), each scaled to its size and stood on the floor.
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

  // One pod per division: a rug with its name, a desk, a chair, a monitor and a desk lamp that glows while it works.
  const lamps = new Map<string, T.MeshStandardMaterial>();
  for (const division of divisions) {
    const { x, z } = pods[division.id];
    const rug = new THREE.Mesh(new THREE.PlaneGeometry(3.3, 2.7), new THREE.MeshStandardMaterial({ roughness: 1, map: own(canvasTexture(THREE, 660, 540, ctx => {
      // An opaque texture: paint the floor tone first, then a light wash of the division colour on it.
      ctx.fillStyle = '#EFE6D6'; ctx.fillRect(0, 0, 660, 540);
      ctx.fillStyle = division.color; ctx.globalAlpha = 0.22; ctx.fillRect(0, 0, 660, 540); ctx.globalAlpha = 1;
      ctx.strokeStyle = division.color; ctx.lineWidth = 10; rounded(ctx, 14, 14, 632, 512, 40); ctx.stroke();
      ctx.fillStyle = division.color; ctx.font = `800 44px ${FONT}`; ctx.textAlign = 'center';
      ctx.fillText(division.division.toUpperCase(), 330, 500);
    })) }));
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(x, 0.005, z - 0.2);
    rug.receiveShadow = true;
    scene.add(rug);
    const desk = place('desk', 1.5, [x, 0, z], Math.PI, '#8B5E32') ?? box([1.1, 0.57, 0.84], '#8B5E32', [x, 0.285, z]);
    void desk;
    place('chairDesk', 1.2, [x, 0, z - 0.82], 0, '#4A5568');
    place('computerScreen', 1.1, [x, 0.57, z + 0.12], Math.PI, '#363C58');
    // The lamp on the desk's front edge, facing the camera: lit in the division's colour while the agent works.
    const lamp = box([0.5, 0.06, 0.03], '#2A2D34', [x, 0.48, z + 0.43], { cast: false }).material as T.MeshStandardMaterial;
    lamp.emissive = new THREE.Color(division.color); lamp.emissiveIntensity = 0;
    lamps.set(division.id, lamp);
  }

  // Kitchen, lounge, meeting corner, bookcases and plants.
  place('kitchenCabinet', 1.2, [6.2, 0, -4.55], 0, '#3C4248');
  place('kitchenCoffeeMachine', 0.8, [6.2, 0.54, -4.6], 0, '#2D2D38');
  place('kitchenFridgeSmall', [1, 1.4, 1], [7.3, 0, -4.55], 0, '#505A60');
  place('loungeSofa', 1.8, [6.9, 0, 3.9], Math.PI, '#3D5575');
  place('tableCoffee', 1.4, [6.9, 0, 3.0], 0, '#7A5028');
  place('lampRoundFloor', 1.2, [7.6, 0, 2.2], 0, '#C8A060');
  place('tableRound', 2.2, [6.4, 0, -1.2], 0, '#9A6332');
  for (const [x, z] of [[-3.2, -4.75], [5.0, -4.75]]) place('bookcaseClosed', [1.5, 2, 1.5], [x, 0, z], 0, '#5C3520');
  for (const [x, z] of [[-7.5, 4.4], [7.6, -3.4], [4.6, 4.4], [-7.5, -1.4], [3.6, -4.6]]) place('pottedPlant', [1.2, 1.8, 1.2], [x, 0, z]);
  for (const [x, z] of [[6.0, -1.2], [6.8, -1.0]]) place('plantSmall1', 1, [x, 0.8, z]);

  // The server corner: the PC connector, its lights green while it is on and red while it is off.
  box([0.8, 1.9, 0.7], '#1F2329', [-7.35, 0.95, -4.4]);
  const leds: T.MeshStandardMaterial[] = [];
  for (let row = 0; row < 6; row++) {
    const led = box([0.5, 0.05, 0.02], '#111', [-7.35, 0.35 + row * 0.26, -4.04], { cast: false }).material as T.MeshStandardMaterial;
    led.emissive = new THREE.Color('#22C55E'); led.emissiveIntensity = 1;
    leds.push(led);
  }
  const rackLabel = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true, map: own(canvasTexture(THREE, 320, 64, ctx => {
    rounded(ctx, 2, 2, 316, 60, 20); ctx.fillStyle = 'rgba(24,26,31,.88)'; ctx.fill();
    ctx.fillStyle = '#F5F4F1'; ctx.font = `700 28px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('PC Connector', 160, 33);
  })) }));
  rackLabel.scale.set(1.2, 0.24, 1);
  rackLabel.position.set(-7.35, 2.2, -4.4);
  rackLabel.renderOrder = 5;
  scene.add(rackLabel);

  // The agents: Hermes3D's blocky figure, dressed as each team member.
  const agents = new Map<string, Agent>();
  for (const division of divisions) {
    const look = looks[division.id];
    const root = new THREE.Group();
    const body = new THREE.Group();
    body.scale.setScalar(1.75);
    root.add(body);
    const materials: T.MeshStandardMaterial[] = [];
    const part = (size: [number, number, number], color: string, at: [number, number, number], parent: T.Object3D = body) => {
      const mesh = box(size, color, at, { parent });
      materials.push(mesh.material as T.MeshStandardMaterial);
      return mesh;
    };
    const legs = [-0.045, 0.045].map(x => {
      const leg = new THREE.Group(); leg.position.set(x, 0.1, 0); body.add(leg);
      part([0.07, 0.14, 0.08], look.bottom, [0, 0, 0], leg);
      part([0.07, 0.05, 0.12], look.shoes, [0, -0.09, 0.02], leg);
      return leg;
    }) as [T.Group, T.Group];
    part([0.18, 0.2, 0.1], look.top, [0, 0.28, 0]);
    if (look.trim) part([0.05, 0.19, 0.012], look.trim, [0, 0.28, 0.054]);
    const arms = [-0.12, 0.12].map(x => {
      const arm = new THREE.Group(); arm.position.set(x, 0.36, 0); body.add(arm);
      part([0.06, 0.16, 0.06], look.top, [0, -0.08, 0], arm);
      part([0.05, 0.05, 0.05], look.skin, [0, -0.17, 0], arm);
      return arm;
    }) as [T.Group, T.Group];
    part([0.16, 0.16, 0.14], look.skin, [0, 0.47, 0]);
    if (look.hijab) {
      part([0.19, 0.06, 0.17], look.hijab, [0, 0.56, -0.005]);
      part([0.025, 0.19, 0.16], look.hijab, [-0.09, 0.47, -0.01]);
      part([0.025, 0.19, 0.16], look.hijab, [0.09, 0.47, -0.01]);
      part([0.19, 0.22, 0.03], look.hijab, [0, 0.46, -0.08]);
      part([0.22, 0.07, 0.15], look.hijab, [0, 0.37, 0.005]);
    } else {
      part([0.17, 0.04, 0.15], look.hair, [0, 0.55, 0]);
      part([0.17, look.long ? 0.24 : 0.12, 0.03], look.hair, [0, look.long ? 0.44 : 0.5, -0.075]);
      if (look.long) { part([0.025, 0.2, 0.1], look.hair, [-0.085, 0.44, -0.02]); part([0.025, 0.2, 0.1], look.hair, [0.085, 0.44, -0.02]); }
    }
    for (const x of [-0.04, 0.04]) {
      const eye = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.01), new THREE.MeshBasicMaterial({ color: '#1A1A2E' }));
      eye.position.set(x, 0.475, 0.072); body.add(eye);
      const brow = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.01, 0.01), new THREE.MeshBasicMaterial({ color: '#342016' }));
      brow.position.set(x, 0.52, 0.074); body.add(brow);
      if (look.glasses) {
        const lens = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.045, 0.006), new THREE.MeshBasicMaterial({ color: '#111827', wireframe: true }));
        lens.position.set(x, 0.475, 0.079); body.add(lens);
      }
    }
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.014, 0.01), new THREE.MeshBasicMaterial({ color: '#9C4A4A' }));
    mouth.position.set(0, 0.436, 0.074); body.add(mouth);
    // Status dot above the head and a ring on the floor, both in the colour of the state.
    const dot = new THREE.MeshBasicMaterial({ color: stateColor.idle });
    const dotMesh = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 12), dot);
    dotMesh.position.set(0, 1.18, 0); root.add(dotMesh);
    const ringMat = new THREE.MeshBasicMaterial({ color: stateColor.idle, transparent: true, opacity: 0.5, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.28, 0.36, 40), ringMat);
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.012; root.add(ring);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true, map: own(canvasTexture(THREE, 256, 72, ctx => {
      rounded(ctx, 2, 2, 252, 68, 22); ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.fill();
      ctx.fillStyle = division.color; ctx.fillRect(18, 26, 14, 14);
      ctx.fillStyle = '#181A1F'; ctx.font = `800 34px ${FONT}`; ctx.textBaseline = 'middle'; ctx.fillText(division.name, 44, 37);
    })) }));
    label.scale.set(0.95, 0.27, 1); label.position.set(0, 1.42, 0); label.renderOrder = 6;
    root.add(label);
    const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true, map: own(canvasTexture(THREE, 512, 120, () => undefined)) }));
    bubble.scale.set(2.6, 0.61, 1); bubble.position.set(0, 2.02, 0); bubble.renderOrder = 7; bubble.visible = false;
    root.add(bubble);
    const seat = seatOf(division.id);
    root.position.set(seat.x, 0, seat.z);
    scene.add(root);
    agents.set(division.id, { id: division.id, root, body, legs, arms, dot, ring, ringMat, materials, label, bubble, bubbleText: '', lamp: lamps.get(division.id)!,
      pos: { ...seat }, yaw: 0, path: [], posture: 'seated', busyUntil: 0, nextWander: performance.now() + 8000 + Math.random() * 20000, errand: false });
  }

  // Walking: from a desk, step out to the side, down to the aisle, along it, and in again at the destination.
  const homeOf = (agent: Agent) => {
    const seat = seatOf(agent.id);
    return Math.abs(agent.pos.x - seat.x) < 1.0 && Math.abs(agent.pos.z - seat.z) < 0.6 ? agent.id : undefined;
  };
  const chainTo = (point: P, pod?: string): P[] => pod ? [{ x: sideOf(pod).x, z: AISLE }, sideOf(pod)] : [{ x: point.x, z: AISLE }];
  const route = (agent: Agent, to: P, pod?: string): P[] => {
    const home = homeOf(agent);
    if (home && pod === home) return [to];
    const out = home ? [sideOf(home), { x: sideOf(home).x, z: AISLE }] : [{ x: agent.pos.x, z: AISLE }];
    return [...out, ...chainTo(to, pod), to];
  };
  const walk = (agent: Agent, to: P, pod: string | undefined, after?: () => void) => {
    agent.posture = 'standing';
    agent.path = events.reduced ? [to] : route(agent, to, pod);
    if (events.reduced) { agent.pos = { ...to }; agent.path = []; }
    agent.after = after;
    if (events.reduced) after?.();
  };

  const handoff = (from: string, to: string) => {
    const agent = agents.get(from);
    if (!agent || agent.errand || !agents.get(to)) return;
    agent.errand = true;
    const meet = sideOf(to);
    walk(agent, meet, to, () => {
      agent.busyUntil = performance.now() + 2600;
      // Facing the receiver's desk (to the left of where the sender stands).
      agent.yaw = -Math.PI / 2;
      later(() => walk(agent, seatOf(from), from, () => { agent.errand = false; }), events.reduced ? 0 : 2600);
    });
  };

  // Camera: turned with the buttons, by dragging on a mouse or trackpad (not on touch, where the page must scroll).
  const controls = events.touch ? undefined : new OrbitControls(camera, renderer.domElement);
  if (controls) {
    Object.assign(controls, { enablePan: false, enableZoom: false, enableDamping: true, dampingFactor: 0.08, minPolarAngle: 0.5, maxPolarAngle: 1.15, rotateSpeed: 0.6 });
    controls.target.copy(target);
  }
  // Start: from the front right, a little above (as in Hermes3D's office view).
  camera.position.copy(target).add(new THREE.Vector3().setFromSphericalCoords(21, 0.92, 0.5));
  camera.lookAt(target);
  const offset = new THREE.Vector3(), aim = new THREE.Vector3(), orbit = new THREE.Spherical();

  let framed = false;
  const resize = () => {
    const width = host.clientWidth, height = host.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    // The first framing: a narrow screen sees the whole floor from further away. Later resizes keep the user's zoom.
    if (!framed) { view.aimDistance = width < 560 ? 27 : 17.5; framed = true; }
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  };
  const resizer = new ResizeObserver(resize);
  resizer.observe(host);
  resize();

  // Picking an agent with a click or tap.
  const ray = new THREE.Raycaster();
  let down: { x: number; y: number } | undefined;
  const onDown = (event: PointerEvent) => { down = { x: event.clientX, y: event.clientY }; };
  const onUp = (event: PointerEvent) => {
    if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6) return;
    const rect = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1), camera);
    const hit = ray.intersectObjects([...agents.values()].map(agent => agent.root), true)[0];
    let picked: string | null = null;
    if (hit) for (const agent of agents.values()) { let node: T.Object3D | null = hit.object; while (node) { if (node === agent.root) picked = agent.id; node = node.parent; } }
    events.select(picked);
  };
  renderer.domElement.addEventListener('pointerdown', onDown);
  renderer.domElement.addEventListener('pointerup', onUp);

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

    for (const agent of agents.values()) {
      const info = crew.get(agent.id);
      const state: CrewState = info?.state ?? 'idle';
      // Where the agent belongs: at the desk while working (or away: the seat stays taken), beside it otherwise.
      if (!agent.errand && !agent.path.length && now > agent.busyUntil) {
        const sit = state === 'working' || state === 'away';
        const home = sit ? seatOf(agent.id) : standOf(agent.id);
        const atHome = Math.hypot(agent.pos.x - home.x, agent.pos.z - home.z) < 0.05;
        if (!atHome) walk(agent, home, agent.id, () => { agent.posture = sit ? 'seated' : 'standing'; });
        else {
          agent.posture = sit ? 'seated' : 'standing';
          // Idle: now and then a short walk to the coffee machine, the window, the lounge or the server.
          if (state === 'idle' && !events.reduced && now > agent.nextWander) {
            const spot = spots[Math.floor(Math.random() * spots.length)];
            agent.errand = true;
            walk(agent, spot, undefined, () => {
              agent.yaw = spot.face; agent.busyUntil = performance.now() + 4000 + Math.random() * 3000;
              later(() => walk(agent, standOf(agent.id), agent.id, () => { agent.errand = false; }), 4500);
            });
            agent.nextWander = now + 25000 + Math.random() * 35000;
          }
        }
        if (agent.posture === 'standing' && !agent.path.length && !agent.errand) agent.yaw = 0;
        if (agent.posture === 'seated') agent.yaw = 0;
      }
      // Moving along the path.
      const next = agent.path[0];
      let moving = false;
      if (next) {
        const dx = next.x - agent.pos.x, dz = next.z - agent.pos.z, length = Math.hypot(dx, dz), step = 1.5 * dt;
        if (length <= step) { agent.pos = { ...next }; agent.path.shift(); if (!agent.path.length) { const after = agent.after; agent.after = undefined; after?.(); } }
        else { agent.pos.x += (dx / length) * step; agent.pos.z += (dz / length) * step; agent.yaw = Math.atan2(dx, dz); moving = true; }
      }
      agent.root.position.set(agent.pos.x, 0, agent.pos.z);
      let turn = agent.yaw - agent.root.rotation.y;
      while (turn > Math.PI) turn -= Math.PI * 2;
      while (turn < -Math.PI) turn += Math.PI * 2;
      agent.root.rotation.y += turn * Math.min(1, dt * 10);

      // Pose (the motions of Hermes3D's agents): walking swings arms and legs, sitting bends the legs and types.
      const phase = t * 9 + agent.id.length;
      const seated = agent.posture === 'seated' && !moving;
      const [legL, legR] = agent.legs, [armL, armR] = agent.arms;
      if (moving) {
        legL.rotation.x = Math.sin(phase) * 0.5; legR.rotation.x = -Math.sin(phase) * 0.5;
        armL.rotation.x = -Math.sin(phase) * 0.45; armR.rotation.x = Math.sin(phase) * 0.45;
        agent.body.position.y = Math.abs(Math.sin(phase)) * 0.04; agent.body.rotation.x = 0;
      } else if (seated) {
        legL.rotation.x = legR.rotation.x = -1.45;
        const typing = state === 'working' && !events.reduced;
        armL.rotation.x = -1.05 + (typing ? Math.sin(t * 16) * 0.12 : 0);
        armR.rotation.x = -1.05 + (typing ? Math.cos(t * 14) * 0.12 : 0);
        agent.body.position.y = 0.06; agent.body.rotation.x = -0.08;
      } else {
        legL.rotation.x = legR.rotation.x = 0;
        const alarm = state === 'error' && !events.reduced;
        armL.rotation.x = alarm ? -0.4 + Math.sin(t * 6) * 0.25 : 0;
        armR.rotation.x = alarm ? -0.4 - Math.sin(t * 6) * 0.25 : 0;
        agent.body.position.y = events.reduced ? 0 : Math.sin(t * 2 + agent.id.length) * 0.008;
        agent.body.rotation.x = 0;
      }

      // State colours: dot, floor ring (pulsing while working or blocked), desk lamp, and faded while away.
      agent.dot.color.set(stateColor[state]);
      agent.ringMat.color.set(stateColor[state]);
      const pulse = (Math.sin(t * (state === 'error' ? 6 : 3)) + 1) / 2;
      const strong = state === 'working' || state === 'error' || state === 'attention';
      agent.ring.scale.setScalar(events.reduced ? 1 : strong ? 1 + pulse * 0.35 : 1);
      agent.ringMat.opacity = view.focus === agent.id ? 0.95 : strong ? 0.75 - pulse * 0.4 : 0.35;
      agent.lamp.emissiveIntensity = state === 'working' ? 1.4 + pulse * 0.6 : state === 'error' ? 0.3 : 0;
      const faded = state === 'away';
      for (const material of agent.materials) { material.transparent = faded; material.opacity = faded ? 0.45 : 1; }

      // Speech bubble: shown for blocked, busy or selected agents, and while carrying work to the next desk.
      const text = agent.errand && agent.path.length && !info?.blockers.length ? '' : (info && (state !== 'idle' || view.focus === agent.id) ? info.bubble : '');
      const key = text + '|' + state;
      if (shown.get(agent.id) !== key) {
        shown.set(agent.id, key);
        const map = (agent.bubble.material as T.SpriteMaterial).map as T.CanvasTexture;
        const ctx = (map.image as HTMLCanvasElement).getContext('2d');
        if (ctx && text) paintBubble(ctx, text, state);
        map.needsUpdate = true;
      }
      agent.bubble.visible = !!text;
      if (agent.bubble.visible && !events.reduced) agent.bubble.position.y = 1.82 + Math.sin(t * 2 + agent.id.length) * 0.02;
    }

    // Server lights: a soft blink while the PC is on, red while it is off.
    const off = crew.get('dewi')?.state === 'away' || crewRef.current.some(item => item.blockers.some(blocker => blocker.key === 'pc-offline'));
    leds.forEach((led, index) => {
      led.emissive.set(off ? '#EF4444' : '#22C55E');
      led.emissiveIntensity = events.reduced ? 1 : 0.5 + ((Math.sin(t * (off ? 3 : 7) + index * 1.7) + 1) / 2) * 1.2;
    });

    // Camera: eases toward the chosen angle and distance, and toward the selected agent.
    // The camera keeps its angle (turned by dragging or by the buttons) and follows the selected agent.
    const focusAgent = view.focus ? agents.get(view.focus) : undefined;
    if (focusAgent) aim.set(focusAgent.pos.x, 0.6, focusAgent.pos.z); else aim.set(0, 0.4, -0.4);
    const ease = events.reduced ? 1 : Math.min(1, dt * 3);
    offset.copy(camera.position).sub(target);
    target.lerp(aim, ease);
    orbit.setFromVector3(offset);
    const turnStep = (view.aimTurn - view.turned) * ease;
    view.turned += turnStep;
    orbit.theta += turnStep;
    orbit.radius += ((focusAgent ? Math.min(view.aimDistance, 13) : view.aimDistance) - orbit.radius) * ease;
    camera.position.copy(target).add(offset.setFromSpherical(orbit));
    camera.lookAt(target);
    if (controls) { controls.target.copy(target); controls.update(); }
    renderer.render(scene, camera);
  };
  frame = requestAnimationFrame(tick);

  return {
    handoff,
    turn: step => { view.aimTurn += step * (Math.PI / 4); },
    zoom: step => { view.aimDistance = Math.min(34, Math.max(11, view.aimDistance + step * 3)); },
    focus: id => { view.focus = id; },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout); timers.clear();
      resizer.disconnect(); watcher.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      controls?.dispose();
      const seen = new Set<unknown>();
      scene.traverse(node => {
        const mesh = node as T.Mesh;
        if (mesh.geometry && !seen.has(mesh.geometry)) { seen.add(mesh.geometry); mesh.geometry.dispose(); }
        const list = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
        for (const material of list) if (!seen.has(material)) { seen.add(material); material.dispose(); }
      });
      textures.forEach(texture => texture.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
