import * as THREE from 'three';
import {
  createGorillaRig,
  GorillaRig,
  poseGorillaArmToWorldTarget,
  poseGorillaFlashlight,
  setGorillaAppearance,
  setGorillaCosmetics,
} from './gorillaRig';
import { GameMode, RemotePlayerSnapshot, StarBadge, StarShirt } from './types';
import { CanopyWorld } from './world';

export interface ShadowMonsterVisionCtx {
  active: boolean;
  eyePos: THREE.Vector3;
  world: CanopyWorld;
}

interface RemoteStarAvatar {
  id: string;
  name: string;
  colorHex: number;
  isLava: boolean;
  caught: boolean;
  horrorMode: boolean;
  micEnabled: boolean;
  speaking: boolean;
  loudness: number;
  noiseRevealTimer: number;
  localSpeaking: boolean;
  shirt: StarShirt;
  badge: StarBadge;
  betaBadge: boolean;
  rig: GorillaRig;
  labelSprite: THREE.Sprite;
  labelCanvas: HTMLCanvasElement;
  labelCtx: CanvasRenderingContext2D;
  labelTex: THREE.CanvasTexture;
  noiseBeaconGroup: THREE.Group;
  noiseBeaconCore: THREE.Mesh;
  noiseBeaconRing: THREE.Mesh;
  noiseBeaconSprite: THREE.Sprite;
  noiseBeaconTex: THREE.CanvasTexture;
  lightBeaconGroup: THREE.Group;
  lightBeaconSprite: THREE.Sprite;
  lightBeaconTex: THREE.CanvasTexture;
  currentPos: THREE.Vector3;
  targetPos: THREE.Vector3;
  currentYaw: number;
  targetYaw: number;
  currentPitch: number;
  targetPitch: number;
  currentRoll: number;
  targetRoll: number;
  currentLeftHand: THREE.Vector3;
  targetLeftHand: THREE.Vector3;
  currentRightHand: THREE.Vector3;
  targetRightHand: THREE.Vector3;
  currentRightDir: THREE.Vector3;
  targetRightDir: THREE.Vector3;
  flashlightOn: boolean;
}

const _sightOrigin = new THREE.Vector3();
const _sightTarget = new THREE.Vector3();
const _sightDir = new THREE.Vector3();
const _sightHitPt = new THREE.Vector3();
const _sightHitNorm = new THREE.Vector3();

function buildBeaconTextTexture(text: string, fg: string, bg: string, border: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(8, 10, 240, 44);
  ctx.strokeStyle = border;
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 10, 240, 44);
  ctx.fillStyle = fg;
  ctx.font = 'bold 24px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class RemotePlayerManager {
  private scene: THREE.Scene;
  private furTexture?: THREE.Texture;
  private avatars = new Map<string, RemoteStarAvatar>();
  private activeMode: GameMode = 'tag';

  constructor(scene: THREE.Scene, furTexture?: THREE.Texture) {
    this.scene = scene;
    this.furTexture = furTexture;
  }

  public setMode(mode: GameMode) {
    if (this.activeMode === mode) return;
    this.activeMode = mode;
    const isHorror = mode === 'shadow_hunt';
    for (const avatar of this.avatars.values()) {
      avatar.horrorMode = isHorror;
      setGorillaAppearance(avatar.rig, avatar.colorHex, avatar.isLava, isHorror);
      this.drawLabel(avatar);
    }
  }

  public getCount(): number {
    return this.avatars.size;
  }

  public getAvatars(): IterableIterator<RemoteStarAvatar> {
    return this.avatars.values();
  }

  public getAvatarPosition(id: string): THREE.Vector3 | null {
    return this.avatars.get(id)?.currentPos ?? null;
  }

  public raycastTarget(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist = 28,
  ): { id: string; name: string; dist: number } | null {
    let best: { id: string; name: string; dist: number } | null = null;
    let bestProj = maxDist;
    const hitRadiusSq = 0.72 * 0.72;
    for (const avatar of this.avatars.values()) {
      const dx = avatar.currentPos.x - origin.x;
      const dy = avatar.currentPos.y + 0.25 - origin.y;
      const dz = avatar.currentPos.z - origin.z;
      const proj = dx * dir.x + dy * dir.y + dz * dir.z;
      if (proj < 0.4 || proj > bestProj) continue;
      const px = origin.x + dir.x * proj - avatar.currentPos.x;
      const py = origin.y + dir.y * proj - (avatar.currentPos.y + 0.25);
      const pz = origin.z + dir.z * proj - avatar.currentPos.z;
      if (px * px + py * py + pz * pz <= hitRadiusSq) {
        bestProj = proj;
        best = { id: avatar.id, name: avatar.name, dist: proj };
      }
    }
    return best;
  }

  public setLocalSpeaking(speakingMap: Map<string, boolean>) {
    for (const avatar of this.avatars.values()) {
      const next = Boolean(speakingMap.get(avatar.id));
      if (next !== avatar.localSpeaking) {
        avatar.localSpeaking = next;
        this.drawLabel(avatar);
      }
    }
  }

  public addOrUpdate(snapshot: RemotePlayerSnapshot) {
    const nextShirt: StarShirt = snapshot.shirt === 'beta_tester' ? 'beta_tester' : null;
    const nextBadge: StarBadge = snapshot.badge === 'admin' ? 'admin' : null;
    const nextBetaBadge = Boolean(snapshot.betaBadge);
    const nextCaught = Boolean(snapshot.caught);
    const nextLoudness = typeof snapshot.loudness === 'number' ? snapshot.loudness : 0;
    const isHorror = this.activeMode === 'shadow_hunt';

    let avatar = this.avatars.get(snapshot.id);
    if (!avatar) {
      const rig = createGorillaRig(snapshot.colorHex, {
        withPointLight: false,
        withFlashlight: true,
        furTexture: this.furTexture,
      });
      rig.root.position.set(snapshot.pos.x, snapshot.pos.y, snapshot.pos.z);
      this.scene.add(rig.root);

      const labelCanvas = document.createElement('canvas');
      labelCanvas.width = 256;
      labelCanvas.height = 64;
      const labelCtx = labelCanvas.getContext('2d')!;
      const labelTex = new THREE.CanvasTexture(labelCanvas);
      labelTex.colorSpace = THREE.SRGBColorSpace;
      const spriteMat = new THREE.SpriteMaterial({
        map: labelTex,
        transparent: true,
        depthTest: true,
      });
      const labelSprite = new THREE.Sprite(spriteMat);
      labelSprite.position.set(0, 1.38, 0);
      labelSprite.scale.set(1.65, 0.42, 1);
      rig.root.add(labelSprite);

      // Through-wall Noise Reveal Beacon (Monster sees loud survivors through walls)
      const noiseBeaconGroup = new THREE.Group();
      noiseBeaconGroup.visible = false;
      const noiseBeaconCore = new THREE.Mesh(
        new THREE.SphereGeometry(0.42, 14, 10),
        new THREE.MeshBasicMaterial({
          color: 0xff2222,
          transparent: true,
          opacity: 0.72,
          depthTest: false,
          depthWrite: false,
          fog: false,
        }),
      );
      noiseBeaconCore.renderOrder = 998;
      noiseBeaconGroup.add(noiseBeaconCore);

      const noiseBeaconRing = new THREE.Mesh(
        new THREE.RingGeometry(0.55, 0.74, 24),
        new THREE.MeshBasicMaterial({
          color: 0xff6b6b,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.85,
          depthTest: false,
          depthWrite: false,
          fog: false,
        }),
      );
      noiseBeaconRing.rotation.x = -Math.PI * 0.5;
      noiseBeaconRing.renderOrder = 998;
      noiseBeaconGroup.add(noiseBeaconRing);

      const noiseBeaconTex = buildBeaconTextTexture(
        'NOISE DETECTED',
        '#fee2e2',
        'rgba(127, 29, 29, 0.9)',
        '#ef4444',
      );
      const noiseBeaconSprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: noiseBeaconTex,
          transparent: true,
          depthTest: false,
          depthWrite: false,
          fog: false,
        }),
      );
      noiseBeaconSprite.position.set(0, 1.1, 0);
      noiseBeaconSprite.scale.set(1.9, 0.48, 1);
      noiseBeaconSprite.renderOrder = 999;
      noiseBeaconGroup.add(noiseBeaconSprite);
      this.scene.add(noiseBeaconGroup);

      // Flashlight Reveal Beacon (Monster sees survivors whose light is ON beyond 5m fog)
      const lightBeaconGroup = new THREE.Group();
      lightBeaconGroup.visible = false;
      const lightCore = new THREE.Mesh(
        new THREE.SphereGeometry(0.58, 14, 10),
        new THREE.MeshBasicMaterial({
          color: 0xfef3c7,
          transparent: true,
          opacity: 0.52,
          depthWrite: false,
          fog: false,
        }),
      );
      lightCore.renderOrder = 950;
      lightBeaconGroup.add(lightCore);

      const lightBeaconTex = buildBeaconTextTexture(
        'LIGHT VISIBLE',
        '#fef9c3',
        'rgba(113, 63, 18, 0.86)',
        '#facc15',
      );
      const lightBeaconSprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: lightBeaconTex,
          transparent: true,
          depthWrite: false,
          fog: false,
        }),
      );
      lightBeaconSprite.position.set(0, 1.15, 0);
      lightBeaconSprite.scale.set(1.75, 0.44, 1);
      lightBeaconSprite.renderOrder = 951;
      lightBeaconGroup.add(lightBeaconSprite);
      this.scene.add(lightBeaconGroup);

      avatar = {
        id: snapshot.id,
        name: snapshot.name,
        colorHex: snapshot.colorHex,
        isLava: snapshot.isLava,
        caught: nextCaught,
        horrorMode: isHorror,
        micEnabled: Boolean(snapshot.micEnabled),
        speaking: Boolean(snapshot.speaking),
        loudness: nextLoudness,
        noiseRevealTimer: nextLoudness >= 0.3 ? 1.8 : 0,
        localSpeaking: false,
        shirt: nextShirt,
        badge: nextBadge,
        betaBadge: nextBetaBadge,
        rig,
        labelSprite,
        labelCanvas,
        labelCtx,
        labelTex,
        noiseBeaconGroup,
        noiseBeaconCore,
        noiseBeaconRing,
        noiseBeaconSprite,
        noiseBeaconTex,
        lightBeaconGroup,
        lightBeaconSprite,
        lightBeaconTex,
        currentPos: new THREE.Vector3(snapshot.pos.x, snapshot.pos.y, snapshot.pos.z),
        targetPos: new THREE.Vector3(snapshot.pos.x, snapshot.pos.y, snapshot.pos.z),
        currentYaw: snapshot.yaw,
        targetYaw: snapshot.yaw,
        currentPitch: snapshot.headPitch ?? 0,
        targetPitch: snapshot.headPitch ?? 0,
        currentRoll: snapshot.headRoll ?? 0,
        targetRoll: snapshot.headRoll ?? 0,
        currentLeftHand: new THREE.Vector3(
          snapshot.leftHand.x,
          snapshot.leftHand.y,
          snapshot.leftHand.z,
        ),
        targetLeftHand: new THREE.Vector3(
          snapshot.leftHand.x,
          snapshot.leftHand.y,
          snapshot.leftHand.z,
        ),
        currentRightHand: new THREE.Vector3(
          snapshot.rightHand.x,
          snapshot.rightHand.y,
          snapshot.rightHand.z,
        ),
        targetRightHand: new THREE.Vector3(
          snapshot.rightHand.x,
          snapshot.rightHand.y,
          snapshot.rightHand.z,
        ),
        currentRightDir: new THREE.Vector3(
          snapshot.rightHandDir?.x ?? 0,
          snapshot.rightHandDir?.y ?? 0,
          snapshot.rightHandDir?.z ?? -1,
        ).normalize(),
        targetRightDir: new THREE.Vector3(
          snapshot.rightHandDir?.x ?? 0,
          snapshot.rightHandDir?.y ?? 0,
          snapshot.rightHandDir?.z ?? -1,
        ).normalize(),
        flashlightOn: Boolean(snapshot.flashlightOn),
      };

      this.drawLabel(avatar);
      setGorillaAppearance(avatar.rig, avatar.colorHex, avatar.isLava, isHorror);
      setGorillaCosmetics(avatar.rig, avatar.shirt, avatar.badge, avatar.betaBadge);
      this.avatars.set(snapshot.id, avatar);
      return;
    }

    const appearanceChanged =
      avatar.colorHex !== snapshot.colorHex ||
      avatar.isLava !== snapshot.isLava ||
      avatar.horrorMode !== isHorror;
    const cosmeticsChanged =
      avatar.shirt !== nextShirt || avatar.badge !== nextBadge || avatar.betaBadge !== nextBetaBadge;
    const nextMic = Boolean(snapshot.micEnabled);
    const nextSpeaking = Boolean(snapshot.speaking);
    const labelChanged =
      avatar.name !== snapshot.name ||
      avatar.isLava !== snapshot.isLava ||
      avatar.caught !== nextCaught ||
      avatar.horrorMode !== isHorror ||
      avatar.micEnabled !== nextMic ||
      avatar.speaking !== nextSpeaking ||
      avatar.badge !== nextBadge ||
      avatar.betaBadge !== nextBetaBadge;

    avatar.name = snapshot.name;
    avatar.colorHex = snapshot.colorHex;
    avatar.isLava = snapshot.isLava;
    avatar.caught = nextCaught;
    avatar.horrorMode = isHorror;
    avatar.micEnabled = nextMic;
    avatar.speaking = nextSpeaking;
    avatar.loudness = nextLoudness;
    if (nextLoudness >= 0.3 && !nextCaught) {
      avatar.noiseRevealTimer = 2.0;
    }
    avatar.shirt = nextShirt;
    avatar.badge = nextBadge;
    avatar.betaBadge = nextBetaBadge;
    avatar.targetPos.set(snapshot.pos.x, snapshot.pos.y, snapshot.pos.z);
    avatar.targetYaw = snapshot.yaw;
    avatar.targetPitch = snapshot.headPitch ?? 0;
    avatar.targetRoll = snapshot.headRoll ?? 0;
    avatar.targetLeftHand.set(snapshot.leftHand.x, snapshot.leftHand.y, snapshot.leftHand.z);
    avatar.targetRightHand.set(snapshot.rightHand.x, snapshot.rightHand.y, snapshot.rightHand.z);
    if (snapshot.rightHandDir) {
      avatar.targetRightDir.set(
        snapshot.rightHandDir.x,
        snapshot.rightHandDir.y,
        snapshot.rightHandDir.z,
      );
      if (avatar.targetRightDir.lengthSq() > 0.0001) {
        avatar.targetRightDir.normalize();
      }
    }
    avatar.flashlightOn = Boolean(snapshot.flashlightOn);

    if (appearanceChanged) {
      setGorillaAppearance(avatar.rig, avatar.colorHex, avatar.isLava, isHorror);
    }
    if (cosmeticsChanged) {
      setGorillaCosmetics(avatar.rig, avatar.shirt, avatar.badge, avatar.betaBadge);
    }
    if (labelChanged) {
      this.drawLabel(avatar);
    }
  }

  private drawLabel(avatar: RemoteStarAvatar) {
    const ctx = avatar.labelCtx;
    ctx.clearRect(0, 0, 256, 64);

    const isTalking = avatar.localSpeaking || avatar.speaking;
    ctx.fillStyle = avatar.isLava
      ? avatar.horrorMode
        ? 'rgba(127, 29, 29, 0.92)'
        : 'rgba(154, 52, 18, 0.88)'
      : avatar.caught
        ? 'rgba(63, 63, 70, 0.85)'
        : 'rgba(17, 24, 39, 0.82)';
    ctx.fillRect(10, 12, 236, 40);
    ctx.strokeStyle =
      avatar.badge === 'admin'
        ? '#ffffff'
        : avatar.betaBadge
          ? '#ef4444'
          : isTalking
            ? '#34d399'
            : avatar.isLava
              ? avatar.horrorMode
                ? '#ef4444'
                : '#fb923c'
              : 'rgba(255,255,255,0.28)';
    ctx.lineWidth = isTalking || avatar.badge === 'admin' || avatar.betaBadge ? 3 : 2;
    ctx.strokeRect(10, 12, 236, 40);

    ctx.fillStyle = isTalking ? '#a7f3d0' : avatar.isLava ? '#ffedd5' : '#f8fafc';
    ctx.font = 'bold 19px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const adminTag = avatar.badge === 'admin' ? '[AdMiN] ' : '';
    const betaTag = avatar.betaBadge ? '[BETA] ' : '';
    const prefix = isTalking ? '((o)) ' : avatar.micEnabled ? 'MIC · ' : '';
    const suffix = avatar.isLava
      ? avatar.horrorMode
        ? ' · MONSTER'
        : ' · LAVA'
      : avatar.caught
        ? ' · CAUGHT'
        : '';
    ctx.fillText(`${adminTag}${betaTag}${prefix}${avatar.name}${suffix}`, 128, 33);
    avatar.labelTex.needsUpdate = true;
  }

  public syncList(players: RemotePlayerSnapshot[], selfId: string | null) {
    const activeIds = new Set<string>();
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.id === selfId) continue;
      activeIds.add(p.id);
      this.addOrUpdate(p);
    }

    for (const id of this.avatars.keys()) {
      if (!activeIds.has(id)) {
        this.remove(id);
      }
    }
  }

  public remove(id: string) {
    const avatar = this.avatars.get(id);
    if (!avatar) return;
    this.scene.remove(avatar.rig.root);
    this.scene.remove(avatar.noiseBeaconGroup);
    this.scene.remove(avatar.lightBeaconGroup);
    avatar.labelTex.dispose();
    (avatar.labelSprite.material as THREE.SpriteMaterial).dispose();
    avatar.noiseBeaconTex.dispose();
    avatar.noiseBeaconCore.geometry.dispose();
    (avatar.noiseBeaconCore.material as THREE.Material).dispose();
    avatar.noiseBeaconRing.geometry.dispose();
    (avatar.noiseBeaconRing.material as THREE.Material).dispose();
    (avatar.noiseBeaconSprite.material as THREE.SpriteMaterial).dispose();
    avatar.lightBeaconTex.dispose();
    avatar.lightBeaconGroup.children.forEach((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    });
    (avatar.lightBeaconSprite.material as THREE.SpriteMaterial).dispose();
    this.avatars.delete(id);
  }

  public clearAll() {
    for (const id of Array.from(this.avatars.keys())) {
      this.remove(id);
    }
  }

  public update(dt: number, shadowMonsterVision?: ShadowMonsterVisionCtx) {
    const alpha = 1 - Math.exp(-22 * Math.min(dt, 0.05));
    const nowSec = performance.now() * 0.001;

    for (const avatar of this.avatars.values()) {
      avatar.currentPos.lerp(avatar.targetPos, alpha);

      let diff = avatar.targetYaw - avatar.currentYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      avatar.currentYaw += diff * alpha;

      avatar.currentPitch += (avatar.targetPitch - avatar.currentPitch) * alpha;
      avatar.currentRoll += (avatar.targetRoll - avatar.currentRoll) * alpha;

      avatar.currentLeftHand.lerp(avatar.targetLeftHand, alpha);
      avatar.currentRightHand.lerp(avatar.targetRightHand, alpha);
      avatar.currentRightDir.lerp(avatar.targetRightDir, alpha);
      if (avatar.currentRightDir.lengthSq() > 0.0001) {
        avatar.currentRightDir.normalize();
      }

      if (avatar.noiseRevealTimer > 0) {
        avatar.noiseRevealTimer = Math.max(0, avatar.noiseRevealTimer - dt);
      }

      const torsoLeanX = THREE.MathUtils.clamp(avatar.currentPitch * 0.12, -0.14, 0.12);
      avatar.rig.root.position.copy(avatar.currentPos);
      avatar.rig.root.rotation.set(0, avatar.currentYaw, 0);
      avatar.rig.bodyPivot.rotation.x = torsoLeanX;
      avatar.rig.headGroup.rotation.set(
        avatar.currentPitch - torsoLeanX,
        0,
        avatar.currentRoll,
      );
      poseGorillaArmToWorldTarget(avatar.rig, 'left', avatar.currentLeftHand);
      poseGorillaArmToWorldTarget(avatar.rig, 'right', avatar.currentRightHand);
      poseGorillaFlashlight(
        avatar.rig,
        avatar.flashlightOn,
        avatar.currentRightHand,
        avatar.currentRightDir,
      );

      // Apply Shadow Hunt Monster vision limits & wall/light reveals
      if (shadowMonsterVision?.active && !avatar.isLava) {
        _sightOrigin.copy(shadowMonsterVision.eyePos);
        _sightTarget.set(avatar.currentPos.x, avatar.currentPos.y + 0.25, avatar.currentPos.z);
        _sightDir.copy(_sightTarget).sub(_sightOrigin);
        const dist = _sightDir.length();

        let hasSight = true;
        if (dist > 0.5) {
          _sightDir.divideScalar(dist);
          const ray = shadowMonsterVision.world.raycastAimSurface(
            _sightOrigin,
            _sightDir,
            dist,
            _sightHitPt,
            _sightHitNorm,
          );
          if (ray.hit && ray.distance < dist - 0.65) {
            hasSight = false;
          }
        }

        const within5m = dist <= 5.0 && hasSight;
        const canSeeByLight = !avatar.caught && avatar.flashlightOn && hasSight;
        const canSeeByNoise = !avatar.caught && avatar.noiseRevealTimer > 0;

        avatar.rig.root.visible = within5m || canSeeByLight;

        avatar.noiseBeaconGroup.visible = canSeeByNoise;
        if (canSeeByNoise) {
          avatar.noiseBeaconGroup.position.set(
            avatar.currentPos.x,
            avatar.currentPos.y + 0.15,
            avatar.currentPos.z,
          );
          const pulse = 0.88 + Math.sin(nowSec * 12) * 0.2;
          avatar.noiseBeaconCore.scale.setScalar(pulse);
          avatar.noiseBeaconRing.scale.setScalar(0.9 + Math.sin(nowSec * 9) * 0.25);
        }

        avatar.lightBeaconGroup.visible = canSeeByLight && dist > 4.2;
        if (avatar.lightBeaconGroup.visible) {
          avatar.lightBeaconGroup.position.set(
            avatar.currentPos.x,
            avatar.currentPos.y + 0.2,
            avatar.currentPos.z,
          );
        }
      } else {
        avatar.rig.root.visible = true;
        avatar.noiseBeaconGroup.visible = false;
        avatar.lightBeaconGroup.visible = false;
      }
    }
  }
}
