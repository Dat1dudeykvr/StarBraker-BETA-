import * as THREE from 'three';
import {
  createGorillaRig,
  GorillaRig,
  poseGorillaArmToWorldTarget,
  setGorillaAppearance,
} from './gorillaRig';
import { RemotePlayerSnapshot } from './types';

interface RemoteStarAvatar {
  id: string;
  name: string;
  colorHex: number;
  isLava: boolean;
  micEnabled: boolean;
  speaking: boolean;
  localSpeaking: boolean;
  rig: GorillaRig;
  labelSprite: THREE.Sprite;
  labelCanvas: HTMLCanvasElement;
  labelCtx: CanvasRenderingContext2D;
  labelTex: THREE.CanvasTexture;
  currentPos: THREE.Vector3;
  targetPos: THREE.Vector3;
  currentYaw: number;
  targetYaw: number;
  currentLeftHand: THREE.Vector3;
  targetLeftHand: THREE.Vector3;
  currentRightHand: THREE.Vector3;
  targetRightHand: THREE.Vector3;
}

export class RemotePlayerManager {
  private scene: THREE.Scene;
  private furTexture?: THREE.Texture;
  private avatars = new Map<string, RemoteStarAvatar>();

  constructor(scene: THREE.Scene, furTexture?: THREE.Texture) {
    this.scene = scene;
    this.furTexture = furTexture;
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
    let avatar = this.avatars.get(snapshot.id);
    if (!avatar) {
      const rig = createGorillaRig(snapshot.colorHex, {
        withPointLight: false,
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

      avatar = {
        id: snapshot.id,
        name: snapshot.name,
        colorHex: snapshot.colorHex,
        isLava: snapshot.isLava,
        micEnabled: Boolean(snapshot.micEnabled),
        speaking: Boolean(snapshot.speaking),
        localSpeaking: false,
        rig,
        labelSprite,
        labelCanvas,
        labelCtx,
        labelTex,
        currentPos: new THREE.Vector3(snapshot.pos.x, snapshot.pos.y, snapshot.pos.z),
        targetPos: new THREE.Vector3(snapshot.pos.x, snapshot.pos.y, snapshot.pos.z),
        currentYaw: snapshot.yaw,
        targetYaw: snapshot.yaw,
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
      };

      this.drawLabel(avatar);
      setGorillaAppearance(avatar.rig, avatar.colorHex, avatar.isLava);
      this.avatars.set(snapshot.id, avatar);
      return;
    }

    const appearanceChanged =
      avatar.colorHex !== snapshot.colorHex || avatar.isLava !== snapshot.isLava;
    const nextMic = Boolean(snapshot.micEnabled);
    const nextSpeaking = Boolean(snapshot.speaking);
    const labelChanged =
      avatar.name !== snapshot.name ||
      avatar.isLava !== snapshot.isLava ||
      avatar.micEnabled !== nextMic ||
      avatar.speaking !== nextSpeaking;

    avatar.name = snapshot.name;
    avatar.colorHex = snapshot.colorHex;
    avatar.isLava = snapshot.isLava;
    avatar.micEnabled = nextMic;
    avatar.speaking = nextSpeaking;
    avatar.targetPos.set(snapshot.pos.x, snapshot.pos.y, snapshot.pos.z);
    avatar.targetYaw = snapshot.yaw;
    avatar.targetLeftHand.set(snapshot.leftHand.x, snapshot.leftHand.y, snapshot.leftHand.z);
    avatar.targetRightHand.set(snapshot.rightHand.x, snapshot.rightHand.y, snapshot.rightHand.z);

    if (appearanceChanged) {
      setGorillaAppearance(avatar.rig, avatar.colorHex, avatar.isLava);
    }
    if (labelChanged) {
      this.drawLabel(avatar);
    }
  }

  private drawLabel(avatar: RemoteStarAvatar) {
    const ctx = avatar.labelCtx;
    ctx.clearRect(0, 0, 256, 64);

    const isTalking = avatar.localSpeaking || avatar.speaking;
    ctx.fillStyle = avatar.isLava ? 'rgba(154, 52, 18, 0.88)' : 'rgba(17, 24, 39, 0.82)';
    ctx.fillRect(10, 12, 236, 40);
    ctx.strokeStyle = isTalking
      ? '#34d399'
      : avatar.isLava
        ? '#fb923c'
        : 'rgba(255,255,255,0.28)';
    ctx.lineWidth = isTalking ? 3 : 2;
    ctx.strokeRect(10, 12, 236, 40);

    ctx.fillStyle = isTalking ? '#a7f3d0' : avatar.isLava ? '#ffedd5' : '#f8fafc';
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const prefix = isTalking ? '((o)) ' : avatar.micEnabled ? 'MIC · ' : '';
    const suffix = avatar.isLava ? ' · LAVA' : '';
    ctx.fillText(`${prefix}${avatar.name}${suffix}`, 128, 33);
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
    avatar.labelTex.dispose();
    (avatar.labelSprite.material as THREE.SpriteMaterial).dispose();
    this.avatars.delete(id);
  }

  public clearAll() {
    for (const id of Array.from(this.avatars.keys())) {
      this.remove(id);
    }
  }

  public update(dt: number) {
    const alpha = 1 - Math.exp(-16 * Math.min(dt, 0.05));
    for (const avatar of this.avatars.values()) {
      avatar.currentPos.lerp(avatar.targetPos, alpha);

      let diff = avatar.targetYaw - avatar.currentYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      avatar.currentYaw += diff * alpha;

      avatar.currentLeftHand.lerp(avatar.targetLeftHand, alpha);
      avatar.currentRightHand.lerp(avatar.targetRightHand, alpha);

      avatar.rig.root.position.copy(avatar.currentPos);
      avatar.rig.root.rotation.set(0, avatar.currentYaw, 0);
      poseGorillaArmToWorldTarget(avatar.rig, 'left', avatar.currentLeftHand);
      poseGorillaArmToWorldTarget(avatar.rig, 'right', avatar.currentRightHand);
    }
  }
}
