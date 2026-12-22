import * as THREE from 'three';
import { formatRoundTime, GameMode, StarBadge, StarShirt } from './types';

export interface WristWatchDisplay {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
}

export interface GorillaRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headGroup: THREE.Group;
  torsoMesh: THREE.Mesh;
  chestMesh: THREE.Mesh;
  shirtGroup: THREE.Group;
  badgeMesh: THREE.Mesh;
  betaBadgeMesh: THREE.Mesh;
  adminStickGroup: THREE.Group;
  leftShoulderPivot: THREE.Group;
  leftElbowPivot: THREE.Group;
  leftHandMesh: THREE.Mesh;
  rightShoulderPivot: THREE.Group;
  rightElbowPivot: THREE.Group;
  rightHandMesh: THREE.Mesh;
  leftEyeMat: THREE.MeshStandardMaterial;
  rightEyeMat: THREE.MeshStandardMaterial;
  furMat: THREE.MeshStandardMaterial;
  accentMat: THREE.MeshStandardMaterial;
  skinMat: THREE.MeshStandardMaterial;
  handMat: THREE.MeshStandardMaterial;
  lavaLight: THREE.PointLight | null;
  wristWatch: WristWatchDisplay | null;
  flashlightPivot: THREE.Group | null;
  flashlightLensMat: THREE.MeshStandardMaterial | null;
  flashlightBeamMesh: THREE.Mesh | null;
  flashlightSpot: THREE.SpotLight | null;
  flashlightFill: THREE.PointLight | null;
}

const _shoulderWorld = new THREE.Vector3();
const _targetLocal = new THREE.Vector3();
const _armVec = new THREE.Vector3();
const _armDir = new THREE.Vector3();
const _poleVec = new THREE.Vector3();
const _perpPole = new THREE.Vector3();
const _upperDir = new THREE.Vector3();
const _elbowLocal = new THREE.Vector3();
const _forearmDir = new THREE.Vector3();
const _localForearmDir = new THREE.Vector3();
const _ikBasisX = new THREE.Vector3();
const _ikBasisY = new THREE.Vector3();
const _ikBasisZ = new THREE.Vector3();
const _ikRotMat = new THREE.Matrix4();
const _shoulderQuat = new THREE.Quaternion();
const _shoulderInvQuat = new THREE.Quaternion();
const _rootInvQuat = new THREE.Quaternion();
const _localAim = new THREE.Vector3();
const _downAxis = new THREE.Vector3(0, -1, 0);
const _negZ = new THREE.Vector3(0, 0, -1);

let cachedShirtTex: THREE.CanvasTexture | null = null;
let cachedAdminBadgeTex: THREE.CanvasTexture | null = null;
let cachedBetaBadgeTex: THREE.CanvasTexture | null = null;

function getBetaTesterShirtTexture(): THREE.CanvasTexture {
  if (cachedShirtTex) return cachedShirtTex;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;

  // Rich crimson-red fabric base with subtle weave shading
  ctx.fillStyle = '#c81e1e';
  ctx.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 8) {
    ctx.fillStyle = y % 16 === 0 ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.05)';
    ctx.fillRect(0, y, 512, 4);
  }
  // Collar & hem crisp white trim
  ctx.fillStyle = '#fef2f2';
  ctx.fillRect(0, 0, 512, 18);
  ctx.fillRect(0, 488, 512, 24);

  // Bold white "BETA TESTER" lettering
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#7f1d1d';
  ctx.fillRect(48, 136, 416, 210);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 8;
  ctx.strokeRect(48, 136, 416, 210);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 88px sans-serif';
  ctx.fillText('BETA', 256, 206);
  ctx.font = 'bold 76px sans-serif';
  ctx.fillText('TESTER', 256, 294);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedShirtTex = tex;
  return tex;
}

function getAdminBadgeTexture(): THREE.CanvasTexture {
  if (cachedAdminBadgeTex) return cachedAdminBadgeTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;

  // High-contrast pure black & white enamel badge
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, 256, 128);

  // White checkered/diagonal corners & double border
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(8, 8, 240, 112);
  ctx.fillStyle = '#09090b';
  ctx.fillRect(15, 15, 226, 98);

  // Crisp B&W pixel corner pips
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(22, 22, 12, 12);
  ctx.fillRect(222, 22, 12, 12);
  ctx.fillRect(22, 94, 12, 12);
  ctx.fillRect(222, 94, 12, 12);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 54px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('AdMiN', 128, 66);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedAdminBadgeTex = tex;
  return tex;
}

function getBetaBadgeTexture(): THREE.CanvasTexture {
  if (cachedBetaBadgeTex) return cachedBetaBadgeTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#991b1b';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(8, 8, 240, 112);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(15, 15, 226, 98);

  ctx.fillStyle = '#fef08a';
  ctx.fillRect(22, 22, 10, 10);
  ctx.fillRect(224, 22, 10, 10);
  ctx.fillRect(22, 96, 10, 10);
  ctx.fillRect(224, 96, 10, 10);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 40px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('BETA', 128, 46);
  ctx.font = 'bold 34px sans-serif';
  ctx.fillText('TESTER', 128, 88);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedBetaBadgeTex = tex;
  return tex;
}

export function createGorillaRig(
  baseColorHex: number,
  options: {
    withPointLight?: boolean;
    hideHead?: boolean;
    withWristWatch?: boolean;
    withFlashlight?: boolean;
    withFlashlightSpot?: boolean;
    furTexture?: THREE.Texture;
  } = {},
): GorillaRig {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const furMat = new THREE.MeshStandardMaterial({
    color: baseColorHex,
    map: options.furTexture ?? null,
    roughness: 0.82,
    metalness: 0.05,
    flatShading: true,
  });

  const furAccentMat = new THREE.MeshStandardMaterial({
    color: baseColorHex,
    map: options.furTexture ?? null,
    roughness: 0.88,
    metalness: 0.03,
    flatShading: true,
  });

  const skinMat = new THREE.MeshStandardMaterial({
    color: 0x20242c,
    roughness: 0.62,
    metalness: 0.1,
    flatShading: true,
  });

  const handMat = new THREE.MeshStandardMaterial({
    color: baseColorHex,
    map: options.furTexture ?? null,
    roughness: 0.76,
    metalness: 0.06,
    flatShading: true,
  });

  const leftEyeMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    emissive: 0x111111,
    roughness: 0.2,
    metalness: 0.12,
  });
  const rightEyeMat = leftEyeMat.clone();

  // 1. Upgraded Multi-Layered Star Torso (athletic sculpted upper back, chest plates, rounded lower base)
  const torsoGeo = new THREE.CylinderGeometry(0.305, 0.215, 0.66, 10, 2);
  const torsoMesh = new THREE.Mesh(torsoGeo, furMat);
  torsoMesh.position.set(0, 0.05, 0);
  torsoMesh.scale.set(1.18, 1.0, 0.9);
  torsoMesh.rotation.x = 0.12;
  torsoMesh.castShadow = true;
  torsoMesh.receiveShadow = true;
  bodyPivot.add(torsoMesh);

  // Rounded pelvis & lower fur cap
  const pelvisCap = new THREE.Mesh(new THREE.DodecahedronGeometry(0.23, 0), furMat);
  pelvisCap.position.set(0, -0.23, 0.02);
  pelvisCap.scale.set(1.1, 0.72, 0.9);
  pelvisCap.castShadow = true;
  torsoMesh.add(pelvisCap);

  // Rounded hips: closes off the bottom of the torso (it used to end in a flat cut-off disc)
  const hips = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 0), furMat);
  hips.position.set(0, -0.27, 0.01);
  hips.scale.set(1.28, 0.78, 1.02);
  hips.castShadow = true;
  hips.receiveShadow = true;
  bodyPivot.add(hips);

  // Sculpted pectoral chest plates + upper back trapezius ridge
  const chestGeo = new THREE.DodecahedronGeometry(0.225, 0);
  const chestMesh = new THREE.Mesh(chestGeo, furAccentMat);
  chestMesh.position.set(0, 0.14, -0.115);
  chestMesh.scale.set(1.22, 0.85, 0.64);
  chestMesh.castShadow = true;
  bodyPivot.add(chestMesh);

  const upperBackRidge = new THREE.Mesh(new THREE.DodecahedronGeometry(0.2, 0), furAccentMat);
  upperBackRidge.position.set(0, 0.19, 0.12);
  upperBackRidge.scale.set(1.18, 0.76, 0.58);
  torsoMesh.add(upperBackRidge);

  // Neck fur collar
  const neckRuff = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.21, 0.1, 8), furMat);
  neckRuff.position.set(0, 0.34, -0.01);
  torsoMesh.add(neckRuff);

  // Rare Player-Only Cosmetic #1: Red "BETA TESTER" Shirt
  const shirtGroup = new THREE.Group();
  shirtGroup.visible = false;
  bodyPivot.add(shirtGroup);

  const shirtRedMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    roughness: 0.72,
    metalness: 0.05,
    flatShading: true,
  });
  const shirtLabelMat = new THREE.MeshStandardMaterial({
    map: getBetaTesterShirtTexture(),
    roughness: 0.65,
    metalness: 0.04,
  });

  // Main red tee shell hugging torso
  const shirtBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.325, 0.245, 0.56, 10),
    shirtRedMat,
  );
  shirtBody.position.set(0, 0.08, -0.01);
  shirtBody.scale.set(1.2, 1.0, 0.94);
  shirtBody.rotation.x = 0.12;
  shirtBody.castShadow = true;
  shirtGroup.add(shirtBody);

  // Crisp front chest graphic ("BETA TESTER" in white on red)
  const shirtFrontPrint = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.34), shirtLabelMat);
  shirtFrontPrint.position.set(0, 0.12, -0.295);
  shirtFrontPrint.rotation.y = Math.PI; // Face -Z forward
  shirtFrontPrint.rotation.x = 0.12;
  shirtGroup.add(shirtFrontPrint);

  // Crisp back graphic ("BETA TESTER" in white on red)
  const shirtBackPrint = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.34), shirtLabelMat);
  shirtBackPrint.position.set(0, 0.14, 0.285);
  shirtBackPrint.rotation.x = -0.12;
  shirtGroup.add(shirtBackPrint);

  // Short sleeves covering upper deltoids
  for (const side of [-1, 1] as const) {
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.12, 0.22, 8), shirtRedMat);
    sleeve.position.set(side * 0.36, 0.24, -0.02);
    sleeve.rotation.z = side * 0.42;
    sleeve.castShadow = true;
    shirtGroup.add(sleeve);
  }

  // Rare Player-Only Cosmetic #2: Black-and-White "AdMiN" Chest Badge
  const badgeMat = new THREE.MeshStandardMaterial({
    map: getAdminBadgeTexture(),
    emissive: 0xffffff,
    emissiveMap: getAdminBadgeTexture(),
    emissiveIntensity: 0.25,
    roughness: 0.35,
    metalness: 0.3,
  });
  const badgeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.078, 0.02), badgeMat);
  // Placed cleanly on mid-chest so it never flashes in eyes during snap turns
  badgeMesh.position.set(-0.165, 0.20, -0.268);
  badgeMesh.rotation.set(-0.1, Math.PI - 0.14, 0);
  badgeMesh.visible = false;
  bodyPivot.add(badgeMesh);

  // Code-Gated Rare Cosmetic #3: Crimson & White "BETA TESTER" Chest Badge
  const betaBadgeMat = new THREE.MeshStandardMaterial({
    map: getBetaBadgeTexture(),
    emissive: 0xffffff,
    emissiveMap: getBetaBadgeTexture(),
    emissiveIntensity: 0.28,
    roughness: 0.35,
    metalness: 0.25,
  });
  const betaBadgeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.082, 0.02), betaBadgeMat);
  betaBadgeMesh.position.set(0.165, 0.20, -0.268);
  betaBadgeMesh.rotation.set(-0.1, Math.PI + 0.14, 0);
  betaBadgeMesh.visible = false;
  bodyPivot.add(betaBadgeMesh);

  // 2. Upgraded Faceted Star Head (sculpted brow, cheek ridges, glowing eye glints, ears)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.55, -0.05);
  if (options.hideHead) {
    headGroup.visible = false;
  }
  bodyPivot.add(headGroup);

  const cranium = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), furMat);
  cranium.scale.set(0.98, 1.08, 1.04);
  cranium.castShadow = true;
  headGroup.add(cranium);

  // Hair crest tuft on crown for distinct silhouette
  const crownTuft = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.14, 5), furAccentMat);
  crownTuft.position.set(0, 0.24, 0.02);
  crownTuft.rotation.x = -0.22;
  headGroup.add(crownTuft);

  const faceMask = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.18, 0.12), skinMat);
  faceMask.position.set(0, -0.01, -0.145);
  headGroup.add(faceMask);

  const brow = new THREE.Mesh(new THREE.BoxGeometry(0.31, 0.068, 0.15), skinMat);
  brow.position.set(0, 0.078, -0.152);
  brow.castShadow = true;
  headGroup.add(brow);

  const snout = new THREE.Mesh(new THREE.DodecahedronGeometry(0.118, 0), skinMat);
  snout.position.set(0, -0.072, -0.19);
  snout.scale.set(1.12, 0.78, 0.85);
  headGroup.add(snout);

  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.042, 0.055), skinMat);
  nose.position.set(0, -0.018, -0.242);
  headGroup.add(nose);

  const earGeo = new THREE.DodecahedronGeometry(0.06, 0);
  const leftEar = new THREE.Mesh(earGeo, skinMat);
  leftEar.position.set(-0.205, 0.02, 0.01);
  leftEar.scale.set(0.45, 0.92, 0.82);
  headGroup.add(leftEar);

  const rightEar = new THREE.Mesh(earGeo, skinMat);
  rightEar.position.set(0.205, 0.02, 0.01);
  rightEar.scale.set(0.45, 0.92, 0.82);
  headGroup.add(rightEar);

  const eyeGeo = new THREE.BoxGeometry(0.056, 0.042, 0.032);
  const leftEye = new THREE.Mesh(eyeGeo, leftEyeMat);
  leftEye.position.set(-0.07, 0.026, -0.208);
  headGroup.add(leftEye);

  const rightEye = new THREE.Mesh(eyeGeo, rightEyeMat);
  rightEye.position.set(0.07, 0.026, -0.208);
  headGroup.add(rightEye);

  const pupilMat = new THREE.MeshStandardMaterial({ color: 0x090b10, roughness: 0.15 });
  const pupilGeo = new THREE.BoxGeometry(0.028, 0.03, 0.02);
  const leftPupil = new THREE.Mesh(pupilGeo, pupilMat);
  leftPupil.position.set(0, 0, -0.015);
  leftEye.add(leftPupil);
  const rightPupil = new THREE.Mesh(pupilGeo, pupilMat);
  rightPupil.position.set(0, 0, -0.015);
  rightEye.add(rightPupil);

  // 3. Sculpted Arms, Pauldron Shoulders, Elbow Guards & Detailed Hands
  const buildArm = (side: -1 | 1) => {
    const shoulderPivot = new THREE.Group();
    shoulderPivot.position.set(side * 0.36, 0.24, -0.02);
    bodyPivot.add(shoulderPivot);

    const shoulderCap = new THREE.Mesh(new THREE.DodecahedronGeometry(0.12, 0), furAccentMat);
    shoulderCap.scale.set(1.05, 0.95, 1.05);
    shoulderCap.castShadow = true;
    shoulderPivot.add(shoulderCap);

    const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.102, 0.086, 0.50, 8), furMat);
    upperArm.position.set(0, -0.25, 0);
    upperArm.castShadow = true;
    shoulderPivot.add(upperArm);

    const elbowPivot = new THREE.Group();
    elbowPivot.position.set(0, -0.50, 0);
    shoulderPivot.add(elbowPivot);

    const elbowJoint = new THREE.Mesh(new THREE.DodecahedronGeometry(0.082, 0), furAccentMat);
    elbowPivot.add(elbowJoint);

    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.094, 0.074, 0.48, 8), furMat);
    forearm.position.set(0, -0.24, 0);
    forearm.castShadow = true;
    elbowPivot.add(forearm);

    const wristCuff = new THREE.Mesh(new THREE.CylinderGeometry(0.076, 0.072, 0.045, 8), skinMat);
    wristCuff.position.set(0, -0.45, 0);
    elbowPivot.add(wristCuff);

    const handMesh = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, 0.15), handMat);
    handMesh.position.set(0, -0.52, -0.02);
    handMesh.castShadow = true;
    elbowPivot.add(handMesh);

    const fingerGeo = new THREE.BoxGeometry(0.031, 0.10, 0.035);
    for (let f = -1; f <= 1; f++) {
      const finger = new THREE.Mesh(fingerGeo, skinMat);
      finger.position.set(f * 0.044, -0.59, -0.044);
      finger.rotation.x = 0.28;
      finger.castShadow = true;
      elbowPivot.add(finger);
    }

    const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.082, 0.035), skinMat);
    thumb.position.set(-side * 0.086, -0.53, -0.048);
    thumb.rotation.z = side * 0.65;
    elbowPivot.add(thumb);

    return { shoulderPivot, elbowPivot, handMesh };
  };

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);

  // Admin Moderation Stick mounted in Right Hand (visible when AdMiN badge is equipped!)
  const adminStickGroup = new THREE.Group();
  adminStickGroup.position.set(0, -0.54, -0.09);
  adminStickGroup.visible = false;
  rightArm.elbowPivot.add(adminStickGroup);

  const stickShaftMat = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.3,
    metalness: 0.72,
    flatShading: true,
  });
  const stickAccentMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xe2e8f0,
    emissiveIntensity: 0.55,
    roughness: 0.25,
  });
  const stickCoreMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 1.5,
    roughness: 0.15,
  });

  const stickShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.68, 8), stickShaftMat);
  stickShaft.rotation.x = Math.PI * 0.42;
  stickShaft.position.set(0, -0.04, -0.26);
  adminStickGroup.add(stickShaft);

  const stickRing = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.05, 8), stickAccentMat);
  stickRing.rotation.x = Math.PI * 0.42;
  stickRing.position.set(0, -0.10, -0.49);
  adminStickGroup.add(stickRing);

  const stickOrb = new THREE.Mesh(new THREE.OctahedronGeometry(0.046, 0), stickCoreMat);
  stickOrb.position.set(0, -0.13, -0.60);
  adminStickGroup.add(stickOrb);

  let lavaLight: THREE.PointLight | null = null;
  if (options.withPointLight) {
    lavaLight = new THREE.PointLight(0xff6a1a, 0, 8, 2);
    lavaLight.position.set(0, 0.3, -0.2);
    bodyPivot.add(lavaLight);
  }

  let wristWatch: WristWatchDisplay | null = null;
  if (options.withWristWatch) {
    const watchCanvas = document.createElement('canvas');
    watchCanvas.width = 256;
    watchCanvas.height = 144;
    const watchCtx = watchCanvas.getContext('2d')!;
    const watchTex = new THREE.CanvasTexture(watchCanvas);
    watchTex.colorSpace = THREE.SRGBColorSpace;

    const bezelMat = new THREE.MeshStandardMaterial({
      color: 0x181c20,
      roughness: 0.35,
      metalness: 0.72,
    });
    const watchBody = new THREE.Mesh(new THREE.BoxGeometry(0.126, 0.082, 0.03), bezelMat);
    // Face screen cleanly OUTWARD (+Z_elbow) tilted up toward eyes and right-side up!
    watchBody.position.set(0, -0.40, 0.082);
    watchBody.rotation.set(0.26, 0, Math.PI);
    leftArm.elbowPivot.add(watchBody);

    const screenMat = new THREE.MeshBasicMaterial({ map: watchTex });
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.066), screenMat);
    screen.position.set(0, 0, 0.017);
    watchBody.add(screen);

    wristWatch = { canvas: watchCanvas, ctx: watchCtx, texture: watchTex };
  }

  let flashlightPivot: THREE.Group | null = null;
  let flashlightLensMat: THREE.MeshStandardMaterial | null = null;
  let flashlightBeamMesh: THREE.Mesh | null = null;
  let flashlightSpot: THREE.SpotLight | null = null;
  let flashlightFill: THREE.PointLight | null = null;

  if (options.withFlashlight || options.withFlashlightSpot) {
    flashlightPivot = new THREE.Group();
    flashlightPivot.position.set(0.36, -0.35, -0.35);
    root.add(flashlightPivot);

    const torchBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1e2028,
      roughness: 0.4,
      metalness: 0.65,
      flatShading: true,
    });
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.024, 0.22, 8), torchBodyMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0, -0.05);
    flashlightPivot.add(barrel);

    const headBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.034, 0.055, 8), torchBodyMat);
    headBezel.rotation.x = Math.PI / 2;
    headBezel.position.set(0, 0, -0.17);
    flashlightPivot.add(headBezel);

    flashlightLensMat = new THREE.MeshStandardMaterial({
      color: 0xfef9c3,
      emissive: 0xfff3c4,
      emissiveIntensity: 0,
      roughness: 0.15,
    });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.038, 10), flashlightLensMat);
    lens.position.set(0, 0, -0.199);
    lens.rotation.y = Math.PI;
    flashlightPivot.add(lens);

    // Subtle visible cone of light in fog/darkness pointing -Z
    const beamGeo = new THREE.ConeGeometry(0.95, 4.4, 12, 1, true);
    beamGeo.translate(0, -2.2, 0);
    beamGeo.rotateX(-Math.PI / 2);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xfff5d6,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    flashlightBeamMesh = new THREE.Mesh(beamGeo, beamMat);
    flashlightBeamMesh.position.set(0, 0, -0.2);
    flashlightBeamMesh.visible = false;
    flashlightPivot.add(flashlightBeamMesh);

    if (options.withFlashlightSpot) {
      flashlightSpot = new THREE.SpotLight(0xfff4d6, 0, 34, 0.48, 0.52, 1.25);
      flashlightSpot.position.set(0, 0, -0.18);
      flashlightSpot.target.position.set(0, 0, -10);
      flashlightPivot.add(flashlightSpot);
      flashlightPivot.add(flashlightSpot.target);

      flashlightFill = new THREE.PointLight(0xfff1cf, 0, 5.2, 1.6);
      flashlightFill.position.set(0, 0, -0.35);
      flashlightPivot.add(flashlightFill);
    }
  }

  const rig: GorillaRig = {
    root,
    bodyPivot,
    headGroup,
    torsoMesh,
    chestMesh,
    shirtGroup,
    badgeMesh,
    betaBadgeMesh,
    adminStickGroup,
    leftShoulderPivot: leftArm.shoulderPivot,
    leftElbowPivot: leftArm.elbowPivot,
    leftHandMesh: leftArm.handMesh,
    rightShoulderPivot: rightArm.shoulderPivot,
    rightElbowPivot: rightArm.elbowPivot,
    rightHandMesh: rightArm.handMesh,
    leftEyeMat,
    rightEyeMat,
    furMat,
    accentMat: furAccentMat,
    skinMat,
    handMat,
    lavaLight,
    wristWatch,
    flashlightPivot,
    flashlightLensMat,
    flashlightBeamMesh,
    flashlightSpot,
    flashlightFill,
  };

  setGorillaAppearance(rig, baseColorHex, false);
  return rig;
}

export function poseGorillaFlashlight(
  rig: GorillaRig,
  on: boolean,
  handWorldPos: THREE.Vector3,
  aimDirWorld: THREE.Vector3,
) {
  if (!rig.flashlightPivot) return;
  rig.root.updateMatrixWorld(true);
  _targetLocal.copy(handWorldPos);
  rig.root.worldToLocal(_targetLocal);
  rig.flashlightPivot.position.copy(_targetLocal);

  rig.root.getWorldQuaternion(_rootInvQuat).invert();
  _localAim.copy(aimDirWorld);
  if (_localAim.lengthSq() < 0.0001) {
    _localAim.set(0, 0, -1);
  } else {
    _localAim.normalize().applyQuaternion(_rootInvQuat).normalize();
  }
  rig.flashlightPivot.quaternion.setFromUnitVectors(_negZ, _localAim);

  if (rig.flashlightLensMat) {
    rig.flashlightLensMat.emissiveIntensity = on ? 2.4 : 0;
  }
  if (rig.flashlightBeamMesh) {
    rig.flashlightBeamMesh.visible = on;
  }
  if (rig.flashlightSpot) {
    rig.flashlightSpot.intensity = on ? 24 : 0;
  }
  if (rig.flashlightFill) {
    rig.flashlightFill.intensity = on ? 1.45 : 0;
  }
}

export function setGorillaCosmetics(
  rig: GorillaRig,
  shirt: StarShirt,
  badge: StarBadge,
  betaBadge = false,
) {
  rig.shirtGroup.visible = shirt === 'beta_tester';
  rig.badgeMesh.visible = badge === 'admin';
  rig.betaBadgeMesh.visible = Boolean(betaBadge);
  rig.adminStickGroup.visible = badge === 'admin';
}

export function updateWristWatch(
  rig: GorillaRig,
  speed: number,
  altitude: number,
  isLava: boolean,
  mode: GameMode,
  loudness = 0,
  tooLoud = false,
  opts?: {
    timeLeftSec?: number;
    nextRoundIn?: number;
    survivorsLeft?: number;
    totalPlayers?: number;
    winnerNames?: string[];
    showWinnerPopup?: boolean;
  },
) {
  if (!rig.wristWatch) return;
  const { ctx, texture } = rig.wristWatch;
  const isTagLike = mode === 'tag' || mode === 'comp_tag';
  const isComp = mode === 'comp_tag';

  // Winner Popup across the wrist watch when someone lives through the timer!
  if (opts?.showWinnerPopup && opts.winnerNames && opts.winnerNames.length > 0) {
    ctx.fillStyle = '#062014';
    ctx.fillRect(0, 0, 256, 144);

    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 5;
    ctx.strokeRect(4, 4, 248, 136);

    ctx.fillStyle = '#fbbf24';
    ctx.font = 'bold 17px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('SURVIVED THE TIMER!', 128, 28);

    ctx.fillStyle = '#6ee7b7';
    ctx.font = 'bold 13px monospace';
    ctx.fillText('WINNERS:', 128, 49);

    const names = opts.winnerNames;
    ctx.fillStyle = '#ffffff';
    if (names.length <= 2) {
      ctx.font = 'bold 20px sans-serif';
      names.forEach((n, idx) => {
        ctx.fillText(n.slice(0, 16), 128, 82 + idx * 30);
      });
    } else {
      ctx.font = 'bold 16px sans-serif';
      const line1 = names.slice(0, 2).join(', ');
      const line2 =
        names.length > 4
          ? `${names.slice(2, 4).join(', ')} +${names.length - 4}`
          : names.slice(2, 4).join(', ');
      ctx.fillText(line1.slice(0, 22), 128, 80);
      if (line2) ctx.fillText(line2.slice(0, 22), 128, 108);
    }

    ctx.textAlign = 'left';
    texture.needsUpdate = true;
    return;
  }

  ctx.fillStyle = tooLoud ? '#3b0909' : isLava ? '#2c1108' : '#0c1512';
  ctx.fillRect(0, 0, 256, 144);

  ctx.strokeStyle = tooLoud
    ? '#ef4444'
    : isLava
      ? '#ff6a1a'
      : isComp
        ? '#f59e0b'
        : isTagLike
          ? '#10b981'
          : '#dc2626';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 136);

  // Top-left: Live Countdown Timer (2:30 Tag / Comp Tag, 3:00 Shadow Hunt) | Top-right: People Left
  const defaultSec = isTagLike ? 150 : 180;
  const timeSec = opts?.timeLeftSec ?? defaultSec;
  const sec = Math.max(0, Math.ceil(timeSec - 1e-6));
  const nextIn = opts?.nextRoundIn ?? 0;
  const tStr = formatRoundTime(timeSec);
  const leftCount = opts?.survivorsLeft ?? 0;

  ctx.textAlign = 'left';
  if (nextIn > 0.05) {
    // Round is over: show the real countdown to the next round instead of a frozen/running timer
    ctx.fillStyle = '#93c5fd';
    ctx.font = 'bold 19px monospace';
    ctx.fillText(`NEXT ${Math.ceil(nextIn - 1e-6)}s`, 14, 30);
  } else {
    ctx.fillStyle = sec <= 15 ? '#fca5a5' : '#fbbf24';
    ctx.font = 'bold 24px monospace';
    ctx.fillText(tStr, 14, 31);
  }

  ctx.fillStyle = leftCount <= 2 ? '#fb923c' : '#6ee7b7';
  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`${leftCount} LEFT`, 242, 29);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#f5f5f4';
  ctx.font = 'bold 25px monospace';
  ctx.fillText(`${speed.toFixed(1)} m/s`, 14, 64);

  ctx.fillStyle = isLava ? '#fb923c' : isComp ? '#fcd34d' : isTagLike ? '#a7f3d0' : '#fca5a5';
  ctx.font = 'bold 14px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(
    isTagLike
      ? isLava
        ? 'LAVA'
        : isComp
          ? 'COMP TAG'
          : 'TAG'
      : isLava
        ? 'MONSTER / OUT'
        : 'SHADOW HUNT',
    242,
    62,
  );

  ctx.textAlign = 'left';
  ctx.fillStyle = '#a8a29e';
  ctx.font = '16px monospace';
  ctx.fillText(`ALT ${altitude.toFixed(1)} m`, 14, 88);

  // Loudness / Noise Meter Bar
  const barX = 14;
  const barY = 104;
  const barW = 228;
  const barH = 22;
  ctx.fillStyle = '#18181b';
  ctx.fillRect(barX, barY, barW, barH);

  const clampedLoud = Math.max(0, Math.min(1, loudness));
  const segs = 12;
  const filled = Math.round(clampedLoud * segs);
  const segW = (barW - 8) / segs;
  for (let i = 0; i < segs; i++) {
    const active = i < filled;
    if (!active) {
      ctx.fillStyle = '#27272a';
    } else if (i >= 8) {
      ctx.fillStyle = '#ef4444';
    } else if (i >= 5) {
      ctx.fillStyle = '#f59e0b';
    } else {
      ctx.fillStyle = '#10b981';
    }
    ctx.fillRect(barX + 4 + i * segW + 1, barY + 3, segW - 2, barH - 6);
  }

  ctx.fillStyle = tooLoud ? '#fecaca' : '#d6d3d1';
  ctx.font = 'bold 14px monospace';
  ctx.textAlign = 'right';
  ctx.fillText(tooLoud ? 'TOO LOUD!' : clampedLoud > 0.2 ? 'NOISE' : 'QUIET', 240, 88);
  ctx.textAlign = 'left';

  texture.needsUpdate = true;
}

export function setGorillaAppearance(
  rig: GorillaRig,
  baseColorHex: number,
  isLava: boolean,
  horrorMonster = false,
) {
  if (isLava && horrorMonster) {
    rig.furMat.color.setHex(0x0b0509);
    rig.furMat.emissive.setHex(0x3a050d);
    rig.furMat.emissiveIntensity = 0.55;

    rig.accentMat.color.setHex(0x16090f);
    rig.accentMat.emissive.setHex(0x4a0610);
    rig.accentMat.emissiveIntensity = 0.5;

    rig.skinMat.color.setHex(0x050204);
    rig.skinMat.emissive.setHex(0x7f1d1d);
    rig.skinMat.emissiveIntensity = 0.45;

    rig.handMat.color.setHex(0x991b1b);
    rig.handMat.emissive.setHex(0xdc2626);
    rig.handMat.emissiveIntensity = 0.95;

    rig.leftEyeMat.color.setHex(0xffd4d4);
    rig.leftEyeMat.emissive.setHex(0xff1e1e);
    rig.leftEyeMat.emissiveIntensity = 2.4;
    rig.rightEyeMat.color.setHex(0xffd4d4);
    rig.rightEyeMat.emissive.setHex(0xff1e1e);
    rig.rightEyeMat.emissiveIntensity = 2.4;

    if (rig.lavaLight) {
      rig.lavaLight.color.setHex(0xdc2626);
      rig.lavaLight.intensity = 1.65;
    }
  } else if (isLava) {
    rig.furMat.color.setHex(0xd9480f);
    rig.furMat.emissive.setHex(0xc93b08);
    rig.furMat.emissiveIntensity = 0.6;

    rig.accentMat.color.setHex(0xb83a0b);
    rig.accentMat.emissive.setHex(0xc93b08);
    rig.accentMat.emissiveIntensity = 0.5;

    rig.skinMat.color.setHex(0x30140a);
    rig.skinMat.emissive.setHex(0x7c2d12);
    rig.skinMat.emissiveIntensity = 0.45;

    rig.handMat.color.setHex(0xff7722);
    rig.handMat.emissive.setHex(0xff5500);
    rig.handMat.emissiveIntensity = 1.05;

    rig.leftEyeMat.color.setHex(0xfff1a8);
    rig.leftEyeMat.emissive.setHex(0xffae00);
    rig.leftEyeMat.emissiveIntensity = 1.8;
    rig.rightEyeMat.color.setHex(0xfff1a8);
    rig.rightEyeMat.emissive.setHex(0xffae00);
    rig.rightEyeMat.emissiveIntensity = 1.8;

    if (rig.lavaLight) {
      rig.lavaLight.color.setHex(0xff6b2c);
      rig.lavaLight.intensity = 2.4;
    }
  } else {
    rig.furMat.color.setHex(baseColorHex);
    rig.furMat.emissive.setHex(0x000000);
    rig.furMat.emissiveIntensity = 0;

    rig.accentMat.color.setHex(baseColorHex);
    rig.accentMat.emissive.setHex(0x000000);
    rig.accentMat.emissiveIntensity = 0;

    rig.skinMat.color.setHex(0x20242c);
    rig.skinMat.emissive.setHex(0x000000);
    rig.skinMat.emissiveIntensity = 0;

    rig.handMat.color.setHex(baseColorHex);
    rig.handMat.emissive.setHex(0x000000);
    rig.handMat.emissiveIntensity = 0;

    rig.leftEyeMat.color.setHex(0xf1f5f9);
    rig.leftEyeMat.emissive.setHex(0x111111);
    rig.leftEyeMat.emissiveIntensity = 0.12;
    rig.rightEyeMat.color.setHex(0xf1f5f9);
    rig.rightEyeMat.emissive.setHex(0x111111);
    rig.rightEyeMat.emissiveIntensity = 0.12;

    if (rig.lavaLight) {
      rig.lavaLight.intensity = 0;
    }
  }
}

export function poseGorillaArmToWorldTarget(
  rig: GorillaRig,
  side: 'left' | 'right',
  handWorldPos: THREE.Vector3,
) {
  if (
    !Number.isFinite(handWorldPos.x) ||
    !Number.isFinite(handWorldPos.y) ||
    !Number.isFinite(handWorldPos.z)
  ) {
    return;
  }

  const shoulder = side === 'left' ? rig.leftShoulderPivot : rig.rightShoulderPivot;
  const elbow = side === 'left' ? rig.leftElbowPivot : rig.rightElbowPivot;
  const sideSign = side === 'left' ? -1 : 1;

  // Segment lengths matching buildArm geometry (upperArm = 0.50m, elbow-to-hand-center = 0.52m)
  const L1 = 0.50;
  const L2 = 0.52;

  rig.root.updateMatrixWorld(true);
  shoulder.getWorldPosition(_shoulderWorld);

  _targetLocal.copy(handWorldPos);
  rig.bodyPivot.worldToLocal(_targetLocal);
  _armVec.copy(_targetLocal).sub(shoulder.position);

  const rawDist = _armVec.length();
  const minDist = 0.08;
  const maxDist = L1 + L2 - 0.004;
  const dist = Math.max(minDist, Math.min(maxDist, rawDist));

  if (rawDist > 0.0001) {
    _armDir.copy(_armVec).divideScalar(rawDist);
  } else {
    _armDir.set(sideSign * 0.3, -0.8, -0.4).normalize();
  }

  // Pole direction keeps elbow flaring naturally outward, back (+Z), and slightly downward
  _poleVec.set(sideSign * 0.72, -0.38, 0.78).normalize();
  _perpPole.copy(_poleVec).addScaledVector(_armDir, -_poleVec.dot(_armDir));
  if (_perpPole.lengthSq() < 0.0004) {
    _perpPole.set(sideSign, 0, 0.35).addScaledVector(_armDir, -_armDir.x * sideSign - _armDir.z * 0.35);
  }
  _perpPole.normalize();

  // Law of cosines: bend upper arm out toward the elbow pole so pulling hand close folds whole arm naturally
  const cosAlpha = THREE.MathUtils.clamp(
    (L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist),
    -1,
    1,
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  _upperDir.copy(_armDir).multiplyScalar(cosAlpha).addScaledVector(_perpPole, sinAlpha).normalize();

  // Orient shoulderPivot so its -Y axis points along _upperDir and its plane stays aligned with _perpPole
  _ikBasisY.copy(_upperDir).negate();
  _ikBasisX.crossVectors(_perpPole, _ikBasisY);
  if (_ikBasisX.lengthSq() < 0.0001) {
    _ikBasisX.set(1, 0, 0);
  } else {
    _ikBasisX.normalize();
  }
  _ikBasisZ.crossVectors(_ikBasisX, _ikBasisY).normalize();
  _ikRotMat.makeBasis(_ikBasisX, _ikBasisY, _ikBasisZ);
  _shoulderQuat.setFromRotationMatrix(_ikRotMat);
  shoulder.quaternion.copy(_shoulderQuat);

  // Solve elbow position in bodyPivot space, then aim forearm from elbow straight to hand target
  _elbowLocal.copy(shoulder.position).addScaledVector(_upperDir, L1);
  _forearmDir.copy(_targetLocal).sub(_elbowLocal);
  if (_forearmDir.lengthSq() < 0.0001) {
    _forearmDir.copy(_upperDir);
  } else {
    _forearmDir.normalize();
  }

  _shoulderInvQuat.copy(_shoulderQuat).invert();
  _localForearmDir.copy(_forearmDir).applyQuaternion(_shoulderInvQuat).normalize();
  elbow.quaternion.setFromUnitVectors(_downAxis, _localForearmDir);
}
