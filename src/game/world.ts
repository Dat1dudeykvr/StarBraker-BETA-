import * as THREE from 'three';
import { createGorillaRig, setGorillaCosmetics } from './gorillaRig';
import { TextureBundle } from './textures';
import {
  BoxCollider,
  CylinderCollider,
  GameMode,
  SphereCollider,
  SurfaceType,
  WorldCollider,
} from './types';

export interface WorldInteractiveButton {
  id: 'beta_shirt' | 'menu_button';
  modeFilter?: 'sakura' | 'shadow_hunt';
  worldPos: THREE.Vector3;
  radius: number;
  capMesh: THREE.Mesh;
  baseY: number;
  pressAnim: number;
  cooldown: number;
}

export interface WorldAnchorPose {
  pos: THREE.Vector3;
  rotY: number;
}

export interface CanopyWorld {
  colliders: WorldCollider[];
  aiPerches: THREE.Vector3[];
  startSpawnPos: THREE.Vector3;
  getSpawnPos: (mode: GameMode) => THREE.Vector3;
  getBoundsRadius: () => number;
  isInHidingRoom: (pos: THREE.Vector3) => boolean;
  buttons: WorldInteractiveButton[];
  menuAnchors: { sakura: WorldAnchorPose; hall: WorldAnchorPose };
  houseBoardAnchors: { sakura: WorldAnchorPose; hall: WorldAnchorPose };
  mirrorMesh: THREE.Mesh;
  mirrorPlanePos: THREE.Vector3;
  mirrorNormal: THREE.Vector3;
  setMirrorTexture: (tex: THREE.Texture) => void;
  setMirrorActive: (active: boolean) => void;
  setMirrorVisibleForPass: (visible: boolean) => void;
  groundHeightAt: (x: number, z: number) => number;
  groundNormalAt: (x: number, z: number, out: THREE.Vector3) => THREE.Vector3;
  resolveSphere: (
    center: THREE.Vector3,
    radius: number,
    outNormal: THREE.Vector3,
    outContactPoint: THREE.Vector3,
  ) => { hit: boolean; surface: SurfaceType | null; bounceBoost: number };
  raycastAimSurface: (
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    outPoint: THREE.Vector3,
    outNormal: THREE.Vector3,
  ) => { hit: boolean; distance: number; surface: SurfaceType | null; bounceBoost: number };
  setModeTheme: (mode: GameMode) => void;
  updateWorldEffects: (time: number, dt: number) => void;
  updateScoreboard: (lines: {
    mode: GameMode;
    vrUsername: string;
    roomCode: string;
    statusLine: string;
    metaLine: string;
    hintLine: string;
    playersList?: { name: string; isLava: boolean; isSelf: boolean; isAdmin?: boolean; isBeta?: boolean }[];
  }) => void;
  dispose: () => void;
}

export function groundHeightAt(x: number, z: number): number {
  const r = Math.hypot(x, z);

  // Winding crystal stream cutting across the 2x larger valley
  const streamCenterX = -4.2 + Math.sin(z * 0.045) * 6.2;
  const distToStream = Math.abs(x - streamCenterX);
  const streamDip =
    r < 60 && distToStream < 4.2 ? -0.42 * Math.cos((distToStream / 4.2) * (Math.PI * 0.5)) : 0;

  // Raised Pagoda hillock at (26, -25)
  const hillDist = Math.hypot(x - 26.0, z + 25.0);
  const pagodaHill =
    hillDist < 16.0 ? 2.6 * Math.pow(Math.cos((hillDist / 16.0) * (Math.PI * 0.5)), 1.4) : 0;

  // Raised Start Hub hillock at (0, 56.5) supporting the Starting Stump Pavilion
  const startDist = Math.hypot(x, z - 56.5);
  const startHill =
    startDist < 14.0 ? 4.4 * Math.pow(Math.cos((startDist / 14.0) * (Math.PI * 0.5)), 1.3) : 0;

  // Secret hidden ground pit tucked right behind the back of the stump (x = 0, z = 63.8)
  const pitDist = Math.hypot(x / 1.25, z - 63.8);
  const secretPitDip =
    pitDist < 2.0
      ? -2.0
      : pitDist < 4.2
        ? -2.0 * (0.5 + 0.5 * Math.cos(((pitDist - 2.0) / 2.2) * Math.PI))
        : 0;

  // Gentle rolling clearing mounds across the 2x arena
  const undulation =
    Math.sin(x * 0.05) * Math.cos(z * 0.05) * 0.52 +
    Math.sin(x * 0.12 + 1.1) * Math.sin(z * 0.11) * 0.2;

  // Expanded canyon rim starting at r = 61m -> 90m, sealed tightly behind the rear pit past z = 65.5
  const inRearAlcove = z > 54.0 && z < 65.2 && Math.abs(x) < 5.5;
  const rimEffectiveR = inRearAlcove ? Math.max(0, r - 4.0) : r;
  let rim = 0;
  if (rimEffectiveR > 61.0) {
    const t = Math.min(1, (rimEffectiveR - 61.0) / 26);
    const smooth = t * t * (3 - 2 * t);
    rim = smooth * 21.0 + Math.sin(Math.atan2(z, x) * 6) * smooth * 2.2;
  }

  const centerFade = Math.min(1, Math.max(0, (r - 8) / 14));
  return undulation * centerFade + streamDip + pagodaHill + startHill + secretPitDip + rim;
}

const _nTmpA = new THREE.Vector3();
const _nTmpB = new THREE.Vector3();
const _nTmpC = new THREE.Vector3();

export function groundNormalAt(x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
  const eps = 0.3;
  const hL = groundHeightAt(x - eps, z);
  const hR = groundHeightAt(x + eps, z);
  const hD = groundHeightAt(x, z - eps);
  const hU = groundHeightAt(x, z + eps);
  out.set(hL - hR, 2 * eps, hD - hU).normalize();
  return out;
}

const _localP = new THREE.Vector3();
const _clamped = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _worldNormal = new THREE.Vector3();
const _cylBaseToP = new THREE.Vector3();
const _cylProj = new THREE.Vector3();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _probe = new THREE.Vector3();

function buildSignTexture(title: string, subtitle: string, bg: string, border: string, fg: string) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 192;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 192);
  ctx.strokeStyle = border;
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 496, 176);

  ctx.fillStyle = fg;
  ctx.font = 'bold 42px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, 256, 72);

  ctx.font = 'bold 26px monospace';
  ctx.globalAlpha = 0.88;
  ctx.fillText(subtitle, 256, 132);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createListBoardGroup(
  title: string,
  names: string[],
  slotCount: number,
  bg: string,
  border: string,
  trimMat: THREE.Material,
  woodMat: THREE.Material,
  roofSlateMat: THREE.Material,
  track: <T extends { dispose: () => void }>(item: T) => T,
) {
  const group = new THREE.Group();

  // Wall-mounting back plate
  const backPlate = new THREE.Mesh(track(new THREE.BoxGeometry(2.68, 1.66, 0.08)), trimMat);
  backPlate.position.set(0, 0, -0.04);
  group.add(backPlate);

  // Wooden frame
  const frameBox = new THREE.Mesh(track(new THREE.BoxGeometry(2.6, 1.58, 0.06)), woodMat);
  frameBox.position.set(0, 0, 0);
  group.add(frameBox);

  // Decorative top cap
  const roofCap = new THREE.Mesh(track(new THREE.BoxGeometry(2.76, 0.12, 0.18)), roofSlateMat);
  roofCap.position.set(0, 0.84, 0.04);
  group.add(roofCap);

  // Decorative bottom ledge
  const baseLedge = new THREE.Mesh(track(new THREE.BoxGeometry(2.7, 0.08, 0.14)), trimMat);
  baseLedge.position.set(0, -0.82, 0.03);
  group.add(baseLedge);

  const c = document.createElement('canvas');
  c.width = 768;
  c.height = 480;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 768, 480);
  ctx.strokeStyle = border;
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 752, 464);

  // Header Title
  ctx.fillStyle = border;
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${title} (${slotCount} SLOTS)`, 384, 44);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(28, 74);
  ctx.lineTo(740, 74);
  ctx.stroke();

  // Multi-column slot grid (2 cols x 10 rows for 20 Devs; 5 cols x 10 rows for 50 Beta Testers)
  const cols = slotCount > 24 ? 5 : 2;
  const rows = Math.ceil(slotCount / cols);
  const padX = 24;
  const usableW = 768 - padX * 2;
  const colW = usableW / cols;
  const startY = 92;
  const rowH = (480 - startY - 22) / rows;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = slotCount > 24 ? 'bold 15px monospace' : 'bold 21px monospace';

  for (let i = 0; i < slotCount; i++) {
    const col = Math.floor(i / rows);
    const row = i % rows;
    const x = padX + col * colW + 4;
    const y = startY + row * rowH + rowH * 0.5;
    const entry = names[i];
    if (entry) {
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`${i + 1}.${entry}`, x, y, colW - 8);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillText(`${i + 1}. ---`, x, y, colW - 8);
    }
  }

  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  const screen = new THREE.Mesh(
    track(new THREE.PlaneGeometry(2.46, 1.44)),
    track(new THREE.MeshBasicMaterial({ map: tex })),
  );
  screen.position.set(0, 0, 0.035);
  group.add(screen);

  return group;
}

export function buildCanopyWorld(
  scene: THREE.Scene,
  textures: TextureBundle,
  lighting?: {
    skyDome: THREE.Mesh;
    hemiLight: THREE.HemisphereLight;
    sunLight: THREE.DirectionalLight;
    rimLight: THREE.DirectionalLight;
  },
): CanopyWorld {
  const sakuraGroup = new THREE.Group();
  const hallwayGroup = new THREE.Group();
  hallwayGroup.visible = false;
  scene.add(sakuraGroup);
  scene.add(hallwayGroup);

  const sakuraColliders: WorldCollider[] = [];
  const hallwayColliders: WorldCollider[] = [];
  let activeMode: GameMode = 'tag';
  let activeColliders: WorldCollider[] = sakuraColliders;

  const disposables: { dispose: () => void }[] = [];
  const buttons: WorldInteractiveButton[] = [];
  const lanternLights: THREE.PointLight[] = [];
  const sconceLights: { light: THREE.PointLight; phase: number; base: number }[] = [];

  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // Shared Stylized Materials
  const barkMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.bark,
      roughness: 0.9,
      metalness: 0.02,
      flatShading: true,
    }),
  );

  const woodMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.wood,
      roughness: 0.8,
      metalness: 0.04,
      flatShading: true,
    }),
  );

  const crimsonWoodMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.wood,
      color: 0xa1322a,
      roughness: 0.72,
      metalness: 0.06,
      flatShading: true,
    }),
  );

  const roofSlateMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x3b3545,
      roughness: 0.82,
      metalness: 0.14,
      flatShading: true,
    }),
  );

  const stoneMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.stone,
      roughness: 0.88,
      metalness: 0.04,
      flatShading: true,
    }),
  );

  const sakuraMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.leaves,
      roughness: 0.82,
      metalness: 0.0,
      flatShading: true,
    }),
  );

  const lanternMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.lantern,
      emissiveMap: textures.lantern,
      emissive: 0xffaa44,
      emissiveIntensity: 1.45,
      roughness: 0.5,
      flatShading: true,
    }),
  );

  const ropeMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x9e744e,
      roughness: 0.88,
      flatShading: true,
    }),
  );

  const addBox = (
    w: number,
    h: number,
    d: number,
    pos: THREE.Vector3,
    euler: THREE.Euler,
    mat: THREE.Material,
    surface: SurfaceType,
    bounceBoost = 1.0,
    parent: THREE.Object3D = sakuraGroup,
    castShadow = true,
    colliderTarget: WorldCollider[] = sakuraColliders,
  ) => {
    const geo = track(new THREE.BoxGeometry(w, h, d));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pos);
    mesh.rotation.copy(euler);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    parent.add(mesh);

    const quat = new THREE.Quaternion().setFromEuler(euler);
    const invQuat = quat.clone().invert();
    const boxCol: BoxCollider = {
      kind: 'box',
      center: pos.clone(),
      halfExtents: new THREE.Vector3(w * 0.5, h * 0.5, d * 0.5),
      quaternion: quat,
      invQuaternion: invQuat,
      surface,
      bounceBoost,
    };
    colliderTarget.push(boxCol);
    return mesh;
  };

  const addCylinderBetween = (
    start: THREE.Vector3,
    end: THREE.Vector3,
    radiusBottom: number,
    radiusTop: number,
    mat: THREE.Material,
    surface: SurfaceType,
    radialSegs = 8,
    parent: THREE.Object3D = sakuraGroup,
    colliderTarget: WorldCollider[] = sakuraColliders,
  ) => {
    const dir = end.clone().sub(start);
    const height = dir.length();
    const axis = dir.clone().normalize();
    const mid = start.clone().addScaledVector(axis, height * 0.5);

    const geo = track(new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegs));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);

    const col: CylinderCollider = {
      kind: 'cylinder',
      base: start.clone(),
      axis,
      height,
      radiusBottom,
      radiusTop,
      surface,
    };
    colliderTarget.push(col);
    return mesh;
  };

  const addTouchableSakuraCrown = (
    pos: THREE.Vector3,
    scaleX: number,
    scaleY: number,
    scaleZ: number,
    geo: THREE.BufferGeometry,
  ) => {
    const crown = new THREE.Mesh(geo, sakuraMat);
    crown.position.copy(pos);
    crown.scale.set(scaleX, scaleY, scaleZ);
    crown.rotation.set(0.15, pos.x * 0.3, 0.1);
    crown.castShadow = true;
    crown.receiveShadow = true;
    sakuraGroup.add(crown);

    const sphereCol: SphereCollider = {
      kind: 'sphere',
      center: pos.clone(),
      radius: 2.25 * Math.max(scaleX, scaleZ),
      scaleY: scaleY / Math.max(scaleX, scaleZ),
      surface: 'leaves',
      bounceBoost: 0.94,
    };
    sakuraColliders.push(sphereCol);
    return crown;
  };

  // 1. 2x Expanded Sunset Meadow & Canyon Valley Terrain (360 x 360m)
  const terrainSize = 360;
  const terrainSegs = 180;
  const terrainGeo = track(
    new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs),
  );
  terrainGeo.rotateX(-Math.PI / 2);
  const posAttr = terrainGeo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);
  const grassCol = new THREE.Color(0xffffff);
  const cliffCol = new THREE.Color(0x9b8698);
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const y = groundHeightAt(x, z);
    posAttr.setY(i, y);

    const r = Math.hypot(x, z);
    const blend = Math.max(0, Math.min(1, (r - 56) / 22));
    const c = grassCol.clone().lerp(cliffCol, blend * 0.58);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  const terrainMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.grass,
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02,
      flatShading: true,
    }),
  );
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  sakuraGroup.add(terrainMesh);

  // 1b. Winding Crystal Blue Stream + Stepping Stones
  const streamPoints: THREE.Vector3[] = [];
  for (let z = -62; z <= 46; z += 4.0) {
    const sx = -4.2 + Math.sin(z * 0.045) * 6.2;
    streamPoints.push(new THREE.Vector3(sx, -0.1, z));
  }
  const streamCurve = new THREE.CatmullRomCurve3(streamPoints);
  const streamGeo = track(new THREE.TubeGeometry(streamCurve, 72, 2.8, 6, false));
  streamGeo.scale(1.0, 0.08, 1.0);
  const streamMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.water,
      roughness: 0.25,
      metalness: 0.12,
      flatShading: true,
    }),
  );
  const streamMesh = new THREE.Mesh(streamGeo, streamMat);
  streamMesh.position.y = -0.02;
  streamMesh.receiveShadow = true;
  sakuraGroup.add(streamMesh);

  for (let i = 0; i < 16; i++) {
    const t = i / 15;
    const px = -14.0 + t * 28.0;
    const pz = 22.0 - t * 6.4 + Math.sin(i * 1.4) * 0.7;
    const py = Math.max(-0.02, groundHeightAt(px, pz) + 0.09);
    addBox(
      1.35 + (i % 2) * 0.25,
      0.24,
      1.1 + ((i + 1) % 2) * 0.2,
      new THREE.Vector3(px, py, pz),
      new THREE.Euler(0, i * 0.45, 0),
      stoneMat,
      'stone',
    );
  }

  // 2. Centerpiece: Giant Sakura Cherry Blossom Tree at (-6.0, y, -14.0)
  const treeCenter = new THREE.Vector3(-6.0, groundHeightAt(-6.0, -14.0), -14.0);
  const trunkTop = new THREE.Vector3(-6.0, treeCenter.y + 18.5, -14.0);
  addCylinderBetween(
    treeCenter.clone().add(new THREE.Vector3(0, -0.5, 0)),
    trunkTop,
    3.0,
    1.75,
    barkMat,
    'bark',
    9,
  );

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.35;
    const rootStart = new THREE.Vector3(
      treeCenter.x + Math.cos(a) * 6.4,
      groundHeightAt(treeCenter.x + Math.cos(a) * 6.4, treeCenter.z + Math.sin(a) * 6.4) - 0.3,
      treeCenter.z + Math.sin(a) * 6.4,
    );
    const rootEnd = new THREE.Vector3(
      treeCenter.x + Math.cos(a) * 1.8,
      treeCenter.y + 3.6,
      treeCenter.z + Math.sin(a) * 1.8,
    );
    addCylinderBetween(rootStart, rootEnd, 0.92, 0.56, barkMat, 'bark', 7);
  }

  const branchConfigs = [
    { startH: 6.2, angle: 0.25, len: 10.6, rise: 3.1, r0: 0.85, r1: 0.46 },
    { startH: 7.8, angle: 1.38, len: 11.4, rise: 3.4, r0: 0.82, r1: 0.44 },
    { startH: 9.4, angle: 2.48, len: 10.9, rise: 3.2, r0: 0.78, r1: 0.42 },
    { startH: 11.0, angle: 3.62, len: 10.4, rise: 3.6, r0: 0.74, r1: 0.4 },
    { startH: 12.6, angle: 4.78, len: 9.4, rise: 3.2, r0: 0.68, r1: 0.38 },
    { startH: 14.4, angle: 5.68, len: 8.6, rise: 3.0, r0: 0.64, r1: 0.34 },
  ];

  const blossomGeo = track(new THREE.DodecahedronGeometry(2.8, 0));
  branchConfigs.forEach((b) => {
    const start = new THREE.Vector3(
      treeCenter.x + Math.cos(b.angle) * 1.5,
      treeCenter.y + b.startH,
      treeCenter.z + Math.sin(b.angle) * 1.5,
    );
    const end = new THREE.Vector3(
      treeCenter.x + Math.cos(b.angle) * (1.5 + b.len),
      treeCenter.y + b.startH + b.rise,
      treeCenter.z + Math.sin(b.angle) * (1.5 + b.len),
    );
    addCylinderBetween(start, end, b.r0, b.r1, barkMat, 'bark', 8);

    addTouchableSakuraCrown(
      end.clone().add(new THREE.Vector3(0, 1.5, 0)),
      1.7,
      1.0,
      1.7,
      blossomGeo,
    );
  });

  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    addTouchableSakuraCrown(
      new THREE.Vector3(
        treeCenter.x + Math.cos(a) * 3.8,
        treeCenter.y + 19.2 + (i % 2) * 1.4,
        treeCenter.z + Math.sin(a) * 3.8,
      ),
      2.0,
      1.1,
      2.0,
      blossomGeo,
    );
  }

  // 3. Authentic Multi-Tier Japanese Pagoda + Golden Finial on Hilltop (26.0, 5.4, -25.0)
  const pagX = 26.0;
  const pagZ = -25.0;
  const pagDeckY = 5.4;
  const shojiMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xffc870,
      emissiveIntensity: 0.42,
      roughness: 0.65,
      flatShading: true,
    }),
  );
  const goldMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xb45309,
      emissiveIntensity: 0.25,
      roughness: 0.28,
      metalness: 0.85,
      flatShading: true,
    }),
  );
  const bambooMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x3e7d47,
      roughness: 0.68,
      metalness: 0.04,
      flatShading: true,
    }),
  );

  // Stone Foundation Plinth + Wooden Veranda
  addBox(10.8, 0.7, 10.8, new THREE.Vector3(pagX, pagDeckY - 0.5, pagZ), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
  addBox(9.4, 0.5, 9.4, new THREE.Vector3(pagX, pagDeckY, pagZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');

  const pillarOffsets = [
    [-3.8, -3.8],
    [3.8, -3.8],
    [-3.8, 3.8],
    [3.8, 3.8],
  ];
  pillarOffsets.forEach(([ox, oz]) => {
    addBox(
      0.52,
      4.5,
      0.52,
      new THREE.Vector3(pagX + ox, pagDeckY + 2.35, pagZ + oz),
      new THREE.Euler(0, 0, 0),
      crimsonWoodMat,
      'wood',
    );
  });
  addBox(7.2, 0.25, 0.25, new THREE.Vector3(pagX, pagDeckY + 1.2, pagZ - 4.0), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(0.25, 0.25, 7.2, new THREE.Vector3(pagX + 4.0, pagDeckY + 1.2, pagZ), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(0.25, 0.25, 7.2, new THREE.Vector3(pagX - 4.0, pagDeckY + 1.2, pagZ), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');

  // Tier 1 Shoji Core + Curved Eaves
  addBox(4.8, 3.8, 4.8, new THREE.Vector3(pagX, pagDeckY + 2.1, pagZ), new THREE.Euler(0, 0, 0), shojiMat, 'wood');
  addBox(10.0, 0.75, 10.0, new THREE.Vector3(pagX, pagDeckY + 4.8, pagZ), new THREE.Euler(0, 0, 0), roofSlateMat, 'stone');
  const tier1Roof = new THREE.Mesh(track(new THREE.ConeGeometry(7.6, 2.2, 4)), roofSlateMat);
  tier1Roof.position.set(pagX, pagDeckY + 5.6, pagZ);
  tier1Roof.rotation.y = Math.PI / 4;
  tier1Roof.castShadow = true;
  tier1Roof.receiveShadow = true;
  sakuraGroup.add(tier1Roof);

  // Tier 2 Shoji Core + Roof
  addBox(3.6, 2.6, 3.6, new THREE.Vector3(pagX, pagDeckY + 6.9, pagZ), new THREE.Euler(0, 0, 0), shojiMat, 'wood');
  addBox(7.4, 0.65, 7.4, new THREE.Vector3(pagX, pagDeckY + 8.3, pagZ), new THREE.Euler(0, 0, 0), roofSlateMat, 'stone');
  const tier2Roof = new THREE.Mesh(track(new THREE.ConeGeometry(5.8, 1.9, 4)), roofSlateMat);
  tier2Roof.position.set(pagX, pagDeckY + 9.1, pagZ);
  tier2Roof.rotation.y = Math.PI / 4;
  tier2Roof.castShadow = true;
  sakuraGroup.add(tier2Roof);

  // Tier 3 Top Shrine + Roof + Golden Sorin Spire
  addBox(2.4, 2.0, 2.4, new THREE.Vector3(pagX, pagDeckY + 10.2, pagZ), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  const tier3Roof = new THREE.Mesh(track(new THREE.ConeGeometry(4.2, 1.8, 4)), roofSlateMat);
  tier3Roof.position.set(pagX, pagDeckY + 11.7, pagZ);
  tier3Roof.rotation.y = Math.PI / 4;
  tier3Roof.castShadow = true;
  sakuraGroup.add(tier3Roof);

  const spireMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.08, 0.22, 2.6, 8)), goldMat);
  spireMesh.position.set(pagX, pagDeckY + 13.4, pagZ);
  sakuraGroup.add(spireMesh);
  const spireOrb = new THREE.Mesh(track(new THREE.OctahedronGeometry(0.32, 0)), goldMat);
  spireOrb.position.set(pagX, pagDeckY + 14.7, pagZ);
  sakuraGroup.add(spireOrb);

  // Climbable Ramp up to Pagoda
  addBox(
    3.8,
    0.45,
    13.5,
    new THREE.Vector3(19.5, 3.2, -13.5),
    new THREE.Euler(0.32, -0.45, 0),
    woodMat,
    'wood',
    1.1,
  );

  // 3b. Grand Vermilion Torii Gates + Traditional Shinto Tea House + Red Drum Bridge + Bamboo + Mt. Fuji
  const buildToriiGate = (tx: number, tz: number, yaw: number, scale = 1.0) => {
    const gy = groundHeightAt(tx, tz);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const placeLocal = (lx: number, ly: number, lz: number) =>
      new THREE.Vector3(tx + lx * cosY + lz * sinY, gy + ly, tz - lx * sinY + lz * cosY);

    const span = 3.2 * scale;
    const h = 6.2 * scale;
    // Stone pillar bases (Kamebara)
    addBox(1.1 * scale, 0.9 * scale, 1.1 * scale, placeLocal(-span, 0.4 * scale, 0), new THREE.Euler(0, yaw, 0), stoneMat, 'stone');
    addBox(1.1 * scale, 0.9 * scale, 1.1 * scale, placeLocal(span, 0.4 * scale, 0), new THREE.Euler(0, yaw, 0), stoneMat, 'stone');
    // Vermilion Hashira pillars
    addCylinderBetween(
      placeLocal(-span, 0.6 * scale, 0),
      placeLocal(-span * 0.92, h, 0),
      0.42 * scale,
      0.34 * scale,
      crimsonWoodMat,
      'wood',
      8,
    );
    addCylinderBetween(
      placeLocal(span, 0.6 * scale, 0),
      placeLocal(span * 0.92, h, 0),
      0.42 * scale,
      0.34 * scale,
      crimsonWoodMat,
      'wood',
      8,
    );
    // Nuki lower tie beam & Kasagi top lintel + black slate Kasagi cap
    addBox(span * 2.55, 0.45 * scale, 0.46 * scale, placeLocal(0, h * 0.76, 0), new THREE.Euler(0, yaw, 0), crimsonWoodMat, 'wood');
    addBox(span * 2.9, 0.56 * scale, 0.7 * scale, placeLocal(0, h, 0), new THREE.Euler(0, yaw, 0), crimsonWoodMat, 'wood', 1.08);
    addBox(span * 3.05, 0.36 * scale, 0.9 * scale, placeLocal(0, h + 0.4 * scale, 0), new THREE.Euler(0, yaw, 0), roofSlateMat, 'stone', 1.1);
    // Upturned Kasagi wing tips
    addBox(1.2 * scale, 0.44 * scale, 0.85 * scale, placeLocal(-span * 1.48, h + 0.48 * scale, 0), new THREE.Euler(0, yaw, -0.22), roofSlateMat, 'stone');
    addBox(1.2 * scale, 0.44 * scale, 0.85 * scale, placeLocal(span * 1.48, h + 0.48 * scale, 0), new THREE.Euler(0, yaw, 0.22), roofSlateMat, 'stone');
    // Center tablet (Gakuzuka)
    addBox(0.9 * scale, 1.1 * scale, 0.36 * scale, placeLocal(0, h * 0.88, 0), new THREE.Euler(0, yaw, 0), bwFrameMatHelper(), 'wood');
  };

  function bwFrameMatHelper() {
    return roofSlateMat;
  }

  // Distant Mountain Shrine Torii Gate (gate in front of Start Hub removed!)
  buildToriiGate(14.0, -7.5, -0.52, 0.92);

  // Shinto Tea House / Shrine Pavilion on the West Meadow (-22, y, -2)
  const teaX = -22.0;
  const teaZ = -2.0;
  const teaY = groundHeightAt(teaX, teaZ) + 0.65;
  addBox(8.4, 0.5, 7.6, new THREE.Vector3(teaX, teaY, teaZ), new THREE.Euler(0, 0.18, 0), woodMat, 'wood');
  addBox(6.2, 3.4, 5.4, new THREE.Vector3(teaX, teaY + 1.9, teaZ), new THREE.Euler(0, 0.18, 0), shojiMat, 'wood');
  [[-3.6, -3.2], [3.6, -3.2], [-3.6, 3.2], [3.6, 3.2]].forEach(([ox, oz]) => {
    addBox(0.36, 3.6, 0.36, new THREE.Vector3(teaX + ox, teaY + 2.0, teaZ + oz), new THREE.Euler(0, 0.18, 0), crimsonWoodMat, 'wood');
  });
  const teaRoof = new THREE.Mesh(track(new THREE.ConeGeometry(6.8, 2.3, 4)), roofSlateMat);
  teaRoof.position.set(teaX, teaY + 4.8, teaZ);
  teaRoof.rotation.y = Math.PI / 4 + 0.18;
  teaRoof.castShadow = true;
  sakuraGroup.add(teaRoof);
  addBox(9.2, 0.45, 8.4, new THREE.Vector3(teaX, teaY + 3.9, teaZ), new THREE.Euler(0, 0.18, 0), roofSlateMat, 'stone');

  // Arched Red Japanese Drum Bridge (Taiko-bashi) spanning the stream around (-4.2, y, 10.0)
  const brX = -3.8;
  const brZ = 10.5;
  const bridgeSegs = [
    { ox: -4.2, oy: 0.45, tilt: 0.28 },
    { ox: -1.6, oy: 1.08, tilt: 0.12 },
    { ox: 1.1, oy: 1.12, tilt: -0.1 },
    { ox: 3.7, oy: 0.5, tilt: -0.28 },
  ];
  bridgeSegs.forEach((seg) => {
    addBox(2.9, 0.3, 3.6, new THREE.Vector3(brX + seg.ox, seg.oy, brZ), new THREE.Euler(0, 0, seg.tilt), crimsonWoodMat, 'wood', 1.05);
    addBox(2.9, 0.72, 0.2, new THREE.Vector3(brX + seg.ox, seg.oy + 0.5, brZ - 1.7), new THREE.Euler(0, 0, seg.tilt), crimsonWoodMat, 'wood');
    addBox(2.9, 0.72, 0.2, new THREE.Vector3(brX + seg.ox, seg.oy + 0.5, brZ + 1.7), new THREE.Euler(0, 0, seg.tilt), crimsonWoodMat, 'wood');
  });

  // Stone Toro Lanterns along shrine & stream path
  const toroSpots = [
    { x: -7.5, z: 36.0 },
    { x: 7.5, z: 36.0 },
    { x: 10.5, z: -4.5 },
    { x: -16.0, z: -7.0 },
  ];
  toroSpots.forEach((t) => {
    const gy = groundHeightAt(t.x, t.z);
    addBox(0.85, 0.4, 0.85, new THREE.Vector3(t.x, gy + 0.2, t.z), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
    addCylinderBetween(new THREE.Vector3(t.x, gy + 0.3, t.z), new THREE.Vector3(t.x, gy + 1.8, t.z), 0.22, 0.18, stoneMat, 'stone', 6);
    const firebox = new THREE.Mesh(track(new THREE.BoxGeometry(0.46, 0.46, 0.46)), lanternMat);
    firebox.position.set(t.x, gy + 2.05, t.z);
    sakuraGroup.add(firebox);
    const cap = new THREE.Mesh(track(new THREE.ConeGeometry(0.75, 0.5, 4)), stoneMat);
    cap.position.set(t.x, gy + 2.52, t.z);
    cap.rotation.y = Math.PI / 4;
    sakuraGroup.add(cap);
  });

  // Japanese Bamboo Grove Clusters (InstancedMesh for crisp VR performance!)
  const bambooCount = 46;
  const bambooGeo = track(new THREE.CylinderGeometry(0.11, 0.14, 9.5, 6));
  const bambooMesh = new THREE.InstancedMesh(bambooGeo, bambooMat, bambooCount);
  const bDummy = new THREE.Object3D();
  for (let i = 0; i < bambooCount; i++) {
    const clusterA = i < 24;
    const cx = clusterA ? -22.0 : 18.0;
    const cz = clusterA ? -31.0 : 30.0;
    const bx = cx + (((i * 29) % 14) - 7) * 0.9;
    const bz = cz + (((i * 43) % 14) - 7) * 0.9;
    const by = groundHeightAt(bx, bz);
    const hScale = 0.78 + (i % 5) * 0.14;
    bDummy.position.set(bx, by + 4.4 * hScale, bz);
    bDummy.rotation.set(((i % 3) - 1) * 0.04, i * 0.5, (((i + 1) % 3) - 1) * 0.04);
    bDummy.scale.set(1, hScale, 1);
    bDummy.updateMatrix();
    bambooMesh.setMatrixAt(i, bDummy.matrix);
  }
  bambooMesh.instanceMatrix.needsUpdate = true;
  bambooMesh.computeBoundingSphere();
  sakuraGroup.add(bambooMesh);

  // Distant Mount Fuji Silhouette on the Northern Horizon
  const fujiBaseMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x5c4f73,
      roughness: 0.96,
      flatShading: true,
      fog: false,
    }),
  );
  const fujiSnowMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffeef6,
      emissive: 0x593d54,
      emissiveIntensity: 0.18,
      roughness: 0.8,
      flatShading: true,
      fog: false,
    }),
  );
  const fujiCone = new THREE.Mesh(track(new THREE.ConeGeometry(84, 58, 12)), fujiBaseMat);
  fujiCone.position.set(-8, 25, -185);
  sakuraGroup.add(fujiCone);
  const fujiSnow = new THREE.Mesh(track(new THREE.ConeGeometry(31, 21, 12)), fujiSnowMat);
  fujiSnow.position.set(-8, 44.5, -185);
  sakuraGroup.add(fujiSnow);

  // 4. Starting Stump Login Hub (0, 9.0, 56.5) + Secret Hidden Hole Behind Spawn
  const hubX = 0;
  const hubZ = 56.5;
  const hubDeckY = 9.0;
  const sakuraSpawnPos = new THREE.Vector3(hubX, hubDeckY + 1.4, hubZ + 0.5);
  const shadowSpawnPos = new THREE.Vector3(0, 1.4, 83.0);
  const startSpawnPos = sakuraSpawnPos.clone();

  addBox(12.0, 0.55, 11.0, new THREE.Vector3(hubX, hubDeckY, hubZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  addCylinderBetween(
    new THREE.Vector3(hubX, groundHeightAt(hubX, hubZ) - 1.0, hubZ),
    new THREE.Vector3(hubX, hubDeckY - 0.1, hubZ),
    6.4,
    5.8,
    barkMat,
    'bark',
    10,
  );

  // Left & Right Stump Walls + Front Exit Arch
  addBox(0.65, 4.4, 11.0, new THREE.Vector3(hubX - 5.7, hubDeckY + 2.3, hubZ), new THREE.Euler(0, 0, 0), barkMat, 'bark');
  const rightHubWallMesh = addBox(0.65, 4.4, 11.0, new THREE.Vector3(hubX + 5.7, hubDeckY + 2.3, hubZ), new THREE.Euler(0, 0, 0), barkMat, 'bark');
  addBox(2.6, 4.4, 0.6, new THREE.Vector3(hubX - 4.4, hubDeckY + 2.3, hubZ - 5.2), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(2.6, 4.4, 0.6, new THREE.Vector3(hubX + 4.4, hubDeckY + 2.3, hubZ - 5.2), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(12.4, 0.7, 11.8, new THREE.Vector3(hubX, hubDeckY + 4.75, hubZ), new THREE.Euler(0, 0, 0), roofSlateMat, 'stone');

  // Solid Back Wall of Start Hub (secret is down in the ground BEHIND the stump, not inside it!)
  addBox(12.0, 4.4, 0.65, new THREE.Vector3(hubX, hubDeckY + 2.3, hubZ + 5.3), new THREE.Euler(0, 0, 0), barkMat, 'bark');

  // Right-Side Start Hub Live Mirror (so players can see themselves, cosmetics & colors!)
  const mirrorX = hubX + 5.26;
  const mirrorY = hubDeckY + 1.85;
  const mirrorZ = hubZ - 0.55;
  const mirrorFrameMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x18181b,
      roughness: 0.35,
      metalness: 0.65,
      flatShading: true,
    }),
  );
  const mirrorTrimMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.28,
      metalness: 0.78,
    }),
  );
  const mirrorBacking = new THREE.Mesh(track(new THREE.BoxGeometry(0.14, 3.05, 3.65)), mirrorFrameMat);
  mirrorBacking.position.set(mirrorX + 0.08, mirrorY, mirrorZ);
  sakuraGroup.add(mirrorBacking);

  const mirrorGoldRim = new THREE.Mesh(track(new THREE.BoxGeometry(0.1, 3.18, 3.78)), mirrorTrimMat);
  mirrorGoldRim.position.set(mirrorX + 0.11, mirrorY, mirrorZ);
  sakuraGroup.add(mirrorGoldRim);

  const mirrorMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: true,
    }),
  );
  const mirrorGeo = track(new THREE.PlaneGeometry(3.35, 2.75));
  const mirrorUvAttr = mirrorGeo.attributes.uv;
  for (let i = 0; i < mirrorUvAttr.count; i++) {
    mirrorUvAttr.setX(i, 1 - mirrorUvAttr.getX(i));
  }
  mirrorUvAttr.needsUpdate = true;
  const mirrorMesh = new THREE.Mesh(mirrorGeo, mirrorMat);
  mirrorMesh.position.set(mirrorX - 0.01, mirrorY, mirrorZ);
  mirrorMesh.rotation.y = -Math.PI / 2; // Faces inward (-X) toward spawn
  sakuraGroup.add(mirrorMesh);

  const mirrorSignTex = track(
    buildSignTexture('MIRROR', 'LOOK HERE TO SEE YOURSELF', '#111827', '#f59e0b', '#fde68a'),
  );
  const mirrorSign = new THREE.Mesh(
    track(new THREE.PlaneGeometry(2.1, 0.52)),
    track(new THREE.MeshBasicMaterial({ map: mirrorSignTex })),
  );
  mirrorSign.position.set(mirrorX - 0.02, mirrorY + 1.88, mirrorZ);
  mirrorSign.rotation.y = -Math.PI / 2;
  sakuraGroup.add(mirrorSign);

  // Secret Hidden Ground Hole BEHIND the Back of the Stump (x = 0, z = 63.8)
  const pitZ = 63.8;
  const pitGroundY = groundHeightAt(hubX, pitZ);
  addBox(4.8, 0.35, 4.4, new THREE.Vector3(hubX, pitGroundY - 0.05, pitZ), new THREE.Euler(0, 0, 0), stoneMat, 'stone');

  // Solid Stone Enclosure & Sealed Rear Canyon Barrier behind the stump so players CANNOT escape out the back!
  addBox(12.0, 22.0, 2.2, new THREE.Vector3(hubX, pitGroundY + 9.0, pitZ + 3.2), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
  addBox(2.0, 14.0, 6.2, new THREE.Vector3(hubX - 4.6, pitGroundY + 5.5, pitZ + 0.2), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
  addBox(2.0, 14.0, 6.2, new THREE.Vector3(hubX + 4.6, pitGroundY + 5.5, pitZ + 0.2), new THREE.Euler(0, 0, 0), stoneMat, 'stone');

  const secretLight = new THREE.PointLight(0xff3b3b, 2.8, 13, 1.8);
  secretLight.position.set(hubX, pitGroundY + 2.8, pitZ);
  sakuraGroup.add(secretLight);

  // Kept Button: Secret Red BETA TESTER Shirt Button + Mannequin directly behind the stump!
  const shirtPedestalPos = new THREE.Vector3(hubX, pitGroundY + 0.52, pitZ + 0.15);
  addBox(0.95, 0.82, 0.95, shirtPedestalPos, new THREE.Euler(0, 0, 0), stoneMat, 'stone');

  const redBtnMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xb91c1c,
      emissiveIntensity: 0.95,
      roughness: 0.3,
    }),
  );
  const shirtBtnMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.24, 0.26, 0.14, 12)), redBtnMat);
  const shirtBtnBaseY = shirtPedestalPos.y + 0.48;
  shirtBtnMesh.position.set(shirtPedestalPos.x, shirtBtnBaseY, shirtPedestalPos.z);
  sakuraGroup.add(shirtBtnMesh);

  buttons.push({
    id: 'beta_shirt',
    modeFilter: 'sakura',
    worldPos: new THREE.Vector3(shirtPedestalPos.x, shirtBtnBaseY, shirtPedestalPos.z),
    radius: 0.52,
    capMesh: shirtBtnMesh,
    baseY: shirtBtnBaseY,
    pressAnim: 0,
    cooldown: 0,
  });

  // 3D Star Mannequin right ABOVE the button wearing the Red BETA TESTER Shirt!
  const shirtMannequin = createGorillaRig(0x3b6e4c, {
    furTexture: textures.fur,
  });
  setGorillaCosmetics(shirtMannequin, 'beta_tester', null);
  shirtMannequin.root.scale.setScalar(0.88);
  shirtMannequin.root.position.set(hubX, shirtBtnBaseY + 1.02, shirtPedestalPos.z + 0.2);
  shirtMannequin.root.rotation.y = Math.PI;
  sakuraGroup.add(shirtMannequin.root);

  const shirtSignTex = track(
    buildSignTexture('BETA TESTER', 'TOUCH RED BUTTON FOR SHIRT', '#450a0a', '#ef4444', '#ffffff'),
  );
  const shirtSign = new THREE.Mesh(
    track(new THREE.PlaneGeometry(1.9, 0.7)),
    track(new THREE.MeshBasicMaterial({ map: shirtSignTex })),
  );
  shirtSign.position.set(hubX, shirtBtnBaseY + 2.05, shirtPedestalPos.z + 0.45);
  shirtSign.rotation.y = Math.PI;
  sakuraGroup.add(shirtSign);

  // Start Hub Menu Button (Stationed in-world menu & RGB 1-10 + Cosmetics!)
  const sakuraMenuPedestalPos = new THREE.Vector3(hubX - 3.6, hubDeckY + 0.62, hubZ - 3.6);
  const menuPedMat = track(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.45, metalness: 0.35, flatShading: true }),
  );
  const menuBtnGlowMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xd97706,
      emissiveIntensity: 0.9,
      roughness: 0.3,
    }),
  );
  addBox(0.86, 0.78, 0.86, sakuraMenuPedestalPos, new THREE.Euler(0, 0, 0), menuPedMat, 'stone');
  const sakuraMenuBtnMesh = new THREE.Mesh(
    track(new THREE.CylinderGeometry(0.24, 0.26, 0.14, 14)),
    menuBtnGlowMat,
  );
  const sakuraMenuBtnBaseY = sakuraMenuPedestalPos.y + 0.46;
  sakuraMenuBtnMesh.position.set(sakuraMenuPedestalPos.x, sakuraMenuBtnBaseY, sakuraMenuPedestalPos.z);
  sakuraGroup.add(sakuraMenuBtnMesh);

  buttons.push({
    id: 'menu_button',
    modeFilter: 'sakura',
    worldPos: new THREE.Vector3(sakuraMenuPedestalPos.x, sakuraMenuBtnBaseY, sakuraMenuPedestalPos.z),
    radius: 0.5,
    capMesh: sakuraMenuBtnMesh,
    baseY: sakuraMenuBtnBaseY,
    pressAnim: 0,
    cooldown: 0,
  });

  const sakuraMenuSignTex = track(
    buildSignTexture('START MENU', 'PRESS FOR RGB · MODES · COSMETICS', '#0f172a', '#f59e0b', '#fef3c7'),
  );
  const sakuraMenuSign = new THREE.Mesh(
    track(new THREE.PlaneGeometry(1.72, 0.56)),
    track(new THREE.MeshBasicMaterial({ map: sakuraMenuSignTex })),
  );
  sakuraMenuSign.position.set(sakuraMenuPedestalPos.x, sakuraMenuBtnBaseY + 0.58, sakuraMenuPedestalPos.z);
  sakuraMenuSign.rotation.y = 0.45;
  sakuraGroup.add(sakuraMenuSign);

  const menuAnchorSakura: WorldAnchorPose = {
    pos: new THREE.Vector3(hubX - 2.35, hubDeckY + 1.92, hubZ - 3.95),
    rotY: 0.38,
  };

  // Warm Hub Lantern
  const hubLantern = new THREE.Mesh(track(new THREE.CylinderGeometry(0.36, 0.36, 0.85, 8)), lanternMat);
  hubLantern.position.set(hubX + 3.6, hubDeckY + 3.6, hubZ - 3.6);
  sakuraGroup.add(hubLantern);
  const hubGlow = new THREE.PointLight(0xffb454, 1.5, 14, 2);
  hubGlow.position.set(hubX + 3.6, hubDeckY + 3.3, hubZ - 3.6);
  sakuraGroup.add(hubGlow);
  lanternLights.push(hubGlow);

  // Smooth Exit Launch Ramp descending out of Starting Hub into the arena
  addBox(
    4.6,
    0.45,
    14.5,
    new THREE.Vector3(hubX, 6.2, hubZ - 11.6),
    new THREE.Euler(-0.4, 0, 0),
    woodMat,
    'wood',
    1.12,
  );

  // 4b. Wooden Start House (Cabin right near Start Hub at (-12.5, y, 44.5)) with Report/Mute/Admin Player Board inside!
  const houseX = -13.0;
  const houseZ = 44.5;
  const houseGroundY = groundHeightAt(houseX, houseZ);
  const houseDeckY = houseGroundY + 0.55;
  // Foundation stilts & solid wood floor deck
  addBox(8.6, 1.8, 7.4, new THREE.Vector3(houseX, houseGroundY + 0.1, houseZ), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
  addBox(8.8, 0.42, 7.6, new THREE.Vector3(houseX, houseDeckY + 0.55, houseZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  // Entry steps facing toward Start Hub (+Z)
  addBox(3.4, 0.36, 2.2, new THREE.Vector3(houseX, houseDeckY + 0.18, houseZ + 4.4), new THREE.Euler(0.24, 0, 0), woodMat, 'wood');
  // Cabin Left, Right, Back & Front-Doorway Walls
  addBox(0.45, 3.8, 7.4, new THREE.Vector3(houseX - 4.15, houseDeckY + 2.6, houseZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  addBox(0.45, 3.8, 7.4, new THREE.Vector3(houseX + 4.15, houseDeckY + 2.6, houseZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  addBox(8.6, 3.8, 0.45, new THREE.Vector3(houseX, houseDeckY + 2.6, houseZ - 3.55), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  addBox(2.6, 3.8, 0.45, new THREE.Vector3(houseX - 3.0, houseDeckY + 2.6, houseZ + 3.55), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(2.6, 3.8, 0.45, new THREE.Vector3(houseX + 3.0, houseDeckY + 2.6, houseZ + 3.55), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(3.6, 0.9, 0.45, new THREE.Vector3(houseX, houseDeckY + 4.05, houseZ + 3.55), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  // Pitched Slanted Cabin Roof
  addBox(5.6, 0.35, 8.4, new THREE.Vector3(houseX - 2.35, houseDeckY + 5.15, houseZ), new THREE.Euler(0, 0, 0.34), roofSlateMat, 'stone');
  addBox(5.6, 0.35, 8.4, new THREE.Vector3(houseX + 2.35, houseDeckY + 5.15, houseZ), new THREE.Euler(0, 0, -0.34), roofSlateMat, 'stone');

  const houseSignTex = track(
    buildSignTexture('START HOUSE', 'PLAYER REPORT & MUTE BOARD INSIDE', '#181116', '#f59e0b', '#fef3c7'),
  );
  const houseSignMesh = new THREE.Mesh(
    track(new THREE.PlaneGeometry(3.2, 0.72)),
    track(new THREE.MeshBasicMaterial({ map: houseSignTex })),
  );
  houseSignMesh.position.set(houseX, houseDeckY + 4.08, houseZ + 3.82);
  sakuraGroup.add(houseSignMesh);

  const houseLamp = new THREE.PointLight(0xffb454, 1.35, 11, 2);
  houseLamp.position.set(houseX, houseDeckY + 3.85, houseZ);
  sakuraGroup.add(houseLamp);
  lanternLights.push(houseLamp);

  const houseBoardAnchorSakura: WorldAnchorPose = {
    pos: new THREE.Vector3(houseX, houseDeckY + 2.38, houseZ - 3.16),
    rotY: 0,
  };

  // 5. Twin Pinch Walls ("Pinch Chimney") at West Arena (-32, y, 16) — wider spacing & solidly grounded!
  const pinchZ = 16.0;
  const pinchLeftX = -34.2;
  const pinchRightX = -29.4;
  const pinchLeftGy = groundHeightAt(pinchLeftX, pinchZ);
  const pinchRightGy = groundHeightAt(pinchRightX, pinchZ);
  addBox(0.65, 15.0, 7.6, new THREE.Vector3(pinchLeftX, pinchLeftGy + 6.0, pinchZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  addBox(0.65, 15.0, 7.6, new THREE.Vector3(pinchRightX, pinchRightGy + 6.0, pinchZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  addBox(1.3, 2.4, 8.0, new THREE.Vector3(pinchLeftX - 0.35, pinchLeftGy - 0.2, pinchZ), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
  addBox(1.3, 2.4, 8.0, new THREE.Vector3(pinchRightX + 0.35, pinchRightGy - 0.2, pinchZ), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
  addBox(6.6, 0.45, 8.0, new THREE.Vector3((pinchLeftX + pinchRightX) * 0.5, Math.max(pinchLeftGy, pinchRightGy) + 13.6, pinchZ), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');

  // 6. East Wall-Run Plank Corridor & Launch Ramp — cleanly grounded with wide spacing!
  const wallEastA_gy = groundHeightAt(34.5, 8.0);
  const wallEastB_gy = groundHeightAt(39.5, -11.0);
  addBox(0.65, 8.6, 14.0, new THREE.Vector3(34.5, wallEastA_gy + 3.0, 8.0), new THREE.Euler(0, -0.18, 0.22), woodMat, 'wood', 1.1);
  addBox(1.2, 2.2, 14.2, new THREE.Vector3(34.5, wallEastA_gy - 0.4, 8.0), new THREE.Euler(0, -0.18, 0), stoneMat, 'stone');
  addBox(0.65, 9.4, 13.5, new THREE.Vector3(39.5, wallEastB_gy + 3.4, -11.0), new THREE.Euler(0, 0.22, 0.2), woodMat, 'wood', 1.12);
  addBox(1.2, 2.2, 13.7, new THREE.Vector3(39.5, wallEastB_gy - 0.4, -11.0), new THREE.Euler(0, 0.22, 0), stoneMat, 'stone');
  addBox(4.6, 0.45, 8.5, new THREE.Vector3(27.0, groundHeightAt(27.0, 21.0) + 1.5, 21.0), new THREE.Euler(-0.44, 0.22, 0), crimsonWoodMat, 'wood', 1.16);

  // 7. All Inside-Map Satellite Sakura Trees
  const insideTrees = [
    { x: -34.0, z: -28.0, h: 14.5, deckY: 7.4 },
    { x: 2.0, z: -42.0, h: 15.5, deckY: 9.2 },
    { x: 40.0, z: -32.0, h: 13.2, deckY: null },
    { x: 24.0, z: 34.0, h: 12.2, deckY: null },
    { x: -24.0, z: 35.0, h: 12.6, deckY: null },
    { x: -46.0, z: -4.0, h: 13.4, deckY: null },
    { x: 44.0, z: 18.0, h: 12.8, deckY: null },
  ];

  insideTrees.forEach((st, idx) => {
    const baseY = groundHeightAt(st.x, st.z);
    addCylinderBetween(
      new THREE.Vector3(st.x, baseY - 0.5, st.z),
      new THREE.Vector3(st.x, baseY + st.h, st.z),
      1.45,
      0.8,
      barkMat,
      'bark',
      8,
    );

    if (st.deckY !== null) {
      addBox(6.2, 0.45, 6.2, new THREE.Vector3(st.x, st.deckY, st.z), new THREE.Euler(0, idx * 0.4, 0), woodMat, 'wood');
    }

    for (let b = 0; b < 2; b++) {
      const a = idx * 1.1 + b * 2.5;
      const limbStart = new THREE.Vector3(st.x, baseY + 4.4 + b * 3.0, st.z);
      const limbEnd = new THREE.Vector3(
        st.x + Math.cos(a) * 5.0,
        baseY + 6.0 + b * 3.2,
        st.z + Math.sin(a) * 5.0,
      );
      addCylinderBetween(limbStart, limbEnd, 0.5, 0.28, barkMat, 'bark', 7);
    }

    addTouchableSakuraCrown(new THREE.Vector3(st.x, baseY + st.h + 0.6, st.z), 1.75, 1.02, 1.75, blossomGeo);
  });

  // Elevated Plank Bridges connecting Giant Sakura Tree -> Pagoda -> Satellite Decks
  addBox(2.5, 0.35, 19.0, new THREE.Vector3(10.0, 5.8, -19.5), new THREE.Euler(0.08, -1.22, 0), woodMat, 'wood');
  addBox(2.4, 0.35, 18.5, new THREE.Vector3(14.0, 7.6, -33.5), new THREE.Euler(-0.24, 0.92, 0), woodMat, 'wood');
  addBox(2.4, 0.35, 22.0, new THREE.Vector3(-16.0, 8.4, -35.0), new THREE.Euler(-0.1, -1.2, 0), woodMat, 'wood');
  addBox(2.5, 0.35, 19.5, new THREE.Vector3(-33.5, 10.2, -6.0), new THREE.Euler(-0.34, 0.04, 0), woodMat, 'wood');

  // 8. Clean Low-Poly Boulders
  const rockGeo = track(new THREE.DodecahedronGeometry(1, 0));
  const boulderSpots = [
    { x: -18.0, z: 21.0, s: 1.65 },
    { x: 18.0, z: 4.0, s: 1.45 },
  ];
  boulderSpots.forEach((b, i) => {
    const gy = groundHeightAt(b.x, b.z);
    addBox(
      b.s * 1.9,
      b.s * 1.4,
      b.s * 1.9,
      new THREE.Vector3(b.x, gy + b.s * 0.45, b.z),
      new THREE.Euler(0.1 * i, 0.6 * i, 0),
      stoneMat,
      'stone',
    );
    const cap = new THREE.Mesh(rockGeo, stoneMat);
    cap.position.set(b.x + 0.25, gy + b.s * 0.95, b.z - 0.15);
    cap.scale.set(b.s * 0.72, b.s * 0.48, b.s * 0.68);
    cap.castShadow = true;
    cap.receiveShadow = true;
    sakuraGroup.add(cap);
  });

  // 9. Hanging Paper Lantern Posts & Connecting Ropes
  const lanternPosts = [
    new THREE.Vector3(-16.0, 0, 4.0),
    new THREE.Vector3(13.0, 0, 8.0),
    new THREE.Vector3(14.0, 0, -9.5),
  ];
  const lanternBodyGeo = track(new THREE.CylinderGeometry(0.36, 0.36, 0.85, 8));
  lanternPosts.forEach((lp, idx) => {
    const gy = groundHeightAt(lp.x, lp.z);
    addCylinderBetween(
      new THREE.Vector3(lp.x, gy - 0.2, lp.z),
      new THREE.Vector3(lp.x, gy + 3.8, lp.z),
      0.14,
      0.11,
      barkMat,
      'bark',
      6,
    );
    const armX = lp.x + (idx % 2 === 0 ? 0.85 : -0.85);
    addCylinderBetween(
      new THREE.Vector3(lp.x, gy + 3.6, lp.z),
      new THREE.Vector3(armX, gy + 3.6, lp.z),
      0.08,
      0.06,
      barkMat,
      'bark',
      6,
    );
    const lantern = new THREE.Mesh(lanternBodyGeo, lanternMat);
    lantern.position.set(armX, gy + 2.9, lp.z);
    sakuraGroup.add(lantern);

    const glow = new THREE.PointLight(0xffb454, 1.35, 14, 2);
    glow.position.set(armX, gy + 2.85, lp.z);
    sakuraGroup.add(glow);
    lanternLights.push(glow);
  });

  const ropeSpanA = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-16.0, groundHeightAt(-16.0, 4.0) + 3.4, 4.0),
    new THREE.Vector3(-2.0, 2.4, 6.0),
    new THREE.Vector3(13.0, groundHeightAt(13.0, 8.0) + 3.4, 8.0),
  ]);
  const ropeMeshA = new THREE.Mesh(track(new THREE.TubeGeometry(ropeSpanA, 22, 0.05, 5, false)), ropeMat);
  sakuraGroup.add(ropeMeshA);

  // 10. Tall Pushable Canyon Perimeter Cliff Walls — tilted 75 degrees cleanly all 360 deg with zero gaps!
  const perimeterSegs = 36;
  const perimeterRadius = 74.5;
  for (let i = 0; i < perimeterSegs; i++) {
    const angle = (i / perimeterSegs) * Math.PI * 2;
    const wx = Math.cos(angle) * perimeterRadius;
    const wz = Math.sin(angle) * perimeterRadius;
    const gy = groundHeightAt(wx, wz);
    const wallHeight = 58.0 + (i % 3) * 2.0;
    const yawToCenter = Math.atan2(-wx, -wz);
    addBox(
      15.2,
      wallHeight,
      3.4,
      new THREE.Vector3(wx, gy + wallHeight * 0.44 - 2.6, wz),
      new THREE.Euler(-0.2618, yawToCenter, 0, 'YXZ'),
      stoneMat,
      'stone',
      1.14,
      sakuraGroup,
      false,
    );
  }

  // 11. Instanced Outside-Map Sakura Forest Ring
  const treeCount = 84;
  const outerTrunkGeo = track(new THREE.CylinderGeometry(0.85, 1.4, 21, 7));
  const outerCrownGeo = track(new THREE.DodecahedronGeometry(4.8, 0));
  const outerTrunks = new THREE.InstancedMesh(outerTrunkGeo, barkMat, treeCount);
  const outerCrowns = new THREE.InstancedMesh(outerCrownGeo, sakuraMat, treeCount);
  outerTrunks.castShadow = false;
  outerTrunks.receiveShadow = true;
  outerCrowns.castShadow = false;
  outerCrowns.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const tintColor = new THREE.Color();
  for (let i = 0; i < treeCount; i++) {
    const angle = (i / treeCount) * Math.PI * 2 + (i % 3) * 0.06;
    const dist = 78 + (i % 7) * 9.5 + ((i * 7) % 6);
    const tx = Math.cos(angle) * dist;
    const tz = Math.sin(angle) * dist;
    const ty = groundHeightAt(tx, tz);
    const sc = 1.0 + ((i * 13) % 10) * 0.036;

    dummy.position.set(tx, ty + 9.5 * sc, tz);
    dummy.rotation.set(0, angle, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    outerTrunks.setMatrixAt(i, dummy.matrix);

    dummy.position.set(tx, ty + 20.0 * sc, tz);
    dummy.scale.set(sc * 1.25, sc * 0.88, sc * 1.25);
    dummy.updateMatrix();
    outerCrowns.setMatrixAt(i, dummy.matrix);

    tintColor.setHSL(0.94 + ((i % 5) - 2) * 0.015, 0.55, 0.82 + (i % 3) * 0.05);
    outerCrowns.setColorAt(i, tintColor);
  }
  outerTrunks.instanceMatrix.needsUpdate = true;
  outerCrowns.instanceMatrix.needsUpdate = true;
  if (outerCrowns.instanceColor) outerCrowns.instanceColor.needsUpdate = true;
  outerTrunks.computeBoundingSphere();
  outerCrowns.computeBoundingSphere();
  sakuraGroup.add(outerTrunks);
  sakuraGroup.add(outerCrowns);

  // 12. Floating Fireflies + Drifting Sakura Petals
  const moteCount = 180;
  const motePositions = new Float32Array(moteCount * 3);
  const moteBaseY = new Float32Array(moteCount);
  for (let i = 0; i < moteCount; i++) {
    const a = (i / moteCount) * Math.PI * 2 * 5;
    const r = 6 + ((i * 19) % 54);
    motePositions[i * 3] = Math.cos(a) * r;
    const y = 1.2 + ((i * 23) % 145) * 0.12;
    motePositions[i * 3 + 1] = y;
    moteBaseY[i] = y;
    motePositions[i * 3 + 2] = Math.sin(a) * r;
  }
  const moteGeo = track(new THREE.BufferGeometry());
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
  const moteMat = track(
    new THREE.PointsMaterial({
      color: 0xffdf78,
      size: 0.24,
      transparent: true,
      opacity: 0.88,
    }),
  );
  const motes = new THREE.Points(moteGeo, moteMat);
  sakuraGroup.add(motes);

  // Falling sakura blossom petals across valley
  const petalCount = 120;
  const petalPositions = new Float32Array(petalCount * 3);
  for (let i = 0; i < petalCount; i++) {
    const a = i * 2.4;
    const r = 4 + ((i * 17) % 52);
    petalPositions[i * 3] = Math.cos(a) * r;
    petalPositions[i * 3 + 1] = 2 + ((i * 13) % 18);
    petalPositions[i * 3 + 2] = Math.sin(a) * r;
  }
  const petalGeo = track(new THREE.BufferGeometry());
  petalGeo.setAttribute('position', new THREE.BufferAttribute(petalPositions, 3));
  const petalMat = track(
    new THREE.PointsMaterial({
      color: 0xffb7cf,
      size: 0.2,
      transparent: true,
      opacity: 0.8,
    }),
  );
  const petals = new THREE.Points(petalGeo, petalMat);
  sakuraGroup.add(petals);

  // Connected Parkour Waypoints for Sakura Tag & Comp Tag AI Wayfinder (outside Start Hub)
  const sakuraPerches: THREE.Vector3[] = [
    new THREE.Vector3(-4.0, 0.8, 18.0),
    new THREE.Vector3(19.5, 4.2, -13.5),
    new THREE.Vector3(26.0, 6.2, -25.0),
    new THREE.Vector3(10.0, 6.4, -19.5),
    new THREE.Vector3(-6.0, 7.6, -7.0),
    new THREE.Vector3(2.0, 9.8, -42.0),
    new THREE.Vector3(-34.0, 8.0, -28.0),
    new THREE.Vector3(27.0, 2.5, 21.0),
    new THREE.Vector3(0.0, 4.0, 38.0),
  ];

  // Massive Shadow Hunt Corridor + 6 Hiding Rooms Waypoint List
  const hallwayGridX = [-60, -30, 0, 30, 60];
  const hallwayGridZ = [-60, -20, 20, 60];
  const hallwayPerches: THREE.Vector3[] = [];
  for (const gz of hallwayGridZ) {
    for (const gx of hallwayGridX) {
      hallwayPerches.push(new THREE.Vector3(gx, 1.5, gz));
    }
  }
  const hidingRoomsMeta = [
    { cx: -45, cz: 40, label: 'BUNKER ROOM', doors: [{ x: -60, z: 40 }, { x: -45, z: 60 }] },
    { cx: 15, cz: 40, label: 'STORAGE ROOM', doors: [{ x: 0, z: 40 }, { x: 15, z: 60 }] },
    { cx: -15, cz: 0, label: 'BOILER ROOM', doors: [{ x: 0, z: 0 }, { x: -15, z: -20 }] },
    { cx: 45, cz: 0, label: 'MEDICAL WING', doors: [{ x: 30, z: 0 }, { x: 45, z: -20 }] },
    { cx: -45, cz: -40, label: 'LOCKER ROOM', doors: [{ x: -30, z: -40 }, { x: -45, z: -20 }] },
    { cx: 15, cz: -40, label: 'DARK VAULT', doors: [{ x: 0, z: -40 }, { x: 15, z: -20 }] },
  ];
  for (const rm of hidingRoomsMeta) {
    hallwayPerches.push(new THREE.Vector3(rm.cx, 1.5, rm.cz));
    for (const dr of rm.doors) {
      hallwayPerches.push(new THREE.Vector3(dr.x, 1.5, dr.z));
    }
  }
  const aiPerches: THREE.Vector3[] = [...sakuraPerches];

  // 13. Devs (20 slots, incl. indigo & xander) & Beta Testers (50 slots) Boards side-by-side on the LEFT wall of Start Hub!
  const devsBoardSakura = createListBoardGroup(
    'DEVELOPERS',
    ['dat1dudeykvr', 'lake', 'indigo', 'xander'],
    20,
    '#181116',
    '#f59e0b',
    crimsonWoodMat,
    woodMat,
    roofSlateMat,
    track,
  );
  devsBoardSakura.position.set(hubX - 5.33, hubDeckY + 2.08, hubZ - 1.55);
  devsBoardSakura.rotation.y = Math.PI / 2;
  sakuraGroup.add(devsBoardSakura);

  const betaBoardSakura = createListBoardGroup(
    'BETA TESTERS',
    ['collin', 'trxxpaa', 'Jacoby', 'redsharkbait'],
    50,
    '#12060a',
    '#ef4444',
    crimsonWoodMat,
    woodMat,
    roofSlateMat,
    track,
  );
  betaBoardSakura.position.set(hubX - 5.33, hubDeckY + 2.08, hubZ + 1.65);
  betaBoardSakura.rotation.y = Math.PI / 2;
  sakuraGroup.add(betaBoardSakura);

  // Scoreboard mounted high ABOVE the Start Hub exit arch so doorway is completely clear!
  const boardPos = new THREE.Vector3(0, hubDeckY + 3.45, hubZ - 4.9);
  const boardGroup = new THREE.Group();
  boardGroup.position.copy(boardPos);
  boardGroup.rotation.y = 0;
  sakuraGroup.add(boardGroup);

  const bracketGeo = track(new THREE.CylinderGeometry(0.08, 0.08, 0.85, 6));
  const leftPost = new THREE.Mesh(bracketGeo, crimsonWoodMat);
  leftPost.position.set(-1.15, 0.85, 0);
  boardGroup.add(leftPost);

  const rightPost = new THREE.Mesh(bracketGeo, crimsonWoodMat);
  rightPost.position.set(1.15, 0.85, 0);
  boardGroup.add(rightPost);

  const frameBox = new THREE.Mesh(track(new THREE.BoxGeometry(2.75, 1.48, 0.14)), woodMat);
  frameBox.position.set(0, 0, 0);
  boardGroup.add(frameBox);

  const roofCap = new THREE.Mesh(track(new THREE.BoxGeometry(3.0, 0.14, 0.38)), roofSlateMat);
  roofCap.position.set(0, 0.78, 0.04);
  boardGroup.add(roofCap);

  const sbCanvas = document.createElement('canvas');
  sbCanvas.width = 768;
  sbCanvas.height = 448;
  const sbCtx = sbCanvas.getContext('2d')!;
  const sbTex = track(new THREE.CanvasTexture(sbCanvas));
  sbTex.colorSpace = THREE.SRGBColorSpace;
  const sbScreen = new THREE.Mesh(
    track(new THREE.PlaneGeometry(2.55, 1.32)),
    track(new THREE.MeshBasicMaterial({ map: sbTex })),
  );
  sbScreen.position.set(0, 0, 0.08);
  boardGroup.add(sbScreen);

  // ============================================================================
  // 14. HUGE SCARY SHADOW HUNT FACILITY (176m x 186m, BIGGER THAN TAG!) + 6 HIDING ROOMS
  // ============================================================================
  const hallFloorMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.stone,
      color: 0x3b3847,
      roughness: 0.78,
      metalness: 0.14,
      flatShading: true,
    }),
  );
  const hallWallMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.stone,
      color: 0x4b4759,
      roughness: 0.85,
      metalness: 0.08,
      flatShading: true,
    }),
  );
  const hallTrimMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x1b1721,
      roughness: 0.62,
      metalness: 0.35,
      flatShading: true,
    }),
  );
  const hallCeilingMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x121017,
      roughness: 0.94,
      metalness: 0.05,
      flatShading: true,
    }),
  );
  const lockerMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x2a313a,
      roughness: 0.55,
      metalness: 0.45,
      flatShading: true,
    }),
  );
  const crateMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x3b2c20,
      map: textures.wood,
      roughness: 0.88,
      flatShading: true,
    }),
  );
  const bloodGrimeMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x4a0808,
      emissive: 0x220202,
      emissiveIntensity: 0.35,
      roughness: 0.9,
      flatShading: true,
    }),
  );

  const addHallBox = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material = hallWallMat,
    surface: SurfaceType = 'stone',
  ) =>
    addBox(
      w,
      h,
      d,
      new THREE.Vector3(x, y, z),
      new THREE.Euler(0, 0, 0),
      mat,
      surface,
      1.0,
      hallwayGroup,
      false,
      hallwayColliders,
    );

  // Huge Facility Floor Slab (176m x 186m, top y = 0) & Overhead Ceiling Slab (y = 4.6)
  addHallBox(176.0, 0.5, 186.0, 0, -0.25, 4.0, hallFloorMat, 'stone');
  addHallBox(176.0, 0.5, 186.0, 0, 4.85, 4.0, hallCeilingMat, 'stone');

  // Outer Perimeter Concrete Fortress Walls (x = ±63, z = -63, z = +63 with airlock gap)
  addHallBox(128.0, 4.6, 1.0, 0, 2.3, -63.1, hallWallMat);
  addHallBox(1.0, 4.6, 128.0, -63.1, 2.3, 0, hallWallMat);
  addHallBox(1.0, 4.6, 128.0, 63.1, 2.3, 0, hallWallMat);
  // South Perimeter around x = ±2.6 airlock throat
  addHallBox(60.5, 4.6, 1.0, -32.85, 2.3, 63.1, hallWallMat);
  addHallBox(60.5, 4.6, 1.0, 32.85, 2.3, 63.1, hallWallMat);

  // Entry Throat (z = 63..76) connecting facility to Safe Spawn Airlock
  addHallBox(0.8, 4.6, 13.0, -3.0, 2.3, 69.5, hallWallMat);
  addHallBox(0.8, 4.6, 13.0, 3.0, 2.3, 69.5, hallWallMat);

  // Safe Spawn Airlock Chamber (x in [-7, 7], z in [76, 90], spawn = (0, 1.4, 83.0))
  addHallBox(14.8, 4.6, 0.9, 0, 2.3, 90.45, hallWallMat);
  addHallBox(0.9, 4.6, 14.8, -7.45, 2.3, 83.0, hallWallMat);
  addHallBox(0.9, 4.6, 14.8, 7.45, 2.3, 83.0, hallWallMat);
  addHallBox(4.8, 4.6, 0.9, -5.0, 2.3, 75.6, hallWallMat);
  addHallBox(4.8, 4.6, 0.9, 5.0, 2.3, 75.6, hallWallMat);
  addHallBox(5.4, 1.1, 0.9, 0, 4.05, 75.6, hallTrimMat);

  // 12 Interior Sectors (4 cols x 3 rows): 6 Hiding Rooms + 6 Solid Pillar Sectors
  const colCenters = [-45, -15, 15, 45];
  const rowCenters = [40, 0, -40];
  const blockW = 24.8; // x span: ±12.4
  const blockD = 34.8; // z span: ±17.4
  const wallT = 0.7;
  const doorW = 4.6;

  const buildHidingRoomSector = (
    cx: number,
    cz: number,
    label: string,
    openWest: boolean,
    openEast: boolean,
    openSouth: boolean,
    openNorth: boolean,
  ) => {
    const hw = blockW * 0.5;
    const hd = blockD * 0.5;

    // West Wall (either solid or split with 4.6m doorway at cz)
    if (openWest) {
      const segD = (blockD - doorW) * 0.5;
      addHallBox(wallT, 4.6, segD, cx - hw + wallT * 0.5, 2.3, cz - (doorW * 0.5 + segD * 0.5));
      addHallBox(wallT, 4.6, segD, cx - hw + wallT * 0.5, 2.3, cz + (doorW * 0.5 + segD * 0.5));
      addHallBox(wallT, 1.0, doorW, cx - hw + wallT * 0.5, 4.1, cz, hallTrimMat);
    } else {
      addHallBox(wallT, 4.6, blockD, cx - hw + wallT * 0.5, 2.3, cz);
    }

    // East Wall
    if (openEast) {
      const segD = (blockD - doorW) * 0.5;
      addHallBox(wallT, 4.6, segD, cx + hw - wallT * 0.5, 2.3, cz - (doorW * 0.5 + segD * 0.5));
      addHallBox(wallT, 4.6, segD, cx + hw - wallT * 0.5, 2.3, cz + (doorW * 0.5 + segD * 0.5));
      addHallBox(wallT, 1.0, doorW, cx + hw - wallT * 0.5, 4.1, cz, hallTrimMat);
    } else {
      addHallBox(wallT, 4.6, blockD, cx + hw - wallT * 0.5, 2.3, cz);
    }

    // North Wall (-Z)
    if (openNorth) {
      const segW = (blockW - doorW) * 0.5;
      addHallBox(segW, 4.6, wallT, cx - (doorW * 0.5 + segW * 0.5), 2.3, cz - hd + wallT * 0.5);
      addHallBox(segW, 4.6, wallT, cx + (doorW * 0.5 + segW * 0.5), 2.3, cz - hd + wallT * 0.5);
      addHallBox(doorW, 1.0, wallT, cx, 4.1, cz - hd + wallT * 0.5, hallTrimMat);
    } else {
      addHallBox(blockW, 4.6, wallT, cx, 2.3, cz - hd + wallT * 0.5);
    }

    // South Wall (+Z)
    if (openSouth) {
      const segW = (blockW - doorW) * 0.5;
      addHallBox(segW, 4.6, wallT, cx - (doorW * 0.5 + segW * 0.5), 2.3, cz + hd - wallT * 0.5);
      addHallBox(segW, 4.6, wallT, cx + (doorW * 0.5 + segW * 0.5), 2.3, cz + hd - wallT * 0.5);
      addHallBox(doorW, 1.0, wallT, cx, 4.1, cz + hd - wallT * 0.5, hallTrimMat);
    } else {
      addHallBox(blockW, 4.6, wallT, cx, 2.3, cz + hd - wallT * 0.5);
    }

    // Interior Hiding Cover: Steel Locker Rows, Stacked Crates, Partitions & Dark Support Pillars
    addHallBox(4.8, 2.8, 1.4, cx - 6.5, 1.4, cz - 10.2, lockerMat, 'stone');
    addHallBox(4.8, 2.8, 1.4, cx + 6.5, 1.4, cz + 10.2, lockerMat, 'stone');
    addHallBox(2.4, 1.8, 2.4, cx - 7.5, 0.9, cz + 8.5, crateMat, 'wood');
    addHallBox(1.8, 1.5, 1.8, cx - 7.3, 2.55, cz + 8.5, crateMat, 'wood');
    addHallBox(2.2, 1.9, 2.2, cx + 7.2, 0.95, cz - 8.5, crateMat, 'wood');
    // Extra hiding partitions
    addHallBox(5.2, 2.2, 0.8, cx - 1.5, 1.1, cz + 3.5, crateMat, 'wood');
    addHallBox(0.8, 2.2, 5.2, cx + 3.5, 1.1, cz - 1.5, lockerMat, 'stone');
    addHallBox(1.5, 4.6, 1.5, cx - 4.2, 2.3, cz - 2.5, hallTrimMat, 'stone');
    addHallBox(1.5, 4.6, 1.5, cx + 4.2, 2.3, cz + 2.5, hallTrimMat, 'stone');

    // Eerie Room Sign inside near doorway
    const roomSignTex = track(
      buildSignTexture(label, 'TURN OFF LIGHT [A] TO HIDE', '#0d060a', '#b91c1c', '#fca5a5'),
    );
    const roomSign = new THREE.Mesh(
      track(new THREE.PlaneGeometry(3.2, 0.72)),
      track(new THREE.MeshBasicMaterial({ map: roomSignTex })),
    );
    roomSign.position.set(cx, 3.25, cz);
    hallwayGroup.add(roomSign);
  };

  // Place the 6 Hiding Rooms + 6 Solid Pillar Blocks
  const hidingMap = new Map<string, { label: string; w: boolean; e: boolean; s: boolean; n: boolean }>([
    ['0,0', { label: 'BUNKER ROOM', w: true, e: false, s: true, n: false }],
    ['2,0', { label: 'STORAGE ROOM', w: true, e: false, s: true, n: false }],
    ['1,1', { label: 'BOILER ROOM', w: false, e: true, s: false, n: true }],
    ['3,1', { label: 'MEDICAL WING', w: true, e: false, s: false, n: true }],
    ['0,2', { label: 'LOCKER ROOM', w: false, e: true, s: true, n: false }],
    ['2,2', { label: 'DARK VAULT', w: true, e: false, s: true, n: false }],
  ]);

  for (let r = 0; r < rowCenters.length; r++) {
    for (let c = 0; c < colCenters.length; c++) {
      const cx = colCenters[c];
      const cz = rowCenters[r];
      const cfg = hidingMap.get(`${c},${r}`);
      if (cfg) {
        buildHidingRoomSector(cx, cz, cfg.label, cfg.w, cfg.e, cfg.s, cfg.n);
      } else {
        addHallBox(blockW, 4.6, blockD, cx, 2.3, cz, hallWallMat);
      }
    }
  }

  // Scary Grime / Blood-Rust Floor Marks & Industrial Overhead Pipes along 125m Corridors
  const pipeGeoX = track(new THREE.CylinderGeometry(0.11, 0.11, 124.0, 6));
  pipeGeoX.rotateZ(Math.PI / 2);
  hallwayGridZ.forEach((pz) => {
    const p = new THREE.Mesh(pipeGeoX, hallTrimMat);
    p.position.set(0, 4.35, pz);
    hallwayGroup.add(p);
  });
  const pipeGeoZ = track(new THREE.CylinderGeometry(0.11, 0.11, 124.0, 6));
  pipeGeoZ.rotateX(Math.PI / 2);
  hallwayGridX.forEach((px) => {
    const p = new THREE.Mesh(pipeGeoZ, hallTrimMat);
    p.position.set(px, 4.22, 0);
    hallwayGroup.add(p);
  });

  // Eerie corridor floor stains (non-colliding decals raised +0.025m)
  const stainGeo = track(new THREE.CircleGeometry(1.35, 8));
  stainGeo.rotateX(-Math.PI / 2);
  [
    [-30, 18],
    [0, -18],
    [30, 42],
    [-45, 42],
    [15, -36],
    [0, 56],
  ].forEach(([sx, sz], i) => {
    const stain = new THREE.Mesh(stainGeo, bloodGrimeMat);
    stain.position.set(sx, 0.025, sz);
    stain.scale.set(1 + (i % 3) * 0.4, 1, 0.7 + (i % 2) * 0.5);
    hallwayGroup.add(stain);
  });

  // Airlock Flashlight Warning Sign & Live Room Roster Monitor Screen inside Spawn Airlock
  const hallHintTex = track(
    buildSignTexture('SHADOW HUNT FACILITY', '3:00 TIMER · PRESS [A] LIGHT · HIDE IN ROOMS', '#140509', '#ef4444', '#fecaca'),
  );
  const hallHintSign = new THREE.Mesh(
    track(new THREE.PlaneGeometry(4.2, 0.85)),
    track(new THREE.MeshBasicMaterial({ map: hallHintTex })),
  );
  hallHintSign.position.set(0, 3.85, 76.12);
  hallwayGroup.add(hallHintSign);

  const hallMonitorScreen = new THREE.Mesh(
    track(new THREE.PlaneGeometry(2.8, 1.55)),
    track(new THREE.MeshBasicMaterial({ map: sbTex })),
  );
  hallMonitorScreen.position.set(-4.7, 2.05, 76.12);
  hallwayGroup.add(hallMonitorScreen);

  // Airlock Menu Button + Stationed Menu Anchor
  const hallMenuPedestalPos = new THREE.Vector3(5.4, 0.42, 78.0);
  addBox(0.86, 0.78, 0.86, hallMenuPedestalPos, new THREE.Euler(0, 0, 0), menuPedMat, 'stone', 1.0, hallwayGroup, false, hallwayColliders);
  const hallMenuBtnMesh = new THREE.Mesh(
    track(new THREE.CylinderGeometry(0.24, 0.26, 0.14, 14)),
    menuBtnGlowMat,
  );
  const hallMenuBtnBaseY = hallMenuPedestalPos.y + 0.46;
  hallMenuBtnMesh.position.set(hallMenuPedestalPos.x, hallMenuBtnBaseY, hallMenuPedestalPos.z);
  hallwayGroup.add(hallMenuBtnMesh);

  buttons.push({
    id: 'menu_button',
    modeFilter: 'shadow_hunt',
    worldPos: new THREE.Vector3(hallMenuPedestalPos.x, hallMenuBtnBaseY, hallMenuPedestalPos.z),
    radius: 0.5,
    capMesh: hallMenuBtnMesh,
    baseY: hallMenuBtnBaseY,
    pressAnim: 0,
    cooldown: 0,
  });

  const hallMenuSign = new THREE.Mesh(
    track(new THREE.PlaneGeometry(1.72, 0.56)),
    track(new THREE.MeshBasicMaterial({ map: sakuraMenuSignTex })),
  );
  hallMenuSign.position.set(hallMenuPedestalPos.x, hallMenuBtnBaseY + 0.58, hallMenuPedestalPos.z);
  hallMenuSign.rotation.y = -0.35;
  hallwayGroup.add(hallMenuSign);

  const menuAnchorHall: WorldAnchorPose = {
    pos: new THREE.Vector3(4.5, 2.05, 76.2),
    rotY: -0.22,
  };

  const houseBoardAnchorHall: WorldAnchorPose = {
    pos: new THREE.Vector3(6.92, 2.05, 84.5),
    rotY: -Math.PI / 2,
  };

  // Devs (20 slots, incl. indigo & xander) & Beta Testers (50 slots) Boards side-by-side on LEFT wall of Shadow Hunt Airlock!
  const devsBoardHall = createListBoardGroup(
    'DEVELOPERS',
    ['dat1dudeykvr', 'lake', 'indigo', 'xander'],
    20,
    '#181116',
    '#f59e0b',
    hallTrimMat,
    woodMat,
    roofSlateMat,
    track,
  );
  devsBoardHall.position.set(-6.93, 2.05, 81.2);
  devsBoardHall.rotation.y = Math.PI / 2;
  hallwayGroup.add(devsBoardHall);

  const betaBoardHall = createListBoardGroup(
    'BETA TESTERS',
    ['collin', 'trxxpaa', 'Jacoby', 'redsharkbait'],
    50,
    '#12060a',
    '#ef4444',
    hallTrimMat,
    woodMat,
    roofSlateMat,
    track,
  );
  betaBoardHall.position.set(-6.93, 2.05, 84.6);
  betaBoardHall.rotation.y = Math.PI / 2;
  hallwayGroup.add(betaBoardHall);

  // Scary Warning Signs at Key Corridor Junctions
  const warnTex = track(
    buildSignTexture('DO NOT MAKE A SOUND', 'IT HUNTS BY NOISE · FIND A ROOM', '#190306', '#dc2626', '#fca5a5'),
  );
  const warnMat = track(new THREE.MeshBasicMaterial({ map: warnTex }));
  [
    { x: 0, y: 2.5, z: 62.55, ry: Math.PI },
    { x: 0, y: 2.5, z: -62.55, ry: 0 },
  ].forEach((w) => {
    const m = new THREE.Mesh(track(new THREE.PlaneGeometry(3.4, 0.8)), warnMat);
    m.position.set(w.x, w.y, w.z);
    m.rotation.y = w.ry;
    hallwayGroup.add(m);
  });

  // Flickering Dim Blood-Red Emergency Sconces across the Huge Facility (6 lights for fast 90 FPS VR)
  const sconceMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x7f1d1d,
      emissive: 0xef4444,
      emissiveIntensity: 2.1,
      roughness: 0.3,
    }),
  );
  const sconceGeo = track(new THREE.BoxGeometry(0.32, 0.16, 0.32));
  const sconceSpots = [
    { x: 0, y: 4.35, z: 83.0, base: 1.35, dist: 14 },
    { x: 0, y: 4.35, z: 20.0, base: 0.85, dist: 16 },
    { x: 0, y: 4.35, z: -20.0, base: 0.85, dist: 16 },
    { x: -45, y: 4.35, z: 40.0, base: 0.75, dist: 15 },
    { x: 45, y: 4.35, z: 0.0, base: 0.75, dist: 15 },
    { x: -45, y: 4.35, z: -40.0, base: 0.75, dist: 15 },
  ];
  sconceSpots.forEach((s, idx) => {
    const lamp = new THREE.Mesh(sconceGeo, sconceMat);
    lamp.position.set(s.x, 4.5, s.z);
    hallwayGroup.add(lamp);

    const pLight = new THREE.PointLight(0xdc2626, s.base, s.dist, 1.8);
    pLight.position.set(s.x, s.y, s.z);
    hallwayGroup.add(pLight);
    sconceLights.push({ light: pLight, phase: idx * 1.9, base: s.base });
  });

  // Floating Crimson Dust Motes drifting through the 176m Dark Facility
  const hallMoteCount = 220;
  const hallMotePos = new Float32Array(hallMoteCount * 3);
  for (let i = 0; i < hallMoteCount; i++) {
    hallMotePos[i * 3] = ((i * 59) % 124) - 62;
    hallMotePos[i * 3 + 1] = 0.4 + ((i * 19) % 38) * 0.1;
    hallMotePos[i * 3 + 2] = ((i * 71) % 148) - 62;
  }
  const hallMoteGeo = track(new THREE.BufferGeometry());
  hallMoteGeo.setAttribute('position', new THREE.BufferAttribute(hallMotePos, 3));
  const hallMotes = new THREE.Points(
    hallMoteGeo,
    track(new THREE.PointsMaterial({ color: 0xef4444, size: 0.14, transparent: true, opacity: 0.56 })),
  );
  hallwayGroup.add(hallMotes);

  // Sky textures for dual mode theme switching
  const makeSkyTexture = (stops: [number, string][]) => {
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 4;
    skyCanvas.height = 256;
    const sCtx = skyCanvas.getContext('2d')!;
    const grad = sCtx.createLinearGradient(0, 0, 0, 256);
    for (const [offset, col] of stops) grad.addColorStop(offset, col);
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 4, 256);
    const tex = track(new THREE.CanvasTexture(skyCanvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  const sakuraSkyTex = makeSkyTexture([
    [0.0, '#281f47'],
    [0.26, '#7a3b69'],
    [0.52, '#d85f4b'],
    [0.74, '#ff9d47'],
    [1.0, '#ffd478'],
  ]);
  const horrorSkyTex = makeSkyTexture([
    [0.0, '#010103'],
    [0.5, '#040207'],
    [1.0, '#090308'],
  ]);

  // Glowing Golden-Orange Sunset Sun Disc + Soft Corona on the Horizon
  const sunsetGroup = new THREE.Group();
  const sunDisc = new THREE.Mesh(
    track(new THREE.CircleGeometry(14, 24)),
    track(new THREE.MeshBasicMaterial({ color: 0xffd26a, fog: false })),
  );
  sunDisc.position.set(148, 36, -165);
  sunDisc.lookAt(0, 10, 0);
  sunsetGroup.add(sunDisc);

  const sunHalo = new THREE.Mesh(
    track(new THREE.CircleGeometry(28, 24)),
    track(
      new THREE.MeshBasicMaterial({
        color: 0xff7b36,
        transparent: true,
        opacity: 0.36,
        fog: false,
      }),
    ),
  );
  sunHalo.position.set(149, 36, -166);
  sunHalo.lookAt(0, 10, 0);
  sunsetGroup.add(sunHalo);
  sakuraGroup.add(sunsetGroup);

  const getSpawnPos = (mode: GameMode) =>
    mode === 'shadow_hunt' ? shadowSpawnPos : sakuraSpawnPos;

  const getBoundsRadius = () => (activeMode === 'shadow_hunt' ? 105.0 : 66.8);

  const isInHidingRoom = (pos: THREE.Vector3): boolean => {
    for (const rm of hidingRoomsMeta) {
      if (Math.abs(pos.x - rm.cx) < 11.4 && Math.abs(pos.z - rm.cz) < 16.4) {
        return true;
      }
    }
    return false;
  };

  const setModeTheme = (mode: GameMode) => {
    activeMode = mode;
    const isHorror = mode === 'shadow_hunt';
    sakuraGroup.visible = !isHorror;
    hallwayGroup.visible = isHorror;
    activeColliders = isHorror ? hallwayColliders : sakuraColliders;

    const targetPerches = isHorror ? hallwayPerches : sakuraPerches;
    aiPerches.length = 0;
    targetPerches.forEach((p) => aiPerches.push(p));
    startSpawnPos.copy(isHorror ? shadowSpawnPos : sakuraSpawnPos);

    if (lighting) {
      const skyMat = lighting.skyDome.material as THREE.MeshBasicMaterial;
      skyMat.map = isHorror ? horrorSkyTex : sakuraSkyTex;
      skyMat.needsUpdate = true;

      if (isHorror) {
        scene.background = new THREE.Color(0x000000);
        scene.fog = new THREE.FogExp2(0x000000, 0.065);
        lighting.hemiLight.color.setHex(0x080a12);
        lighting.hemiLight.groundColor.setHex(0x020103);
        lighting.hemiLight.intensity = 0.03;
        lighting.sunLight.intensity = 0.0;
        lighting.rimLight.intensity = 0.0;
      } else {
        scene.background = new THREE.Color(0xe68867);
        scene.fog = new THREE.FogExp2(0xe68867, 0.0044);
        lighting.hemiLight.color.setHex(0xf48fb1);
        lighting.hemiLight.groundColor.setHex(0x2e2336);
        lighting.hemiLight.intensity = 0.82;
        lighting.sunLight.position.set(68, 17, -75);
        lighting.sunLight.color.setHex(0xff9a3c);
        lighting.sunLight.intensity = 2.25;
        lighting.rimLight.color.setHex(0xb565a7);
        lighting.rimLight.intensity = 0.65;
      }
    }

    terrainMat.color.setHex(0xffffff);
    sakuraMat.color.setHex(0xffffff);
    barkMat.color.setHex(0xffffff);
    woodMat.color.setHex(0xffffff);
    stoneMat.color.setHex(0xffffff);
    lanternMat.emissive.setHex(0xffaa44);
    lanternLights.forEach((l) => l.color.setHex(0xffb454));

    moteMat.color.setHex(0xffdf78);
    petalMat.color.setHex(0xffb7cf);
    petalMat.opacity = 0.82;
  };

  const updateScoreboard = (lines: {
    mode: GameMode;
    vrUsername: string;
    roomCode: string;
    statusLine: string;
    metaLine: string;
    hintLine: string;
    playersList?: { name: string; isLava: boolean; isSelf: boolean; isAdmin?: boolean; isBeta?: boolean }[];
  }) => {
    const isHorror = lines.mode === 'shadow_hunt';
    sbCtx.fillStyle = isHorror ? '#12060a' : '#181116';
    sbCtx.fillRect(0, 0, 768, 448);
    sbCtx.strokeStyle = isHorror ? '#ef4444' : '#f59e0b';
    sbCtx.lineWidth = 6;
    sbCtx.strokeRect(10, 10, 748, 428);

    sbCtx.textAlign = 'left';
    sbCtx.fillStyle = isHorror ? '#fca5a5' : '#fbbf24';
    sbCtx.font = 'bold 28px sans-serif';
    const modeLabel =
      lines.mode === 'shadow_hunt'
        ? 'SHADOW HUNT'
        : lines.mode === 'comp_tag'
          ? 'COMP TAG'
          : 'TAG';
    sbCtx.fillText(
      `STARBRAKER VR · ROOM ${lines.roomCode} · ${modeLabel}`,
      28,
      48,
    );

    sbCtx.fillStyle = '#a7f3d0';
    sbCtx.font = 'bold 22px monospace';
    sbCtx.fillText(lines.statusLine, 28, 84);

    sbCtx.fillStyle = '#cbd5e1';
    sbCtx.font = '18px monospace';
    sbCtx.fillText(lines.metaLine, 28, 114);

    // Players in this room roster panel
    sbCtx.fillStyle = isHorror ? 'rgba(69,10,10,0.55)' : 'rgba(15,23,42,0.6)';
    sbCtx.fillRect(26, 132, 716, 250);
    sbCtx.strokeStyle = 'rgba(255,255,255,0.14)';
    sbCtx.lineWidth = 2;
    sbCtx.strokeRect(26, 132, 716, 250);

    sbCtx.fillStyle = '#fde68a';
    sbCtx.font = 'bold 18px sans-serif';
    sbCtx.fillText('PLAYERS IN THIS ROOM:', 42, 160);

    const list =
      lines.playersList && lines.playersList.length > 0
        ? lines.playersList
        : [{ name: lines.vrUsername, isLava: false, isSelf: true, isAdmin: false, isBeta: false }];

    sbCtx.font = 'bold 20px monospace';
    list.slice(0, 10).forEach((p, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const px = 42 + col * 355;
      const py = 196 + row * 38;
      const tag = `${p.isAdmin ? '[AdMiN] ' : ''}${p.isBeta ? '[BETA] ' : ''}`;
      const status = p.isLava ? (isHorror ? ' [CAUGHT]' : ' [LAVA]') : '';
      const selfTag = p.isSelf ? ' (YOU)' : '';
      sbCtx.fillStyle = p.isLava ? '#fb923c' : p.isSelf ? '#6ee7b7' : '#f1f5f9';
      sbCtx.fillText(`${idx + 1}. ${tag}${p.name}${selfTag}${status}`, px, py);
    });

    sbCtx.fillStyle = '#94a3b8';
    sbCtx.font = '18px sans-serif';
    sbCtx.fillText(lines.hintLine, 28, 418);

    sbTex.needsUpdate = true;
  };

  updateScoreboard({
    mode: 'tag',
    vrUsername: 'QuestStar',
    roomCode: 'SAKURA',
    statusLine: 'STARS ONLINE 1/10 · IN GAME 1 · 2:30',
    metaLine: 'SURVIVORS 9/10 · AI Fill Max 10',
    hintLine: 'Press START MENU button in Hub · Right A = Flashlight · Left X = Spawn',
    playersList: [{ name: 'QuestStar', isLava: false, isSelf: true }],
  });

  const updateWorldEffects = (time: number, dt: number) => {
    textures.water.offset.y = -time * 0.25;
    const pos = moteGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < moteCount; i++) {
      pos.setY(i, moteBaseY[i] + Math.sin(time * 1.4 + i) * 0.35);
    }
    pos.needsUpdate = true;

    // Gentle drifting sakura petals
    const pPos = petalGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < petalCount; i++) {
      let y = pPos.getY(i) - dt * (0.75 + (i % 4) * 0.2);
      const x = pPos.getX(i) + Math.sin(time * 0.9 + i) * dt * 0.35;
      if (y < 0.6) y = 18.0;
      pPos.setXY(i, x, y);
    }
    pPos.needsUpdate = true;

    // Animate hidden Beta Shirt mannequin & interactive buttons
    shirtMannequin.root.rotation.y = Math.PI + Math.sin(time * 0.9) * 0.35;
    shirtMannequin.root.position.y = shirtBtnBaseY + 1.02 + Math.sin(time * 2.0) * 0.05;

    for (const btn of buttons) {
      btn.cooldown = Math.max(0, btn.cooldown - dt);
      btn.pressAnim = Math.max(0, btn.pressAnim - dt * 3.8);
      btn.capMesh.position.y = btn.baseY - btn.pressAnim * 0.075;
    }

    if (activeMode === 'shadow_hunt') {
      for (const sc of sconceLights) {
        const flicker =
          0.78 +
          Math.sin(time * 7.2 + sc.phase) * 0.14 +
          (Math.sin(time * 23.0 + sc.phase * 3.1) > 0.88 ? -0.35 : 0);
        sc.light.intensity = Math.max(0.18, sc.base * flicker);
      }
    }
  };

  const activeGroundHeightAt = (x: number, z: number): number =>
    activeMode === 'shadow_hunt' ? 0 : groundHeightAt(x, z);

  const activeGroundNormalAt = (x: number, z: number, out: THREE.Vector3): THREE.Vector3 => {
    if (activeMode === 'shadow_hunt') {
      return out.set(0, 1, 0);
    }
    return groundNormalAt(x, z, out);
  };

  const resolveSphere = (
    center: THREE.Vector3,
    radius: number,
    outNormal: THREE.Vector3,
    outContactPoint: THREE.Vector3,
  ): { hit: boolean; surface: SurfaceType | null; bounceBoost: number } => {
    let anyHit = false;
    let bestSurface: SurfaceType | null = null;
    let bestBoost = 1.0;
    let deepest = 0;

    const gh = activeGroundHeightAt(center.x, center.z);
    if (center.y - radius < gh) {
      const pen = gh - (center.y - radius);
      activeGroundNormalAt(center.x, center.z, _nTmpA);
      center.addScaledVector(_nTmpA, pen);
      if (pen >= deepest) {
        deepest = pen;
        outNormal.copy(_nTmpA);
        outContactPoint.set(center.x, gh, center.z);
        if (activeMode === 'shadow_hunt') {
          bestSurface = 'stone';
        } else {
          const streamCenterX = -4.2 + Math.sin(center.z * 0.045) * 6.2;
          const inStream =
            Math.hypot(center.x, center.z) < 60 &&
            center.z < 46 &&
            Math.abs(center.x - streamCenterX) < 2.8;
          bestSurface = inStream ? 'water' : Math.hypot(center.x, center.z) > 60 ? 'stone' : 'grass';
        }
        bestBoost = 1.0;
      }
      anyHit = true;
    }

    for (let i = 0; i < activeColliders.length; i++) {
      const col = activeColliders[i];
      if (col.kind === 'box') {
        _localP.copy(center).sub(col.center).applyQuaternion(col.invQuaternion);
        _clamped.set(
          Math.max(-col.halfExtents.x, Math.min(col.halfExtents.x, _localP.x)),
          Math.max(-col.halfExtents.y, Math.min(col.halfExtents.y, _localP.y)),
          Math.max(-col.halfExtents.z, Math.min(col.halfExtents.z, _localP.z)),
        );
        _delta.copy(_localP).sub(_clamped);
        const distSq = _delta.lengthSq();

        if (distSq < radius * radius) {
          let pen = 0;
          if (distSq > 1e-8) {
            const dist = Math.sqrt(distSq);
            pen = radius - dist;
            _delta.divideScalar(dist);
            _worldNormal.copy(_delta).applyQuaternion(col.quaternion);
          } else {
            const dx = col.halfExtents.x - Math.abs(_localP.x);
            const dy = col.halfExtents.y - Math.abs(_localP.y);
            const dz = col.halfExtents.z - Math.abs(_localP.z);
            if (dy <= dx && dy <= dz) {
              _worldNormal.set(0, _localP.y >= 0 ? 1 : -1, 0);
              pen = radius + dy;
            } else if (dx <= dz) {
              _worldNormal.set(_localP.x >= 0 ? 1 : -1, 0, 0);
              pen = radius + dx;
            } else {
              _worldNormal.set(0, 0, _localP.z >= 0 ? 1 : -1);
              pen = radius + dz;
            }
            _worldNormal.applyQuaternion(col.quaternion);
          }
          center.addScaledVector(_worldNormal, pen);
          if (pen >= deepest) {
            deepest = pen;
            outNormal.copy(_worldNormal);
            outContactPoint.copy(center).addScaledVector(_worldNormal, -radius);
            bestSurface = col.surface;
            bestBoost = col.bounceBoost ?? 1.0;
          }
          anyHit = true;
        }
      } else if (col.kind === 'cylinder') {
        _cylBaseToP.copy(center).sub(col.base);
        const t = _cylBaseToP.dot(col.axis);
        if (t < -radius || t > col.height + radius) continue;

        const clampedT = Math.max(0, Math.min(col.height, t));
        const frac = col.height > 0.001 ? clampedT / col.height : 0;
        const cylRadius = THREE.MathUtils.lerp(col.radiusBottom, col.radiusTop, frac);

        _cylProj.copy(col.base).addScaledVector(col.axis, clampedT);
        _delta.copy(center).sub(_cylProj);
        const dist = _delta.length();
        const combined = cylRadius + radius;
        if (dist < combined) {
          const pen = combined - dist;
          if (dist > 1e-5) {
            _worldNormal.copy(_delta).divideScalar(dist);
          } else {
            _worldNormal.set(0, 1, 0);
          }
          center.addScaledVector(_worldNormal, pen);
          if (pen >= deepest) {
            deepest = pen;
            outNormal.copy(_worldNormal);
            outContactPoint.copy(_cylProj).addScaledVector(_worldNormal, cylRadius);
            bestSurface = col.surface;
            bestBoost = 1.0;
          }
          anyHit = true;
        }
      } else {
        const sy = col.scaleY ?? 1.0;
        _delta.set(
          center.x - col.center.x,
          (center.y - col.center.y) / sy,
          center.z - col.center.z,
        );
        const dist = _delta.length();
        const combined = col.radius + radius;
        if (dist < combined) {
          const pen = combined - dist;
          if (dist > 1e-5) {
            _worldNormal.set(_delta.x, _delta.y / sy, _delta.z).normalize();
          } else {
            _worldNormal.set(0, 1, 0);
          }
          center.addScaledVector(_worldNormal, pen);
          if (pen >= deepest) {
            deepest = pen;
            outNormal.copy(_worldNormal);
            outContactPoint.copy(center).addScaledVector(_worldNormal, -radius);
            bestSurface = col.surface;
            bestBoost = col.bounceBoost ?? 1.0;
          }
          anyHit = true;
        }
      }
    }

    return { hit: anyHit, surface: bestSurface, bounceBoost: bestBoost };
  };

  const raycastAimSurface = (
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    outPoint: THREE.Vector3,
    outNormal: THREE.Vector3,
  ): { hit: boolean; distance: number; surface: SurfaceType | null; bounceBoost: number } => {
    _rayOrigin.copy(origin);
    _rayDir.copy(dir).normalize();
    const steps = 16;
    const stepSize = maxDist / steps;
    const probeRadius = 0.22;

    for (let s = 1; s <= steps; s++) {
      const dist = s * stepSize;
      _probe.copy(_rayOrigin).addScaledVector(_rayDir, dist);
      const res = resolveSphere(_probe, probeRadius, _nTmpB, _nTmpC);
      if (res.hit) {
        outNormal.copy(_nTmpB);
        outPoint.copy(_nTmpC);
        return {
          hit: true,
          distance: dist,
          surface: res.surface,
          bounceBoost: res.bounceBoost,
        };
      }
    }
    return { hit: false, distance: maxDist, surface: null, bounceBoost: 1.0 };
  };

  const mirrorPlanePos = new THREE.Vector3(mirrorX - 0.01, mirrorY, mirrorZ);
  const mirrorNormal = new THREE.Vector3(-1, 0, 0);
  let mirrorLiveTex: THREE.Texture | null = null;
  let mirrorIsActive = true;

  const setMirrorTexture = (tex: THREE.Texture) => {
    mirrorLiveTex = tex;
    if (mirrorIsActive) {
      mirrorMat.map = tex;
      mirrorMat.color.setHex(0xffffff);
      mirrorMat.needsUpdate = true;
    }
  };

  const setMirrorActive = (active: boolean) => {
    if (mirrorIsActive === active) return;
    mirrorIsActive = active;
    if (active && mirrorLiveTex) {
      mirrorMat.map = mirrorLiveTex;
      mirrorMat.color.setHex(0xffffff);
    } else {
      mirrorMat.map = null;
      mirrorMat.color.setHex(0x161f2b);
    }
    mirrorMat.needsUpdate = true;
  };

  const setMirrorVisibleForPass = (visible: boolean) => {
    mirrorMesh.visible = visible;
    mirrorBacking.visible = visible;
    mirrorGoldRim.visible = visible;
    mirrorSign.visible = visible;
    rightHubWallMesh.visible = visible;
  };

  const dispose = () => {
    disposables.forEach((d) => d.dispose());
  };

  return {
    colliders: activeColliders,
    aiPerches,
    startSpawnPos,
    getSpawnPos,
    getBoundsRadius,
    isInHidingRoom,
    buttons,
    menuAnchors: { sakura: menuAnchorSakura, hall: menuAnchorHall },
    houseBoardAnchors: { sakura: houseBoardAnchorSakura, hall: houseBoardAnchorHall },
    mirrorMesh,
    mirrorPlanePos,
    mirrorNormal,
    setMirrorTexture,
    setMirrorActive,
    setMirrorVisibleForPass,
    groundHeightAt: activeGroundHeightAt,
    groundNormalAt: activeGroundNormalAt,
    resolveSphere,
    raycastAimSurface,
    setModeTheme,
    updateWorldEffects,
    updateScoreboard,
    dispose,
  };
}
