import * as THREE from 'three';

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
  leftShoulderPivot: THREE.Group;
  leftElbowPivot: THREE.Group;
  leftHandMesh: THREE.Mesh;
  rightShoulderPivot: THREE.Group;
  rightElbowPivot: THREE.Group;
  rightHandMesh: THREE.Mesh;
  leftEyeMat: THREE.MeshStandardMaterial;
  rightEyeMat: THREE.MeshStandardMaterial;
  furMat: THREE.MeshStandardMaterial;
  skinMat: THREE.MeshStandardMaterial;
  handMat: THREE.MeshStandardMaterial;
  lavaLight: THREE.PointLight | null;
  wristWatch: WristWatchDisplay | null;
}

const _shoulderWorld = new THREE.Vector3();
const _targetLocal = new THREE.Vector3();
const _armDir = new THREE.Vector3();
const _quat = new THREE.Quaternion();

export function createGorillaRig(
  baseColorHex: number,
  options: {
    withPointLight?: boolean;
    hideHead?: boolean;
    withWristWatch?: boolean;
    furTexture?: THREE.Texture;
  } = {},
): GorillaRig {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const furMat = new THREE.MeshStandardMaterial({
    color: baseColorHex,
    map: options.furTexture ?? null,
    roughness: 0.85,
    metalness: 0.04,
    flatShading: true,
  });

  const skinMat = new THREE.MeshStandardMaterial({
    color: 0x25282e,
    roughness: 0.65,
    metalness: 0.08,
    flatShading: true,
  });

  const handMat = new THREE.MeshStandardMaterial({
    color: baseColorHex,
    map: options.furTexture ?? null,
    roughness: 0.78,
    metalness: 0.05,
    flatShading: true,
  });

  const leftEyeMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    emissive: 0x111111,
    roughness: 0.25,
    metalness: 0.1,
  });
  const rightEyeMat = leftEyeMat.clone();

  // 1. Primary silhouette: Faceted low-poly Gorilla torso (tapered rounded-bottom ape body, no legs!)
  const torsoGeo = new THREE.CylinderGeometry(0.31, 0.23, 0.68, 8, 2);
  const torsoMesh = new THREE.Mesh(torsoGeo, furMat);
  torsoMesh.position.set(0, 0.06, 0);
  torsoMesh.scale.set(1.16, 1.0, 0.92);
  torsoMesh.rotation.x = 0.14;
  torsoMesh.castShadow = true;
  torsoMesh.receiveShadow = true;
  bodyPivot.add(torsoMesh);

  // Rounded base cap for clean floating ape silhouette
  const pelvisCap = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), furMat);
  pelvisCap.position.set(0, -0.22, 0.02);
  pelvisCap.scale.set(1.1, 0.72, 0.9);
  pelvisCap.castShadow = true;
  torsoMesh.add(pelvisCap);

  // Subtle sternum/pec fur accent
  const chestGeo = new THREE.DodecahedronGeometry(0.22, 0);
  const chestMesh = new THREE.Mesh(chestGeo, furMat);
  chestMesh.position.set(0, 0.14, -0.11);
  chestMesh.scale.set(1.18, 0.86, 0.65);
  chestMesh.castShadow = true;
  bodyPivot.add(chestMesh);

  // 2. Faceted Low-Poly Head (NO VR headset — clean sculpted face, brow, snout & ears)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.5, -0.05);
  if (options.hideHead) {
    headGroup.visible = false;
  }
  bodyPivot.add(headGroup);

  const cranium = new THREE.Mesh(new THREE.DodecahedronGeometry(0.215, 0), furMat);
  cranium.scale.set(0.96, 1.08, 1.02);
  cranium.castShadow = true;
  headGroup.add(cranium);

  // Dark sculpted face mask + brow ridge
  const faceMask = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.18, 0.12), skinMat);
  faceMask.position.set(0, -0.01, -0.145);
  headGroup.add(faceMask);

  const brow = new THREE.Mesh(new THREE.BoxGeometry(0.29, 0.065, 0.14), skinMat);
  brow.position.set(0, 0.075, -0.15);
  brow.castShadow = true;
  headGroup.add(brow);

  // Sculpted Gorilla muzzle & jaw
  const snout = new THREE.Mesh(new THREE.DodecahedronGeometry(0.115, 0), skinMat);
  snout.position.set(0, -0.07, -0.185);
  snout.scale.set(1.08, 0.78, 0.82);
  headGroup.add(snout);

  // Nose nostrils ridge
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.04, 0.05), skinMat);
  nose.position.set(0, -0.02, -0.235);
  headGroup.add(nose);

  // Ears
  const earGeo = new THREE.DodecahedronGeometry(0.055, 0);
  const leftEar = new THREE.Mesh(earGeo, skinMat);
  leftEar.position.set(-0.2, 0.02, 0.01);
  leftEar.scale.set(0.45, 0.9, 0.8);
  headGroup.add(leftEar);

  const rightEar = new THREE.Mesh(earGeo, skinMat);
  rightEar.position.set(0.2, 0.02, 0.01);
  rightEar.scale.set(0.45, 0.9, 0.8);
  headGroup.add(rightEar);

  // Expressive Eyes
  const eyeGeo = new THREE.BoxGeometry(0.052, 0.04, 0.03);
  const leftEye = new THREE.Mesh(eyeGeo, leftEyeMat);
  leftEye.position.set(-0.068, 0.025, -0.205);
  headGroup.add(leftEye);

  const rightEye = new THREE.Mesh(eyeGeo, rightEyeMat);
  rightEye.position.set(0.068, 0.025, -0.205);
  headGroup.add(rightEye);

  const pupilMat = new THREE.MeshStandardMaterial({ color: 0x0b0d11, roughness: 0.2 });
  const pupilGeo = new THREE.BoxGeometry(0.026, 0.028, 0.02);
  const leftPupil = new THREE.Mesh(pupilGeo, pupilMat);
  leftPupil.position.set(0, 0, -0.014);
  leftEye.add(leftPupil);
  const rightPupil = new THREE.Mesh(pupilGeo, pupilMat);
  rightPupil.position.set(0, 0, -0.014);
  rightEye.add(rightPupil);

  // 3 & 4. Faceted Low-Poly Arms & Splayed-Finger Knuckle Hands
  const buildArm = (side: -1 | 1) => {
    const shoulderPivot = new THREE.Group();
    shoulderPivot.position.set(side * 0.35, 0.26, -0.02);
    bodyPivot.add(shoulderPivot);

    const shoulderCap = new THREE.Mesh(new THREE.DodecahedronGeometry(0.115, 0), furMat);
    shoulderCap.castShadow = true;
    shoulderPivot.add(shoulderCap);

    const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.088, 0.44, 7), furMat);
    upperArm.position.set(0, -0.22, 0);
    upperArm.castShadow = true;
    shoulderPivot.add(upperArm);

    const elbowPivot = new THREE.Group();
    elbowPivot.position.set(0, -0.44, 0);
    shoulderPivot.add(elbowPivot);

    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.076, 0.44, 7), furMat);
    forearm.position.set(0, -0.22, 0);
    forearm.castShadow = true;
    elbowPivot.add(forearm);

    const handMesh = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.125, 0.15), handMat);
    handMesh.position.set(0, -0.46, -0.02);
    handMesh.castShadow = true;
    elbowPivot.add(handMesh);

    // 3 articulated low-poly fingers + thumb (matching the splayed hands in the reference!)
    const fingerGeo = new THREE.BoxGeometry(0.032, 0.105, 0.036);
    for (let f = -1; f <= 1; f++) {
      const finger = new THREE.Mesh(fingerGeo, skinMat);
      finger.position.set(f * 0.044, -0.535, -0.045);
      finger.rotation.x = 0.28;
      finger.castShadow = true;
      elbowPivot.add(finger);
    }

    const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.085, 0.036), skinMat);
    thumb.position.set(-side * 0.085, -0.47, -0.05);
    thumb.rotation.z = side * 0.65;
    elbowPivot.add(thumb);

    return { shoulderPivot, elbowPivot, handMesh };
  };

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);

  let lavaLight: THREE.PointLight | null = null;
  if (options.withPointLight) {
    lavaLight = new THREE.PointLight(0xff6a1a, 0, 7, 2);
    lavaLight.position.set(0, 0.3, -0.2);
    bodyPivot.add(lavaLight);
  }

  let wristWatch: WristWatchDisplay | null = null;
  if (options.withWristWatch) {
    const watchCanvas = document.createElement('canvas');
    watchCanvas.width = 256;
    watchCanvas.height = 128;
    const watchCtx = watchCanvas.getContext('2d')!;
    const watchTex = new THREE.CanvasTexture(watchCanvas);
    watchTex.colorSpace = THREE.SRGBColorSpace;

    const bezelMat = new THREE.MeshStandardMaterial({
      color: 0x1e2521,
      roughness: 0.4,
      metalness: 0.65,
    });
    const watchBody = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.065, 0.028), bezelMat);
    watchBody.position.set(0, -0.35, 0.072);
    watchBody.rotation.x = -0.35;
    leftArm.elbowPivot.add(watchBody);

    const screenMat = new THREE.MeshBasicMaterial({ map: watchTex });
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.095, 0.052), screenMat);
    screen.position.set(0, 0, 0.015);
    watchBody.add(screen);

    wristWatch = { canvas: watchCanvas, ctx: watchCtx, texture: watchTex };
  }

  const rig: GorillaRig = {
    root,
    bodyPivot,
    headGroup,
    torsoMesh,
    chestMesh,
    leftShoulderPivot: leftArm.shoulderPivot,
    leftElbowPivot: leftArm.elbowPivot,
    leftHandMesh: leftArm.handMesh,
    rightShoulderPivot: rightArm.shoulderPivot,
    rightElbowPivot: rightArm.elbowPivot,
    rightHandMesh: rightArm.handMesh,
    leftEyeMat,
    rightEyeMat,
    furMat,
    skinMat,
    handMat,
    lavaLight,
    wristWatch,
  };

  setGorillaAppearance(rig, baseColorHex, false);
  return rig;
}

export function updateWristWatch(
  rig: GorillaRig,
  speed: number,
  altitude: number,
  isLava: boolean,
  modeLabel: string,
) {
  if (!rig.wristWatch) return;
  const { ctx, texture } = rig.wristWatch;
  ctx.fillStyle = isLava ? '#2c1108' : '#0f1914';
  ctx.fillRect(0, 0, 256, 128);

  ctx.strokeStyle = isLava ? '#ff6a1a' : '#f59e0b';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 120);

  ctx.fillStyle = isLava ? '#fb923c' : '#fbbf24';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText(isLava ? 'LAVA STAR' : modeLabel.toUpperCase(), 16, 34);

  ctx.fillStyle = '#f5f5f4';
  ctx.font = 'bold 34px monospace';
  ctx.fillText(`${speed.toFixed(1)} m/s`, 16, 78);

  ctx.fillStyle = '#a8a29e';
  ctx.font = '20px monospace';
  ctx.fillText(`ALT ${altitude.toFixed(1)} m`, 16, 108);

  texture.needsUpdate = true;
}

export function setGorillaAppearance(rig: GorillaRig, baseColorHex: number, isLava: boolean) {
  if (isLava) {
    rig.furMat.color.setHex(0xd9480f);
    rig.furMat.emissive.setHex(0xc93b08);
    rig.furMat.emissiveIntensity = 0.6;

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
      rig.lavaLight.intensity = 2.4;
    }
  } else {
    rig.furMat.color.setHex(baseColorHex);
    rig.furMat.emissive.setHex(0x000000);
    rig.furMat.emissiveIntensity = 0;

    rig.skinMat.color.setHex(0x25282e);
    rig.skinMat.emissive.setHex(0x000000);
    rig.skinMat.emissiveIntensity = 0;

    rig.handMat.color.setHex(baseColorHex);
    rig.handMat.emissive.setHex(0x000000);
    rig.handMat.emissiveIntensity = 0;

    rig.leftEyeMat.color.setHex(0xe2e8f0);
    rig.leftEyeMat.emissive.setHex(0x111111);
    rig.leftEyeMat.emissiveIntensity = 0.1;
    rig.rightEyeMat.color.setHex(0xe2e8f0);
    rig.rightEyeMat.emissive.setHex(0x111111);
    rig.rightEyeMat.emissiveIntensity = 0.1;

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
  const shoulder = side === 'left' ? rig.leftShoulderPivot : rig.rightShoulderPivot;
  const elbow = side === 'left' ? rig.leftElbowPivot : rig.rightElbowPivot;

  rig.root.updateMatrixWorld(true);
  shoulder.getWorldPosition(_shoulderWorld);

  _targetLocal.copy(handWorldPos);
  rig.bodyPivot.worldToLocal(_targetLocal);
  _armDir.copy(_targetLocal).sub(shoulder.position);
  const dist = Math.max(0.18, Math.min(0.88, _armDir.length()));
  _armDir.normalize();

  _quat.setFromUnitVectors(new THREE.Vector3(0, -1, 0), _armDir);
  shoulder.quaternion.copy(_quat);

  const reachRatio = Math.max(0.25, Math.min(1, dist / 0.88));
  const bend = (1 - reachRatio) * 1.15;
  elbow.rotation.set(-bend, 0, 0);
}
