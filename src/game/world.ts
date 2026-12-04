import * as THREE from 'three';
import { TextureBundle } from './textures';
import {
  BoxCollider,
  CylinderCollider,
  SphereCollider,
  SurfaceType,
  WorldCollider,
} from './types';

export interface CanopyWorld {
  colliders: WorldCollider[];
  aiPerches: THREE.Vector3[];
  startSpawnPos: THREE.Vector3;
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
  updateWorldEffects: (time: number) => void;
  updateScoreboard: (lines: {
    vrUsername: string;
    roomCode: string;
    statusLine: string;
    metaLine: string;
    hintLine: string;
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

  // Gentle rolling clearing mounds across the 2x arena
  const undulation =
    Math.sin(x * 0.05) * Math.cos(z * 0.05) * 0.52 +
    Math.sin(x * 0.12 + 1.1) * Math.sin(z * 0.11) * 0.2;

  // Expanded canyon rim starting at r = 60m -> 90m (2x bigger map!)
  let rim = 0;
  if (r > 60.0) {
    const t = Math.min(1, (r - 60.0) / 28);
    const smooth = t * t * (3 - 2 * t);
    rim = smooth * 18.0 + Math.sin(Math.atan2(z, x) * 6) * smooth * 2.2;
  }

  const centerFade = Math.min(1, Math.max(0, (r - 8) / 14));
  return undulation * centerFade + streamDip + pagodaHill + startHill + rim;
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

export function buildCanopyWorld(scene: THREE.Scene, textures: TextureBundle): CanopyWorld {
  const colliders: WorldCollider[] = [];
  const disposables: { dispose: () => void }[] = [];

  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // Shared Stylized Low-Poly Materials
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
    parent: THREE.Object3D = scene,
    castShadow = true,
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
    colliders.push(boxCol);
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
    parent: THREE.Object3D = scene,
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
    colliders.push(col);
    return mesh;
  };

  // Faceted / blocky cherry blossom foliage cluster (100% touchable!)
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
    scene.add(crown);

    const sphereCol: SphereCollider = {
      kind: 'sphere',
      center: pos.clone(),
      radius: 2.25 * Math.max(scaleX, scaleZ),
      scaleY: scaleY / Math.max(scaleX, scaleZ),
      surface: 'leaves',
      bounceBoost: 0.94,
    };
    colliders.push(sphereCol);
    return crown;
  };

  // 1. 2x Expanded Sunset Meadow & Canyon Valley Terrain (360 x 360m)
  const terrainSize = 360;
  const terrainSegs = 128;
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
  scene.add(terrainMesh);

  // 1b. Winding Crystal Blue Pixel Stream + Stepping Stones across the 2x valley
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
  scene.add(streamMesh);

  // Slate Stepping-Stone Path leading across the stream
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

  // 6 Flared Buttress Roots (touchable & climbable)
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

  // 6 Climbable Main Sakura Branches + Blocky Blossom Clusters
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

  // High Central Sakura Canopy Dome (touchable!)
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

  // 3. Japanese Pagoda Shrine Gazebo on Raised Hilltop (26.0, 5.4, -25.0)
  const pagX = 26.0;
  const pagZ = -25.0;
  const pagDeckY = 5.4;
  addBox(9.2, 0.5, 9.2, new THREE.Vector3(pagX, pagDeckY, pagZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  const pillarOffsets = [
    [-3.8, -3.8],
    [3.8, -3.8],
    [-3.8, 3.8],
    [3.8, 3.8],
  ];
  pillarOffsets.forEach(([ox, oz]) => {
    addBox(
      0.5,
      4.4,
      0.5,
      new THREE.Vector3(pagX + ox, pagDeckY + 2.3, pagZ + oz),
      new THREE.Euler(0, 0, 0),
      crimsonWoodMat,
      'wood',
    );
  });
  addBox(7.2, 0.25, 0.25, new THREE.Vector3(pagX, pagDeckY + 1.2, pagZ - 4.0), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(0.25, 0.25, 7.2, new THREE.Vector3(pagX + 4.0, pagDeckY + 1.2, pagZ), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(0.25, 0.25, 7.2, new THREE.Vector3(pagX - 4.0, pagDeckY + 1.2, pagZ), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');

  const lowerRoofGeo = track(new THREE.ConeGeometry(7.2, 2.3, 4));
  const lowerRoof = new THREE.Mesh(lowerRoofGeo, roofSlateMat);
  lowerRoof.position.set(pagX, pagDeckY + 5.4, pagZ);
  lowerRoof.rotation.y = Math.PI / 4;
  lowerRoof.castShadow = true;
  lowerRoof.receiveShadow = true;
  scene.add(lowerRoof);
  addBox(9.4, 0.85, 9.4, new THREE.Vector3(pagX, pagDeckY + 4.8, pagZ), new THREE.Euler(0, 0, 0), roofSlateMat, 'stone');

  const upperRoof = new THREE.Mesh(track(new THREE.ConeGeometry(4.6, 2.2, 4)), roofSlateMat);
  upperRoof.position.set(pagX, pagDeckY + 7.2, pagZ);
  upperRoof.rotation.y = Math.PI / 4;
  upperRoof.castShadow = true;
  scene.add(upperRoof);

  // Wide Timber Ramp leading up into Pagoda Gazebo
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

  // 4. Starting Stump Login Hub at South Overlook (0, 9.0, 56.5)
  // Players spawn inside this cozy sakura-wood pavilion overlooking the whole valley!
  const hubX = 0;
  const hubZ = 56.5;
  const hubDeckY = 9.0;
  const startSpawnPos = new THREE.Vector3(hubX, hubDeckY + 1.4, hubZ + 0.5);

  // Main wooden hub floor & foundation trunk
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
  // Enclosing Stump Bark Walls (Back, Left, Right + open Front Arch facing -Z valley)
  addBox(12.0, 4.4, 0.65, new THREE.Vector3(hubX, hubDeckY + 2.3, hubZ + 5.3), new THREE.Euler(0, 0, 0), barkMat, 'bark');
  addBox(0.65, 4.4, 11.0, new THREE.Vector3(hubX - 5.7, hubDeckY + 2.3, hubZ), new THREE.Euler(0, 0, 0), barkMat, 'bark');
  addBox(0.65, 4.4, 11.0, new THREE.Vector3(hubX + 5.7, hubDeckY + 2.3, hubZ), new THREE.Euler(0, 0, 0), barkMat, 'bark');
  // Front corner pillars + top arch beam + crimson balcony rails flanking exit doorway
  addBox(2.6, 4.4, 0.6, new THREE.Vector3(hubX - 4.4, hubDeckY + 2.3, hubZ - 5.2), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(2.6, 4.4, 0.6, new THREE.Vector3(hubX + 4.4, hubDeckY + 2.3, hubZ - 5.2), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');
  addBox(12.4, 0.7, 11.8, new THREE.Vector3(hubX, hubDeckY + 4.75, hubZ), new THREE.Euler(0, 0, 0), roofSlateMat, 'stone');
  // Warm Hub Lantern
  const hubLantern = new THREE.Mesh(track(new THREE.CylinderGeometry(0.36, 0.36, 0.85, 8)), lanternMat);
  hubLantern.position.set(hubX + 3.6, hubDeckY + 3.6, hubZ - 3.6);
  scene.add(hubLantern);
  const hubGlow = new THREE.PointLight(0xffb454, 1.5, 14, 2);
  hubGlow.position.set(hubX + 3.6, hubDeckY + 3.3, hubZ - 3.6);
  scene.add(hubGlow);

  // Smooth Exit Launch Ramp descending out of the Starting Hub doorway into the arena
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

  // 5. Twin Pinch Walls ("Pinch Chimney") at West Arena (-32, y, 16)
  const pinchZ = 16.0;
  const pinchLeftX = -33.2;
  const pinchRightX = -30.7;
  addBox(0.6, 13.0, 7.4, new THREE.Vector3(pinchLeftX, 6.5, pinchZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  addBox(0.6, 13.0, 7.4, new THREE.Vector3(pinchRightX, 6.5, pinchZ), new THREE.Euler(0, 0, 0), woodMat, 'wood');
  addBox(1.2, 1.4, 7.8, new THREE.Vector3(pinchLeftX - 0.35, 0.7, pinchZ), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
  addBox(1.2, 1.4, 7.8, new THREE.Vector3(pinchRightX + 0.35, 0.7, pinchZ), new THREE.Euler(0, 0, 0), stoneMat, 'stone');
  addBox(5.2, 0.45, 7.8, new THREE.Vector3(pinchLeftX - 1.8, 13.1, pinchZ), new THREE.Euler(0, 0, 0), crimsonWoodMat, 'wood');

  // 6. East Wall-Run Plank Corridor & Launch Ramp
  addBox(
    0.55,
    6.4,
    14.0,
    new THREE.Vector3(35.0, 3.6, 8.0),
    new THREE.Euler(0, -0.18, 0.34),
    woodMat,
    'wood',
    1.1,
  );
  addBox(
    0.55,
    7.0,
    13.5,
    new THREE.Vector3(38.0, 6.2, -11.0),
    new THREE.Euler(0, 0.22, 0.28),
    woodMat,
    'wood',
    1.12,
  );
  addBox(
    4.6,
    0.45,
    8.5,
    new THREE.Vector3(27.0, 1.7, 21.0),
    new THREE.Euler(-0.44, 0.22, 0),
    crimsonWoodMat,
    'wood',
    1.16,
  );

  // 7. All Inside-Map Satellite & Clearing Sakura Trees (100% Touchable!)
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
      addBox(
        6.2,
        0.45,
        6.2,
        new THREE.Vector3(st.x, st.deckY, st.z),
        new THREE.Euler(0, idx * 0.4, 0),
        woodMat,
        'wood',
      );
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

    addTouchableSakuraCrown(
      new THREE.Vector3(st.x, baseY + st.h + 0.6, st.z),
      1.75,
      1.02,
      1.75,
      blossomGeo,
    );
  });

  // Elevated Plank Bridges connecting Giant Sakura Tree -> Pagoda -> Satellite Decks
  addBox(2.5, 0.35, 19.0, new THREE.Vector3(10.0, 5.8, -19.5), new THREE.Euler(0.08, -1.22, 0), woodMat, 'wood');
  addBox(2.4, 0.35, 18.5, new THREE.Vector3(14.0, 7.6, -33.5), new THREE.Euler(-0.24, 0.92, 0), woodMat, 'wood');
  addBox(2.4, 0.35, 22.0, new THREE.Vector3(-16.0, 8.4, -35.0), new THREE.Euler(-0.1, -1.2, 0), woodMat, 'wood');
  addBox(2.5, 0.35, 19.5, new THREE.Vector3(-33.5, 10.2, -6.0), new THREE.Euler(-0.34, 0.04, 0), woodMat, 'wood');

  // 8. Only 2 Clean Low-Poly Boulders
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
    scene.add(cap);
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
    scene.add(lantern);

    const glow = new THREE.PointLight(0xffb454, 1.25, 12, 2);
    glow.position.set(armX, gy + 2.85, lp.z);
    scene.add(glow);
  });

  const ropeSpanA = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-16.0, groundHeightAt(-16.0, 4.0) + 3.4, 4.0),
    new THREE.Vector3(-2.0, 2.4, 6.0),
    new THREE.Vector3(13.0, groundHeightAt(13.0, 8.0) + 3.4, 8.0),
  ]);
  const ropeMeshA = new THREE.Mesh(track(new THREE.TubeGeometry(ropeSpanA, 22, 0.05, 5, false)), ropeMat);
  scene.add(ropeMeshA);

  // 10. Tall Pushable Canyon Perimeter Cliff Walls (36-segment ring at r = 68.0m, past 50m altitude)
  const perimeterSegs = 36;
  const perimeterRadius = 68.0;
  for (let i = 0; i < perimeterSegs; i++) {
    const angle = (i / perimeterSegs) * Math.PI * 2;
    const wx = Math.cos(angle) * perimeterRadius;
    const wz = Math.sin(angle) * perimeterRadius;
    const gy = groundHeightAt(wx, wz);
    const wallHeight = 56.0 + (i % 3) * 2.5;
    const yawToCenter = Math.atan2(-wx, -wz);
    addBox(
      12.6,
      wallHeight,
      3.0,
      new THREE.Vector3(wx, gy + wallHeight * 0.48 - 1.2, wz),
      new THREE.Euler(0.06, yawToCenter, 0),
      stoneMat,
      'stone',
      1.14,
      scene,
      false,
    );
  }

  // 11. Instanced Outside-Map Sakura Forest Ring (r = 78..146m — strictly non-usable, zero colliders)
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
  scene.add(outerTrunks);
  scene.add(outerCrowns);

  // 12. Floating Sunset Fireflies & Blossom Motes across 2x valley
  const moteCount = 140;
  const motePositions = new Float32Array(moteCount * 3);
  const moteBaseY = new Float32Array(moteCount);
  for (let i = 0; i < moteCount; i++) {
    const a = (i / moteCount) * Math.PI * 2 * 4;
    const r = 6 + ((i * 19) % 54);
    motePositions[i * 3] = Math.cos(a) * r;
    const y = 1.4 + ((i * 23) % 140) * 0.12;
    motePositions[i * 3 + 1] = y;
    moteBaseY[i] = y;
    motePositions[i * 3 + 2] = Math.sin(a) * r;
  }
  const moteGeo = track(new THREE.BufferGeometry());
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
  const moteMat = track(
    new THREE.PointsMaterial({
      color: 0xffdf78,
      size: 0.22,
      transparent: true,
      opacity: 0.85,
    }),
  );
  const motes = new THREE.Points(moteGeo, moteMat);
  scene.add(motes);

  // Smart Parkour Perches for AI Stars across the 2x valley
  const aiPerches: THREE.Vector3[] = [
    new THREE.Vector3(19.5, 4.0, -13.5), // Pagoda ramp
    new THREE.Vector3(26.0, 6.0, -25.0), // Pagoda deck
    new THREE.Vector3(10.0, 6.4, -19.5), // Bridge to Sakura tree
    new THREE.Vector3(-6.0, 7.2, -7.0), // Giant Sakura branch
    new THREE.Vector3(2.0, 9.8, -42.0), // North Sakura deck
    new THREE.Vector3(-34.0, 8.0, -28.0), // West Sakura deck
    new THREE.Vector3(27.0, 2.5, 21.0), // East Launch ramp
    new THREE.Vector3(0.0, 9.8, 56.5), // Start Hub deck
  ];

  // 13. In-World Wooden Welcome & Scoreboard Stand right inside the Start Hub!
  const boardPos = new THREE.Vector3(-3.3, hubDeckY + 0.25, hubZ - 2.6);
  const boardGroup = new THREE.Group();
  boardGroup.position.copy(boardPos);
  boardGroup.rotation.y = 0.55;
  scene.add(boardGroup);

  const postGeo = track(new THREE.CylinderGeometry(0.09, 0.11, 2.2, 6));
  const leftPost = new THREE.Mesh(postGeo, crimsonWoodMat);
  leftPost.position.set(-1.15, 1.1, 0);
  boardGroup.add(leftPost);

  const rightPost = new THREE.Mesh(postGeo, crimsonWoodMat);
  rightPost.position.set(1.15, 1.1, 0);
  boardGroup.add(rightPost);

  const frameBox = new THREE.Mesh(track(new THREE.BoxGeometry(2.55, 1.45, 0.14)), woodMat);
  frameBox.position.set(0, 1.55, 0);
  boardGroup.add(frameBox);

  const roofCap = new THREE.Mesh(track(new THREE.BoxGeometry(2.85, 0.16, 0.44)), roofSlateMat);
  roofCap.position.set(0, 2.32, 0.04);
  boardGroup.add(roofCap);

  const sbCanvas = document.createElement('canvas');
  sbCanvas.width = 640;
  sbCanvas.height = 360;
  const sbCtx = sbCanvas.getContext('2d')!;
  const sbTex = track(new THREE.CanvasTexture(sbCanvas));
  sbTex.colorSpace = THREE.SRGBColorSpace;
  const sbScreen = new THREE.Mesh(
    track(new THREE.PlaneGeometry(2.35, 1.25)),
    track(
      new THREE.MeshBasicMaterial({
        map: sbTex,
      }),
    ),
  );
  sbScreen.position.set(0, 1.55, 0.08);
  boardGroup.add(sbScreen);

  const updateScoreboard = (lines: {
    vrUsername: string;
    roomCode: string;
    statusLine: string;
    metaLine: string;
    hintLine: string;
  }) => {
    sbCtx.fillStyle = '#1b1318';
    sbCtx.fillRect(0, 0, 640, 360);
    sbCtx.strokeStyle = '#f59e0b';
    sbCtx.lineWidth = 6;
    sbCtx.strokeRect(10, 10, 620, 340);

    sbCtx.fillStyle = '#fbbf24';
    sbCtx.font = 'bold 30px sans-serif';
    sbCtx.fillText(`STARBRAKER VR · ROOM ${lines.roomCode}`, 30, 56);

    sbCtx.fillStyle = '#a7f3d0';
    sbCtx.font = 'bold 28px monospace';
    sbCtx.fillText(`VR USER: ${lines.vrUsername}`, 30, 104);

    sbCtx.fillStyle = '#f5f5f4';
    sbCtx.font = 'bold 34px sans-serif';
    sbCtx.fillText('MODE: INFECTION TAG', 30, 158);

    sbCtx.fillStyle = '#f9a8d4';
    sbCtx.font = 'bold 26px monospace';
    sbCtx.fillText(lines.statusLine, 30, 206);

    sbCtx.fillStyle = '#e7e5e4';
    sbCtx.font = '22px monospace';
    sbCtx.fillText(lines.metaLine, 30, 254);

    sbCtx.fillStyle = '#a8a29e';
    sbCtx.font = '20px sans-serif';
    sbCtx.fillText(lines.hintLine, 30, 310);

    sbTex.needsUpdate = true;
  };

  updateScoreboard({
    vrUsername: 'QuestStar',
    roomCode: 'SAKURA',
    statusLine: 'SURVIVORS 4/5 · 1:15',
    metaLine: 'Hop down the ramp to enter the valley!',
    hintLine: 'Left Menu (Y) = Game Menu · R-Stick = Turn',
  });

  // Update animated stream shimmer & floating fireflies
  const updateWorldEffects = (time: number) => {
    textures.water.offset.y = -time * 0.25;
    const pos = moteGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < moteCount; i++) {
      pos.setY(i, moteBaseY[i] + Math.sin(time * 1.4 + i) * 0.35);
    }
    pos.needsUpdate = true;
  };

  // Fast Sphere vs World Collision Resolution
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

    // 1. Heightfield terrain (including shallow crystal stream)
    const gh = groundHeightAt(center.x, center.z);
    if (center.y - radius < gh) {
      const pen = gh - (center.y - radius);
      groundNormalAt(center.x, center.z, _nTmpA);
      center.addScaledVector(_nTmpA, pen);
      if (pen >= deepest) {
        deepest = pen;
        outNormal.copy(_nTmpA);
        outContactPoint.set(center.x, gh, center.z);
        const streamCenterX = -4.2 + Math.sin(center.z * 0.045) * 6.2;
        const inStream =
          Math.hypot(center.x, center.z) < 60 &&
          center.z < 46 &&
          Math.abs(center.x - streamCenterX) < 2.8;
        bestSurface = inStream ? 'water' : Math.hypot(center.x, center.z) > 60 ? 'stone' : 'grass';
        bestBoost = 1.0;
      }
      anyHit = true;
    }

    // 2. Box, Cylinder & Sphere Colliders
    for (let i = 0; i < colliders.length; i++) {
      const col = colliders[i];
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

  const dispose = () => {
    disposables.forEach((d) => d.dispose());
  };

  return {
    colliders,
    aiPerches,
    startSpawnPos,
    groundHeightAt,
    groundNormalAt,
    resolveSphere,
    raycastAimSurface,
    updateWorldEffects,
    updateScoreboard,
    dispose,
  };
}
