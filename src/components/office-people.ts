import type * as T from 'three';

// THE PEOPLE of the Virtual Office (components/office-scene.ts): the six team members and the neighbours walking and
// riding past. Built from rounded shapes with human proportions (about 1.7 m), with jointed hips, knees, shoulders
// and elbows so they walk, sit, type, wave and ride. Also the shared kit (cached geometry, materials, canvas
// textures) that the scene and the town (office-town.ts) build with.

type MaterialOptions = { rough?: number; metal?: number; emissive?: string; glow?: number; opacity?: number; double?: boolean; map?: T.Texture; unique?: boolean };
export type Kit = {
  THREE: typeof T;
  mat: (color: string, options?: MaterialOptions) => T.MeshStandardMaterial;
  geo: <G extends T.BufferGeometry>(key: string, make: () => G) => G;
  texture: (key: string, width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void, repeat?: [number, number]) => T.CanvasTexture;
  dispose: () => void;
};

export function makeKit(THREE: typeof T): Kit {
  const materials = new Map<string, T.MeshStandardMaterial>(), loose: T.Material[] = [];
  const geometries = new Map<string, T.BufferGeometry>();
  const textures = new Map<string, T.CanvasTexture>();
  return {
    THREE,
    mat: (color, options = {}) => {
      const key = JSON.stringify([color, options.rough, options.metal, options.emissive, options.glow, options.opacity, options.double, options.map?.uuid]);
      const cached = options.unique ? undefined : materials.get(key);
      if (cached) return cached;
      const material = new THREE.MeshStandardMaterial({
        color, roughness: options.rough ?? 0.8, metalness: options.metal ?? 0, map: options.map ?? null,
        ...(options.emissive ? { emissive: new THREE.Color(options.emissive), emissiveIntensity: options.glow ?? 1 } : {}),
        ...(options.opacity !== undefined ? { transparent: true, opacity: options.opacity, depthWrite: false } : {}),
        ...(options.double ? { side: THREE.DoubleSide } : {}),
      });
      if (options.unique) loose.push(material); else materials.set(key, material);
      return material;
    },
    geo: (key, make) => {
      let geometry = geometries.get(key);
      if (!geometry) { geometry = make(); geometries.set(key, geometry); }
      return geometry as ReturnType<typeof make>;
    },
    texture: (key, width, height, draw, repeat) => {
      let texture = textures.get(key);
      if (texture) return texture;
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) draw(ctx);
      texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      if (repeat) { texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.repeat.set(...repeat); }
      textures.set(key, texture);
      return texture;
    },
    dispose: () => {
      materials.forEach(material => material.dispose()); loose.forEach(material => material.dispose());
      geometries.forEach(geometry => geometry.dispose()); textures.forEach(texture => texture.dispose());
    },
  };
}

export type HumanLook = {
  skin: string; hair: string; top: string; bottom: string; shoes: string;
  hairStyle?: 'short' | 'long' | 'neat'; hijab?: string; glasses?: boolean; longSleeves?: boolean;
  overshirt?: string; batik?: boolean; tunic?: boolean; helmet?: string; female?: boolean;
};
type Limb = { upper: T.Group; lower: T.Group };
export type Human = { root: T.Group; hips: T.Group; spine: T.Group; head: T.Group; legs: [Limb, Limb]; arms: [Limb, Limb]; materials: T.MeshStandardMaterial[] };

// A brown batik shirt (parang motif), for Joko.
function drawBatik(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#7A4A22'; ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#D9A75A'; ctx.lineWidth = 5;
  for (let i = -128; i < 256; i += 32) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 128, 128); ctx.stroke(); }
  ctx.fillStyle = '#3B2210';
  for (let i = -128; i < 256; i += 32) for (let j = 0; j < 128; j += 32) { ctx.beginPath(); ctx.arc(i + j + 16, j + 10, 5, 0, Math.PI * 2); ctx.fill(); }
}

export function makeHuman(kit: Kit, look: HumanLook, options: { unique?: boolean; detail?: boolean } = {}): Human {
  const { THREE } = kit;
  const materials: T.MeshStandardMaterial[] = [];
  const paint = (color: string, extra: MaterialOptions = {}) => {
    const material = kit.mat(color, { ...extra, unique: options.unique });
    if (options.unique) materials.push(material);
    return material;
  };
  const skin = paint(look.skin, { rough: 0.6 });
  const top = look.batik ? paint('#FFFFFF', { map: kit.texture('batik', 128, 128, drawBatik, [2, 2]) }) : paint(look.top);
  const outer = look.overshirt ? paint(look.overshirt) : top;
  const bottom = paint(look.bottom), shoes = paint(look.shoes, { rough: 0.5 }), hair = paint(look.hair, { rough: 0.9 });
  const add = (parent: T.Object3D, geometry: T.BufferGeometry, material: T.Material, at: [number, number, number], scale?: [number, number, number], turn?: [number, number, number]) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...at);
    if (scale) mesh.scale.set(...scale);
    if (turn) mesh.rotation.set(...turn);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const sphere = kit.geo('h-sphere', () => new THREE.SphereGeometry(1, 16, 12));
  const capsule = (radius: number, length: number) => kit.geo(`h-cap-${radius}-${length}`, () => new THREE.CapsuleGeometry(radius, length, 4, 10));

  const root = new THREE.Group();
  root.scale.setScalar(look.female ? 0.95 : 1);
  const hips = new THREE.Group(); hips.position.y = 0.93; root.add(hips);
  add(hips, sphere, bottom, [0, 0.02, 0], [0.15, 0.1, 0.1]);

  const legs = [-1, 1].map(side => {
    const upper = new THREE.Group(); upper.position.set(side * 0.085, 0, 0); hips.add(upper);
    add(upper, capsule(0.066, 0.32), bottom, [0, -0.22, 0]);
    const lower = new THREE.Group(); lower.position.y = -0.45; upper.add(lower);
    add(lower, capsule(0.052, 0.29), bottom, [0, -0.2, 0]);
    add(lower, kit.geo('h-shoe', () => new THREE.BoxGeometry(0.1, 0.075, 0.25)), shoes, [0, -0.425, 0.035]);
    return { upper, lower };
  }) as [Limb, Limb];

  const spine = new THREE.Group(); hips.add(spine);
  add(spine, kit.geo('h-torso', () => new THREE.CylinderGeometry(0.165, 0.14, 0.48, 16)), outer, [0, 0.27, 0], [1, 1, 0.62]);
  add(spine, sphere, outer, [0, 0.49, 0], [0.19, 0.075, 0.11]);
  if (look.overshirt) add(spine, kit.geo('h-tee', () => new THREE.BoxGeometry(0.11, 0.44, 0.01)), top, [0, 0.27, 0.103]);
  if (look.tunic) add(spine, kit.geo('h-tunic', () => new THREE.CylinderGeometry(0.15, 0.2, 0.24, 16, 1, true)), paint(look.top, { double: true }), [0, -0.05, 0], [1, 1, 0.72]);
  add(spine, kit.geo('h-neck', () => new THREE.CylinderGeometry(0.046, 0.05, 0.1, 10)), skin, [0, 0.56, 0]);

  const arms = [-1, 1].map(side => {
    const upper = new THREE.Group(); upper.position.set(side * 0.205, 0.47, 0); spine.add(upper);
    add(upper, capsule(0.045, 0.2), outer, [0, -0.14, 0]);
    const lower = new THREE.Group(); lower.position.y = -0.29; upper.add(lower);
    add(lower, capsule(0.038, 0.18), look.longSleeves || look.overshirt ? outer : skin, [0, -0.13, 0]);
    add(lower, sphere, skin, [0, -0.29, 0.005], [0.034, 0.048, 0.024]);
    return { upper, lower };
  }) as [Limb, Limb];

  const head = new THREE.Group(); head.position.y = 0.61; spine.add(head);
  add(head, sphere, skin, [0, 0.1, 0], [0.092, 0.112, 0.1]);
  if (options.detail !== false) {
    const dark = kit.mat('#1B1B22', { rough: 0.3 }), brow = kit.mat(look.hairStyle === 'neat' && look.hair !== '#18181B' ? '#5A5A5A' : '#2A1C14');
    for (const side of [-1, 1]) {
      add(head, sphere, dark, [side * 0.035, 0.115, 0.088], [0.012, 0.014, 0.01]);
      add(head, kit.geo('h-brow', () => new THREE.BoxGeometry(0.038, 0.008, 0.01)), brow, [side * 0.035, 0.14, 0.09], undefined, [0, 0, side * -0.12]);
      add(head, sphere, skin, [side * 0.093, 0.1, -0.005], [0.016, 0.026, 0.014]);
    }
    add(head, kit.geo('h-nose', () => new THREE.ConeGeometry(0.016, 0.045, 8)), skin, [0, 0.092, 0.104], undefined, [Math.PI / 2 + 0.3, 0, 0]);
    add(head, kit.geo('h-mouth', () => new THREE.BoxGeometry(0.036, 0.008, 0.01)), kit.mat('#8E4B4B'), [0, 0.048, 0.093]);
    if (look.glasses) {
      const frame = kit.mat('#111317', { rough: 0.3, metal: 0.4 });
      for (const side of [-1, 1]) add(head, kit.geo('h-lens', () => new THREE.TorusGeometry(0.024, 0.0045, 6, 16)), frame, [side * 0.036, 0.115, 0.1]);
      add(head, kit.geo('h-bridge', () => new THREE.BoxGeometry(0.024, 0.005, 0.005)), frame, [0, 0.118, 0.103]);
    }
  }
  if (look.helmet) {
    const helmet = kit.mat(look.helmet, { rough: 0.35 });
    add(head, kit.geo('h-helmet', () => new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.62)), helmet, [0, 0.1, -0.005], [0.125, 0.13, 0.13]);
    add(head, kit.geo('h-visor', () => new THREE.BoxGeometry(0.17, 0.05, 0.03)), kit.mat('#20242B', { rough: 0.2 }), [0, 0.15, 0.11]);
  } else if (look.hijab) {
    const cloth = paint(look.hijab, { double: true, rough: 0.95 });
    // Wrapped around the head with the face open, and draped over the neck, shoulders and chest.
    add(head, kit.geo('h-wrap', () => new THREE.SphereGeometry(1, 20, 14, Math.PI / 2 + 0.95, Math.PI * 2 - 1.9, 0, Math.PI * 0.8)), cloth, [0, 0.1, 0], [0.108, 0.124, 0.112]);
    add(head, kit.geo('h-drape', () => new THREE.CylinderGeometry(0.1, 0.25, 0.32, 20, 1, true)), cloth, [0, -0.13, 0], [1, 1, 0.78]);
    add(head, kit.geo('h-chin', () => new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, Math.PI * 0.55, Math.PI * 0.45)), cloth, [0, 0.07, 0.005], [0.105, 0.09, 0.108]);
  } else {
    add(head, kit.geo('h-hair-top', () => new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.5)), hair, [0, 0.112, -0.004], [0.1, 0.105, 0.108]);
    add(head, kit.geo('h-hair-back', () => new THREE.SphereGeometry(1, 18, 12, Math.PI, Math.PI, 0, Math.PI * 0.66)), hair, [0, 0.1, -0.006], [0.098, 0.118, 0.106]);
    if (look.hairStyle === 'long') {
      add(head, kit.geo('h-hair-long', () => new THREE.CapsuleGeometry(0.09, 0.16, 4, 12)), hair, [0, -0.01, -0.055], [1.05, 1, 0.45]);
      for (const side of [-1, 1]) add(head, kit.geo('h-hair-side', () => new THREE.CapsuleGeometry(0.03, 0.14, 4, 8)), hair, [side * 0.088, 0.03, 0.005]);
    }
  }
  return { root, hips, spine, head, legs, arms, materials };
}

export type Pose = 'stand' | 'walk' | 'sit' | 'type' | 'alarm' | 'talk' | 'ride' | 'drink';
// Sets the joints for a pose at time t (seconds). `seed` keeps people out of step with each other.
export function poseHuman(human: Human, pose: Pose, t: number, seed: number, still = false) {
  const [legL, legR] = human.legs, [armL, armR] = human.arms;
  const p = t * 7.2 + seed;
  const breathe = still ? 0 : Math.sin(t * 1.6 + seed) * 0.012;
  human.hips.position.y = 0.93; human.spine.rotation.set(breathe, 0, 0); human.head.rotation.set(0, 0, 0);
  for (const arm of human.arms) { arm.upper.rotation.set(0.04, 0, 0); arm.lower.rotation.set(-0.12, 0, 0); }
  armL.upper.rotation.z = -0.08; armR.upper.rotation.z = 0.08;
  for (const leg of human.legs) { leg.upper.rotation.set(0, 0, 0); leg.lower.rotation.set(0, 0, 0); }
  const seated = pose === 'sit' || pose === 'type' || pose === 'ride';
  if (seated) {
    human.hips.position.y = pose === 'ride' ? 0.78 : 0.52;
    const thigh = pose === 'ride' ? -1.2 : -1.5, knee = pose === 'ride' ? 1.25 : 1.45;
    legL.upper.rotation.set(thigh, 0, pose === 'ride' ? -0.12 : -0.04); legR.upper.rotation.set(thigh, 0, pose === 'ride' ? 0.12 : 0.04);
    legL.lower.rotation.x = legR.lower.rotation.x = knee;
  }
  switch (pose) {
    case 'walk': {
      const swing = still ? 0 : Math.sin(p);
      legL.upper.rotation.x = -swing * 0.42; legR.upper.rotation.x = swing * 0.42;
      legL.lower.rotation.x = 0.1 + Math.max(0, Math.sin(p - 1.4)) * 0.65;
      legR.lower.rotation.x = 0.1 + Math.max(0, Math.sin(p + Math.PI - 1.4)) * 0.65;
      armL.upper.rotation.x = swing * 0.34; armR.upper.rotation.x = -swing * 0.34;
      armL.lower.rotation.x = armR.lower.rotation.x = -0.3;
      human.hips.position.y = 0.93 + (still ? 0 : Math.abs(Math.cos(p)) * 0.022);
      break;
    }
    case 'type': {
      const jitter = still ? 0 : 1;
      armL.upper.rotation.x = -0.42 + Math.sin(t * 13 + seed) * 0.05 * jitter; armR.upper.rotation.x = -0.42 + Math.cos(t * 11 + seed) * 0.05 * jitter;
      armL.lower.rotation.x = -1.05 + Math.sin(t * 17 + seed) * 0.09 * jitter; armR.lower.rotation.x = -1.05 + Math.cos(t * 15 + seed) * 0.09 * jitter;
      armL.upper.rotation.z = -0.18; armR.upper.rotation.z = 0.18;
      human.head.rotation.x = 0.12;
      break;
    }
    case 'sit':
      armL.upper.rotation.x = armR.upper.rotation.x = -0.3; armL.lower.rotation.x = armR.lower.rotation.x = -0.9;
      armL.upper.rotation.z = -0.15; armR.upper.rotation.z = 0.15;
      break;
    case 'ride':
      armL.upper.rotation.set(-1.05, 0, -0.25); armR.upper.rotation.set(-1.05, 0, 0.25);
      armL.lower.rotation.x = armR.lower.rotation.x = -0.25;
      human.spine.rotation.x = 0.18;
      break;
    case 'alarm':
      // Waving for help with one hand, the other on the head.
      armR.upper.rotation.set(-2.75 + (still ? 0 : Math.sin(t * 7) * 0.22), 0, 0.25); armR.lower.rotation.x = -0.25;
      armL.upper.rotation.set(-2.4, 0, -0.35); armL.lower.rotation.x = -1.7;
      break;
    case 'talk':
      armR.upper.rotation.x = -0.5; armR.lower.rotation.x = -1.0 + (still ? 0 : Math.sin(t * 4 + seed) * 0.25);
      human.head.rotation.y = still ? 0 : Math.sin(t * 1.3 + seed) * 0.15;
      break;
    case 'drink':
      armR.upper.rotation.x = -0.35; armR.lower.rotation.x = -1.6 + (still ? 0 : Math.max(0, Math.sin(t * 0.8 + seed)) * -0.5);
      break;
    case 'stand': break;
  }
}
