import * as THREE from 'three';
import { GameMode, GORILLA_COLORS, StarBadge, StarShirt, VoiceMicState } from './types';

export interface VrMenuButton {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VrMenuState {
  vrUsername: string;
  roomId: string;
  mode: GameMode;
  playerIsLava: boolean;
  survivorsCount: number;
  totalStars: number;
  starsOnline: number;
  maxRoomPlayers: number;
  totalOnlinePlayers: number;
  roundTimeLeft: number;
  speed: number;
  altitude: number;
  colorHex: number;
  muted: boolean;
  micState: VoiceMicState;
  loudness: number;
  tooLoud: boolean;
  flashlightOn: boolean;
  shirt: StarShirt;
  badge: StarBadge;
  betaBadge?: boolean;
}

const ROOM_PRESETS = ['SAKURA', 'STAR1', 'QUEST', 'HORROR'];

const BUTTONS: VrMenuButton[] = [
  ...GORILLA_COLORS.map((c, idx) => ({
    id: `color:${c.hex}`,
    x: 44 + idx * 114,
    y: 230,
    w: 98,
    h: 54,
  })),
  { id: 'room:cycle', x: 44, y: 312, w: 326, h: 64 },
  { id: 'mode:toggle', x: 398, y: 312, w: 326, h: 64 },
  { id: 'hub:return', x: 44, y: 398, w: 186, h: 66 },
  { id: 'mic:toggle', x: 244, y: 398, w: 162, h: 66 },
  { id: 'audio:toggle', x: 420, y: 398, w: 152, h: 66 },
  { id: 'menu:close', x: 586, y: 398, w: 138, h: 66 },
];

const _raycaster = new THREE.Raycaster();
const _tempMatrix = new THREE.Matrix4();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _negZ = new THREE.Vector3(0, 0, -1);

export class VrMenu3D {
  public group = new THREE.Group();
  public open = false;

  private panelMesh: THREE.Mesh;
  private laserLine: THREE.Line;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private hoveredButtonId: string | null = null;
  private lastDrawTime = 0;
  private followDir = new THREE.Vector3(0, 0, -1);

  constructor(scene: THREE.Scene) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 768;
    this.canvas.height = 512;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;

    const panelGeo = new THREE.PlaneGeometry(1.18, 0.78);
    const panelMat = new THREE.MeshBasicMaterial({
      map: this.tex,
      transparent: true,
      side: THREE.DoubleSide,
    });
    this.panelMesh = new THREE.Mesh(panelGeo, panelMat);
    this.group.add(this.panelMesh);

    const frameGeo = new THREE.PlaneGeometry(1.22, 0.82);
    const frameMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      side: THREE.DoubleSide,
    });
    const frame = new THREE.Mesh(frameGeo, frameMat);
    frame.position.z = -0.004;
    this.group.add(frame);

    const laserGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -2.5),
    ]);
    const laserMat = new THREE.LineBasicMaterial({ color: 0xfbbf24 });
    this.laserLine = new THREE.Line(laserGeo, laserMat);
    this.laserLine.visible = false;
    scene.add(this.laserLine);

    this.group.visible = false;
    scene.add(this.group);
  }

  public toggle(headWorldPos: THREE.Vector3, headWorldQuat: THREE.Quaternion) {
    this.open = !this.open;
    this.group.visible = this.open;
    this.laserLine.visible = this.open;
    if (this.open) {
      _fwd.set(0, 0, -1).applyQuaternion(headWorldQuat);
      _fwd.y = 0;
      if (_fwd.lengthSq() < 0.001) _fwd.set(0, 0, -1);
      _fwd.normalize();
      this.followDir.copy(_fwd);
      this.group.position.copy(headWorldPos).addScaledVector(this.followDir, 1.15);
      this.group.position.y = headWorldPos.y - 0.1;
      this.group.lookAt(headWorldPos.x, this.group.position.y, headWorldPos.z);
    }
  }

  public close() {
    this.open = false;
    this.group.visible = false;
    this.laserLine.visible = false;
    this.hoveredButtonId = null;
  }

  public updateFollow(
    headWorldPos: THREE.Vector3,
    headWorldQuat: THREE.Quaternion,
    dt: number,
  ) {
    if (!this.open) return;

    _fwd.set(0, 0, -1).applyQuaternion(headWorldQuat);
    _fwd.y = 0;
    if (_fwd.lengthSq() < 0.001) _fwd.set(0, 0, -1);
    _fwd.normalize();

    // Responsive smooth rotation toward player's gaze
    const dot = this.followDir.dot(_fwd);
    const rotSpeed = dot < 0.65 ? 12.0 : dot < 0.9 ? 5.5 : 2.5;
    const turnAlpha = 1 - Math.exp(-rotSpeed * dt);
    this.followDir.lerp(_fwd, turnAlpha).normalize();

    _desiredPos.copy(headWorldPos).addScaledVector(this.followDir, 1.15);
    _desiredPos.y = headWorldPos.y - 0.1;

    // Immediately snap if player teleported/respawned or moved far away (> 2.5m)
    if (this.group.position.distanceToSquared(_desiredPos) > 6.25) {
      this.group.position.copy(_desiredPos);
    } else {
      const posAlpha = 1 - Math.exp(-24.0 * Math.min(dt, 0.05));
      this.group.position.lerp(_desiredPos, posAlpha);
    }
    this.group.lookAt(headWorldPos.x, this.group.position.y, headWorldPos.z);
  }

  public updateInteraction(
    rightRayController: THREE.Object3D,
    triggerJustPressed: boolean,
    state: VrMenuState,
    actions: {
      onSelectColor: (hex: number) => void;
      onJoinRoom: (roomId: string) => void;
      onToggleMode: () => void;
      onReturnToHub: () => void;
      onToggleMic: () => void;
      onToggleMute: () => void;
    },
  ) {
    if (!this.open) {
      this.laserLine.visible = false;
      return;
    }

    rightRayController.updateMatrixWorld(true);
    _tempMatrix.extractRotation(rightRayController.matrixWorld);
    _rayOrigin.setFromMatrixPosition(rightRayController.matrixWorld);
    _rayDir.set(0, 0, -1).applyMatrix4(_tempMatrix).normalize();

    this.laserLine.visible = true;
    this.laserLine.position.copy(_rayOrigin);
    this.laserLine.quaternion.setFromUnitVectors(_negZ, _rayDir);

    _raycaster.set(_rayOrigin, _rayDir);
    const hits = _raycaster.intersectObject(this.panelMesh, false);
    this.hoveredButtonId = null;

    if (hits.length > 0 && hits[0].uv) {
      const px = hits[0].uv.x * this.canvas.width;
      const py = (1 - hits[0].uv.y) * this.canvas.height;
      for (const btn of BUTTONS) {
        if (px >= btn.x && px <= btn.x + btn.w && py >= btn.y && py <= btn.y + btn.h) {
          this.hoveredButtonId = btn.id;
          break;
        }
      }
    }

    if (triggerJustPressed && this.hoveredButtonId) {
      const id = this.hoveredButtonId;
      if (id.startsWith('color:')) {
        actions.onSelectColor(Number(id.slice(6)));
      } else if (id === 'room:cycle') {
        const curIdx = ROOM_PRESETS.indexOf(state.roomId);
        const nextRoom = ROOM_PRESETS[(curIdx + 1) % ROOM_PRESETS.length];
        actions.onJoinRoom(nextRoom);
      } else if (id === 'mode:toggle') {
        actions.onToggleMode();
      } else if (id === 'hub:return') {
        actions.onReturnToHub();
        this.close();
      } else if (id === 'mic:toggle') {
        actions.onToggleMic();
      } else if (id === 'audio:toggle') {
        actions.onToggleMute();
      } else if (id === 'menu:close') {
        this.close();
      }
    }

    const now = performance.now();
    if (now - this.lastDrawTime > 85) {
      this.lastDrawTime = now;
      this.redraw(state);
    }
  }

  private redraw(state: VrMenuState) {
    const ctx = this.ctx;
    const isHorror = state.mode === 'shadow_hunt';
    ctx.fillStyle = isHorror ? '#12080d' : '#0e1511';
    ctx.fillRect(0, 0, 768, 512);

    ctx.strokeStyle = isHorror ? '#ef4444' : '#f59e0b';
    ctx.lineWidth = 5;
    ctx.strokeRect(10, 10, 748, 492);

    // Header
    ctx.fillStyle = isHorror ? '#fca5a5' : '#fbbf24';
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('STARBRAKER · PERSONAL VR MENU', 44, 56);

    ctx.fillStyle = '#a7f3d0';
    ctx.font = 'bold 21px monospace';
    ctx.textAlign = 'right';
    const badgeTag = `${state.badge === 'admin' ? '[AdMiN] ' : ''}${state.betaBadge ? '[BETA] ' : ''}`;
    ctx.fillText(`${badgeTag}${state.vrUsername}`, 724, 56);

    // Match Status Row
    ctx.textAlign = 'left';
    ctx.fillStyle = state.tooLoud
      ? '#f87171'
      : state.playerIsLava
        ? '#fb923c'
        : '#e7e5e4';
    ctx.font = 'bold 23px sans-serif';
    const modeTitle = isHorror ? 'SHADOW HUNT' : 'TAG';
    const roleLabel = isHorror
      ? state.playerIsLava
        ? 'CAUGHT'
        : state.tooLoud
          ? 'TOO LOUD! RUN!'
          : 'STAY SILENT'
      : state.playerIsLava
        ? 'LAVA STAR'
        : 'RUNNER';
    ctx.fillText(
      `${modeTitle} · ${roleLabel} · SURVIVORS ${state.survivorsCount}/${state.totalStars}`,
      44,
      102,
    );

    const sec = Math.max(0, Math.floor(state.roundTimeLeft));
    const tStr = isHorror
      ? 'NO TIMER'
      : `${Math.floor(sec / 60)}:${(sec % 60).toString().padStart(2, '0')}`;
    const lightTag = state.flashlightOn ? ' · LIGHT ON' : ' · LIGHT OFF (A)';
    const shirtTag = state.shirt === 'beta_tester' ? ' · BETA SHIRT' : '';

    ctx.fillStyle = '#6ee7b7';
    ctx.font = 'bold 19px monospace';
    ctx.fillText(
      `STARS ONLINE: ${state.starsOnline}/${state.maxRoomPlayers} · TOTAL IN GAME: ${state.totalOnlinePlayers}`,
      44,
      138,
    );

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '17px monospace';
    ctx.fillText(
      `${isHorror ? 'NO TIMER' : `TIME ${tStr}`} · SPD ${state.speed.toFixed(1)} · ALT ${state.altitude.toFixed(1)}m${lightTag}${shirtTag}`,
      44,
      168,
    );

    // Noise Meter inside Menu
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText('STAR COLOR', 44, 212);

    ctx.fillStyle = state.tooLoud ? '#fca5a5' : '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(
      `NOISE ${Math.round(state.loudness * 100)}% ${state.tooLoud ? '(TOO LOUD!)' : ''}`,
      724,
      212,
    );
    ctx.textAlign = 'left';

    GORILLA_COLORS.forEach((c, idx) => {
      const btn = BUTTONS[idx];
      const active = state.colorHex === c.hex;
      const hover = this.hoveredButtonId === btn.id;
      ctx.fillStyle = c.css;
      ctx.fillRect(btn.x, btn.y, btn.w, btn.h);
      ctx.strokeStyle = active ? '#fbbf24' : hover ? '#ffffff' : 'rgba(255,255,255,0.28)';
      ctx.lineWidth = active || hover ? 4 : 2;
      ctx.strokeRect(btn.x, btn.y, btn.w, btn.h);
    });

    const drawBtn = (id: string, label: string, fill: string, textCol = '#f8fafc') => {
      const btn = BUTTONS.find((b) => b.id === id);
      if (!btn) return;
      const hover = this.hoveredButtonId === id;
      ctx.fillStyle = hover ? '#334155' : fill;
      ctx.fillRect(btn.x, btn.y, btn.w, btn.h);
      ctx.strokeStyle = hover ? '#fbbf24' : 'rgba(255,255,255,0.25)';
      ctx.lineWidth = hover ? 3 : 2;
      ctx.strokeRect(btn.x, btn.y, btn.w, btn.h);

      ctx.fillStyle = textCol;
      ctx.font = 'bold 19px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, btn.x + btn.w * 0.5, btn.y + btn.h * 0.5);
    };

    drawBtn(
      'room:cycle',
      `ROOM: ${state.roomId} (${state.starsOnline}/${state.maxRoomPlayers})`,
      '#1e293b',
      '#34d399',
    );
    drawBtn(
      'mode:toggle',
      isHorror ? 'MODE: SHADOW HUNT (PLAYERS)' : 'MODE: TAG (SWITCH)',
      isHorror ? '#450a0a' : '#1e293b',
      isHorror ? '#fca5a5' : '#fde68a',
    );
    drawBtn('hub:return', 'START HUB', '#1f2937');
    drawBtn(
      'mic:toggle',
      state.micState === 'active'
        ? 'MIC: LIVE'
        : state.micState === 'muted'
          ? 'MIC: MUTED'
          : state.micState === 'denied'
            ? 'MIC: BLOCKED'
            : 'MIC: OFF',
      state.micState === 'active' ? '#065f46' : '#1f2937',
      state.micState === 'active' ? '#6ee7b7' : '#f8fafc',
    );
    drawBtn('audio:toggle', state.muted ? 'AUDIO: OFF' : 'AUDIO: ON', '#1f2937');
    drawBtn('menu:close', 'CLOSE', '#7f1d1d', '#fee2e2');

    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '16px sans-serif';
    ctx.fillText(
      'Follows you · Right Ray+Trigger · Right A = Flashlight · Left Y = Menu · Left X = Spawn',
      384,
      488,
    );

    this.tex.needsUpdate = true;
  }

  public dispose() {
    this.tex.dispose();
    this.panelMesh.geometry.dispose();
    (this.panelMesh.material as THREE.Material).dispose();
    this.laserLine.geometry.dispose();
    (this.laserLine.material as THREE.Material).dispose();
  }
}
