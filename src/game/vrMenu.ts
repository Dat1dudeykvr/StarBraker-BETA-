import * as THREE from 'three';
import {
  GameMode,
  hexToRgb10,
  HudSnapshot,
  rgb10ToHex,
  StarBadge,
  StarShirt,
  VoiceMicState,
} from './types';

export interface VrMenuButton {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StartMenuState {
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
  colorHex: number;
  muted: boolean;
  micState: VoiceMicState;
  loudness: number;
  tooLoud: boolean;
  shirt: StarShirt;
  shirtUnlocked: boolean;
  badge: StarBadge;
  isAdmin: boolean;
  betaBadge: boolean;
  isBetaUnlocked: boolean;
}

const ROOM_PRESETS = ['SAKURA', 'STAR1', 'QUEST', 'HORROR'];

function buildRgbButtons(): VrMenuButton[] {
  const btns: VrMenuButton[] = [];
  const rowY = [174, 224, 274];
  const channels = ['r', 'g', 'b'] as const;
  for (let c = 0; c < 3; c++) {
    for (let v = 1; v <= 10; v++) {
      btns.push({
        id: `rgb:${channels[c]}:${v}`,
        x: 136 + (v - 1) * 58,
        y: rowY[c],
        w: 52,
        h: 38,
      });
    }
  }
  return btns;
}

const START_MENU_BUTTONS: VrMenuButton[] = [
  ...buildRgbButtons(),
  // Mode & Room row
  { id: 'mode:tag', x: 36, y: 336, w: 162, h: 52 },
  { id: 'mode:comp_tag', x: 206, y: 336, w: 176, h: 52 },
  { id: 'mode:shadow_hunt', x: 390, y: 336, w: 196, h: 52 },
  { id: 'room:cycle', x: 594, y: 336, w: 140, h: 52 },
  // Cosmetics Equip/Remove row
  { id: 'cosmetic:shirt', x: 36, y: 404, w: 224, h: 48 },
  { id: 'cosmetic:beta_badge', x: 270, y: 404, w: 224, h: 48 },
  { id: 'cosmetic:admin_badge', x: 504, y: 404, w: 230, h: 48 },
  // Bottom controls row
  { id: 'hub:return', x: 36, y: 468, w: 172, h: 52 },
  { id: 'mic:toggle', x: 218, y: 468, w: 172, h: 52 },
  { id: 'audio:toggle', x: 400, y: 468, w: 164, h: 52 },
  { id: 'menu:close', x: 574, y: 468, w: 160, h: 52 },
];

const _raycaster = new THREE.Raycaster();
const _tempMatrix = new THREE.Matrix4();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _negZ = new THREE.Vector3(0, 0, -1);

/**
 * Stationed Start Menu (lives at Start Hub / Airlock beside the physical Menu Button — does NOT follow the player).
 */
export class StartMenu3D {
  public group = new THREE.Group();
  public open = false;

  private panelMesh: THREE.Mesh;
  private laserLine: THREE.Line;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private hoveredButtonId: string | null = null;
  private lastDrawTime = 0;

  constructor(scene: THREE.Scene) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 768;
    this.canvas.height = 544;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;

    const panelGeo = new THREE.PlaneGeometry(1.75, 1.24);
    const panelMat = new THREE.MeshBasicMaterial({
      map: this.tex,
      transparent: true,
      side: THREE.DoubleSide,
    });
    this.panelMesh = new THREE.Mesh(panelGeo, panelMat);
    this.group.add(this.panelMesh);

    const frameGeo = new THREE.PlaneGeometry(1.81, 1.3);
    const frameMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      side: THREE.DoubleSide,
    });
    const frame = new THREE.Mesh(frameGeo, frameMat);
    frame.position.z = -0.008;
    this.group.add(frame);

    const laserGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -3.5),
    ]);
    const laserMat = new THREE.LineBasicMaterial({ color: 0xfbbf24 });
    this.laserLine = new THREE.Line(laserGeo, laserMat);
    this.laserLine.visible = false;
    scene.add(this.laserLine);

    this.group.visible = false;
    scene.add(this.group);
  }

  public setAnchor(pos: THREE.Vector3, rotY: number) {
    this.group.position.copy(pos);
    this.group.rotation.set(0, rotY, 0);
  }

  public toggleAt(pos: THREE.Vector3, rotY: number) {
    this.open = !this.open;
    this.group.visible = this.open;
    if (!this.open) {
      this.laserLine.visible = false;
      this.hoveredButtonId = null;
      return;
    }
    this.setAnchor(pos, rotY);
    this.lastDrawTime = 0;
  }

  public close() {
    this.open = false;
    this.group.visible = false;
    this.laserLine.visible = false;
    this.hoveredButtonId = null;
  }

  public handleClickRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    state: StartMenuState,
    actions: {
      onSelectColor: (hex: number) => void;
      onJoinRoom: (roomId: string) => void;
      onSelectMode: (mode: GameMode) => void;
      onToggleShirt: () => void;
      onToggleBetaBadge: () => void;
      onToggleAdminBadge: () => void;
      onReturnToHub: () => void;
      onToggleMic: () => void;
      onToggleMute: () => void;
    },
  ): boolean {
    if (!this.open) return false;
    _raycaster.set(origin, dir);
    const hits = _raycaster.intersectObject(this.panelMesh, false);
    if (hits.length === 0 || !hits[0].uv) return false;

    const px = hits[0].uv.x * this.canvas.width;
    const py = (1 - hits[0].uv.y) * this.canvas.height;
    for (const btn of START_MENU_BUTTONS) {
      if (px >= btn.x && px <= btn.x + btn.w && py >= btn.y && py <= btn.y + btn.h) {
        this.executeButton(btn.id, state, actions);
        this.lastDrawTime = 0;
        return true;
      }
    }
    return true;
  }

  private executeButton(
    id: string,
    state: StartMenuState,
    actions: {
      onSelectColor: (hex: number) => void;
      onJoinRoom: (roomId: string) => void;
      onSelectMode: (mode: GameMode) => void;
      onToggleShirt: () => void;
      onToggleBetaBadge: () => void;
      onToggleAdminBadge: () => void;
      onReturnToHub: () => void;
      onToggleMic: () => void;
      onToggleMute: () => void;
    },
  ) {
    if (id.startsWith('rgb:')) {
      const [, ch, valStr] = id.split(':');
      const v = Number(valStr);
      const rgb = hexToRgb10(state.colorHex);
      if (ch === 'r') rgb.r = v;
      else if (ch === 'g') rgb.g = v;
      else if (ch === 'b') rgb.b = v;
      actions.onSelectColor(rgb10ToHex(rgb.r, rgb.g, rgb.b));
    } else if (id === 'mode:tag') {
      actions.onSelectMode('tag');
    } else if (id === 'mode:comp_tag') {
      actions.onSelectMode('comp_tag');
    } else if (id === 'mode:shadow_hunt') {
      actions.onSelectMode('shadow_hunt');
    } else if (id === 'room:cycle') {
      const curIdx = ROOM_PRESETS.indexOf(state.roomId);
      const nextRoom = ROOM_PRESETS[(curIdx + 1) % ROOM_PRESETS.length];
      actions.onJoinRoom(nextRoom);
    } else if (id === 'cosmetic:shirt') {
      actions.onToggleShirt();
    } else if (id === 'cosmetic:beta_badge') {
      actions.onToggleBetaBadge();
    } else if (id === 'cosmetic:admin_badge') {
      actions.onToggleAdminBadge();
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

  public updateInteraction(
    rightRayController: THREE.Object3D | null,
    triggerJustPressed: boolean,
    state: StartMenuState,
    actions: {
      onSelectColor: (hex: number) => void;
      onJoinRoom: (roomId: string) => void;
      onSelectMode: (mode: GameMode) => void;
      onToggleShirt: () => void;
      onToggleBetaBadge: () => void;
      onToggleAdminBadge: () => void;
      onReturnToHub: () => void;
      onToggleMic: () => void;
      onToggleMute: () => void;
    },
  ) {
    if (!this.open) {
      this.laserLine.visible = false;
      return;
    }

    this.hoveredButtonId = null;
    if (rightRayController) {
      rightRayController.updateMatrixWorld(true);
      _tempMatrix.extractRotation(rightRayController.matrixWorld);
      _rayOrigin.setFromMatrixPosition(rightRayController.matrixWorld);
      _rayDir.set(0, 0, -1).applyMatrix4(_tempMatrix).normalize();

      this.laserLine.visible = true;
      this.laserLine.position.copy(_rayOrigin);
      this.laserLine.quaternion.setFromUnitVectors(_negZ, _rayDir);

      _raycaster.set(_rayOrigin, _rayDir);
      const hits = _raycaster.intersectObject(this.panelMesh, false);

      if (hits.length > 0 && hits[0].uv) {
        const px = hits[0].uv.x * this.canvas.width;
        const py = (1 - hits[0].uv.y) * this.canvas.height;
        for (const btn of START_MENU_BUTTONS) {
          if (px >= btn.x && px <= btn.x + btn.w && py >= btn.y && py <= btn.y + btn.h) {
            this.hoveredButtonId = btn.id;
            break;
          }
        }
      }

      if (triggerJustPressed && this.hoveredButtonId) {
        this.executeButton(this.hoveredButtonId, state, actions);
        this.lastDrawTime = 0;
      }
    } else {
      this.laserLine.visible = false;
    }

    const now = performance.now();
    if (now - this.lastDrawTime > 85) {
      this.lastDrawTime = now;
      this.redraw(state);
    }
  }

  private redraw(state: StartMenuState) {
    const ctx = this.ctx;
    const isHorror = state.mode === 'shadow_hunt';
    ctx.fillStyle = isHorror ? '#12080d' : '#0e1511';
    ctx.fillRect(0, 0, 768, 544);

    ctx.strokeStyle = isHorror ? '#ef4444' : '#f59e0b';
    ctx.lineWidth = 5;
    ctx.strokeRect(10, 10, 748, 524);

    // Header
    ctx.fillStyle = isHorror ? '#fca5a5' : '#fbbf24';
    ctx.font = 'bold 25px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('STARBRAKER · START MENU', 36, 48);

    ctx.fillStyle = '#a7f3d0';
    ctx.font = 'bold 18px monospace';
    ctx.textAlign = 'right';
    const badgeTag = `${state.badge === 'admin' ? '[AdMiN] ' : ''}${state.betaBadge ? '[BETA] ' : ''}`;
    ctx.fillText(`${badgeTag}${state.vrUsername}`, 732, 48);

    const sec = Math.max(0, Math.floor(state.roundTimeLeft));
    const tStr = `${Math.floor(sec / 60)}:${(sec % 60).toString().padStart(2, '0')}`;
    const modeLabel =
      state.mode === 'shadow_hunt'
        ? 'SHADOW HUNT'
        : state.mode === 'comp_tag'
          ? 'COMP TAG'
          : 'TAG';

    ctx.textAlign = 'left';
    ctx.fillStyle = '#e7e5e4';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillText(
      `${modeLabel} (${tStr}) · SURVIVORS ${state.survivorsCount}/${state.totalStars} · ROOM ${state.roomId} (${state.starsOnline}/${state.maxRoomPlayers})`,
      36,
      86,
    );

    // Current Color Swatch + RGB 1-10 Header
    const rgb = hexToRgb10(state.colorHex);
    const hexCss = `#${(state.colorHex & 0xffffff).toString(16).padStart(6, '0')}`;
    ctx.fillStyle = hexCss;
    ctx.fillRect(36, 108, 72, 46);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(36, 108, 72, 46);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText(
      `STAR COLOR RGB (1–10):  R ${rgb.r}  ·  G ${rgb.g}  ·  B ${rgb.b}`,
      124,
      138,
    );

    // 3 RGB 1-10 Slider Bars
    const channelMeta = [
      { key: 'r', label: 'RED', val: rgb.r, fill: '#ef4444', y: 174 },
      { key: 'g', label: 'GREEN', val: rgb.g, fill: '#10b981', y: 224 },
      { key: 'b', label: 'BLUE', val: rgb.b, fill: '#3b82f6', y: 274 },
    ];
    for (const ch of channelMeta) {
      ctx.fillStyle = ch.fill;
      ctx.font = 'bold 18px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${ch.label} ${ch.val}`, 36, ch.y + 19);

      for (let v = 1; v <= 10; v++) {
        const bx = 136 + (v - 1) * 58;
        const bid = `rgb:${ch.key}:${v}`;
        const active = ch.val === v;
        const filled = v <= ch.val;
        const hover = this.hoveredButtonId === bid;
        ctx.fillStyle = filled ? ch.fill : '#1e293b';
        ctx.fillRect(bx, ch.y, 52, 38);
        ctx.strokeStyle = active ? '#fbbf24' : hover ? '#ffffff' : 'rgba(255,255,255,0.2)';
        ctx.lineWidth = active || hover ? 3 : 1.5;
        ctx.strokeRect(bx, ch.y, 52, 38);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 16px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(v), bx + 26, ch.y + 20);
      }
    }

    const drawBtn = (
      id: string,
      label: string,
      fill: string,
      textCol = '#f8fafc',
      activeRing = false,
    ) => {
      const btn = START_MENU_BUTTONS.find((b) => b.id === id);
      if (!btn) return;
      const hover = this.hoveredButtonId === id;
      ctx.fillStyle = hover ? '#334155' : fill;
      ctx.fillRect(btn.x, btn.y, btn.w, btn.h);
      ctx.strokeStyle = hover || activeRing ? '#fbbf24' : 'rgba(255,255,255,0.26)';
      ctx.lineWidth = hover || activeRing ? 3.5 : 2;
      ctx.strokeRect(btn.x, btn.y, btn.w, btn.h);

      ctx.fillStyle = textCol;
      ctx.font = 'bold 16px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, btn.x + btn.w * 0.5, btn.y + btn.h * 0.5);
    };

    drawBtn('mode:tag', 'TAG (2:30)', state.mode === 'tag' ? '#065f46' : '#1e293b', '#a7f3d0', state.mode === 'tag');
    drawBtn('mode:comp_tag', 'COMP TAG (2:30)', state.mode === 'comp_tag' ? '#78350f' : '#1e293b', '#fde68a', state.mode === 'comp_tag');
    drawBtn('mode:shadow_hunt', 'SHADOW HUNT (3:00)', state.mode === 'shadow_hunt' ? '#7f1d1d' : '#1e293b', '#fecaca', state.mode === 'shadow_hunt');
    drawBtn('room:cycle', `ROOM: ${state.roomId}`, '#1e293b', '#34d399');

    // Cosmetics Strip: See & Equip/Remove Owned Cosmetics
    const shirtText = state.shirt === 'beta_tester'
      ? 'BETA SHIRT: ON (REMOVE)'
      : state.shirtUnlocked
        ? 'BETA SHIRT: OFF (EQUIP)'
        : 'BETA SHIRT (LOCKED)';
    drawBtn(
      'cosmetic:shirt',
      shirtText,
      state.shirt === 'beta_tester' ? '#991b1b' : '#1f2937',
      state.shirtUnlocked ? '#ffffff' : '#94a3b8',
      state.shirt === 'beta_tester',
    );

    const betaBadgeText = state.betaBadge
      ? 'BETA BADGE: ON (REMOVE)'
      : state.isBetaUnlocked
        ? 'BETA BADGE: OFF (EQUIP)'
        : 'BETA BADGE (CODE 4465)';
    drawBtn(
      'cosmetic:beta_badge',
      betaBadgeText,
      state.betaBadge ? '#991b1b' : '#1f2937',
      state.isBetaUnlocked ? '#ffffff' : '#94a3b8',
      state.betaBadge,
    );

    const adminText = state.badge === 'admin'
      ? 'AdMiN + STICK: ON (OFF)'
      : state.isAdmin
        ? 'AdMiN + STICK: OFF (ON)'
        : 'AdMiN STICK (OWNER)';
    drawBtn(
      'cosmetic:admin_badge',
      adminText,
      state.badge === 'admin' ? '#09090b' : '#1f2937',
      state.isAdmin ? '#ffffff' : '#94a3b8',
      state.badge === 'admin',
    );

    drawBtn('hub:return', 'RETURN SPAWN', '#1f2937');
    drawBtn(
      'mic:toggle',
      state.micState === 'active'
        ? 'MIC: LIVE'
        : state.micState === 'muted'
          ? 'MIC: MUTED'
          : 'MIC: OFF',
      state.micState === 'active' ? '#065f46' : '#1f2937',
      state.micState === 'active' ? '#6ee7b7' : '#f8fafc',
    );
    drawBtn('audio:toggle', state.muted ? 'AUDIO: OFF' : 'AUDIO: ON', '#1f2937');
    drawBtn('menu:close', 'CLOSE MENU', '#7f1d1d', '#fee2e2');

    ctx.textBaseline = 'alphabetic';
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

/**
 * Interactive Player Moderation Board inside Start House & Airlock (Mute / Report / Admin Kick & Ban).
 */
export class HouseModerationBoard3D {
  public group = new THREE.Group();
  private panelMesh: THREE.Mesh;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private hoveredBtn: { row: number; action: 'mute' | 'report' | 'kick' | 'ban' } | null = null;
  private lastDrawTime = 0;

  constructor(scene: THREE.Scene) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 768;
    this.canvas.height = 512;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;

    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(2.74, 1.84, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x3b2416, roughness: 0.8 }),
    );
    frame.position.z = -0.04;
    this.group.add(frame);

    this.panelMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2.58, 1.72),
      new THREE.MeshBasicMaterial({ map: this.tex }),
    );
    this.panelMesh.position.z = 0.01;
    this.group.add(this.panelMesh);

    scene.add(this.group);
  }

  public setAnchor(pos: THREE.Vector3, rotY: number) {
    this.group.position.copy(pos);
    this.group.rotation.set(0, rotY, 0);
  }

  private hitTest(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    roster: HudSnapshot['mpRoster'],
    isAdmin: boolean,
  ): { row: number; action: 'mute' | 'report' | 'kick' | 'ban' } | null {
    _raycaster.set(origin, dir);
    const hits = _raycaster.intersectObject(this.panelMesh, false);
    if (hits.length === 0 || !hits[0].uv) return null;

    const px = hits[0].uv.x * this.canvas.width;
    const py = (1 - hits[0].uv.y) * this.canvas.height;
    const startY = 82;
    const rowH = 40;
    const maxRows = Math.min(10, roster.length);
    for (let r = 0; r < maxRows; r++) {
      if (roster[r].isSelf) continue;
      const ry = startY + r * rowH;
      if (py < ry + 2 || py > ry + rowH - 4) continue;
      if (px >= 390 && px <= 486) return { row: r, action: 'mute' };
      if (px >= 496 && px <= 594) return { row: r, action: 'report' };
      if (isAdmin && px >= 604 && px <= 670) return { row: r, action: 'kick' };
      if (isAdmin && px >= 678 && px <= 744) return { row: r, action: 'ban' };
    }
    return null;
  }

  public handleRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    clicked: boolean,
    roster: HudSnapshot['mpRoster'],
    isAdmin: boolean,
    actions: {
      onTogglePeerMute: (id: string) => void;
      onReportPlayer: (id: string, name: string) => void;
      onAdminAction: (id: string, name: string, action: 'kick' | 'ban') => void;
    },
  ): boolean {
    const hit = this.hitTest(origin, dir, roster, isAdmin);
    this.hoveredBtn = hit;
    if (clicked && hit && roster[hit.row]) {
      const target = roster[hit.row];
      if (!target.isSelf) {
        if (hit.action === 'mute') actions.onTogglePeerMute(target.id);
        else if (hit.action === 'report') actions.onReportPlayer(target.id, target.name);
        else actions.onAdminAction(target.id, target.name, hit.action);
        this.lastDrawTime = 0;
        return true;
      }
    }
    return false;
  }

  public redrawIfDue(roomId: string, roster: HudSnapshot['mpRoster'], isAdmin: boolean) {
    const now = performance.now();
    if (now - this.lastDrawTime < 140) return;
    this.lastDrawTime = now;

    const ctx = this.ctx;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 768, 512);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, 752, 496);

    ctx.fillStyle = '#fbbf24';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`PLAYER BOARD · ROOM ${roomId}`, 26, 40);

    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 15px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(isAdmin ? 'AdMiN CONTROLS ACTIVE' : 'MUTE OR REPORT PLAYERS', 742, 40);

    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(22, 68);
    ctx.lineTo(746, 68);
    ctx.stroke();

    const startY = 82;
    const rowH = 40;
    const rows = roster.slice(0, 10);

    if (rows.length === 0) {
      ctx.fillStyle = '#cbd5e1';
      ctx.textAlign = 'center';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText('Connecting to Room Roster...', 384, 240);
    }

    rows.forEach((p, idx) => {
      const ry = startY + idx * rowH;
      ctx.fillStyle = idx % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.08)';
      ctx.fillRect(22, ry, 724, rowH - 4);

      const tag = `${p.badge === 'admin' ? '[AdMiN] ' : ''}${p.betaBadge ? '[BETA] ' : ''}`;
      ctx.fillStyle = p.isSelf ? '#6ee7b7' : p.isLava ? '#fb923c' : '#f8fafc';
      ctx.font = 'bold 17px monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`${idx + 1}. ${tag}${p.name}${p.isSelf ? ' (YOU)' : ''}`, 32, ry + 18, 348);

      if (!p.isSelf) {
        const drawCellBtn = (
          x: number,
          w: number,
          text: string,
          bg: string,
          hover: boolean,
        ) => {
          ctx.fillStyle = hover ? '#475569' : bg;
          ctx.fillRect(x, ry + 4, w, rowH - 12);
          ctx.strokeStyle = hover ? '#fbbf24' : 'rgba(255,255,255,0.25)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x, ry + 4, w, rowH - 12);
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 14px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(text, x + w * 0.5, ry + 18);
        };

        const hov = this.hoveredBtn?.row === idx ? this.hoveredBtn.action : null;
        drawCellBtn(390, 96, p.mutedBySelf ? 'UNMUTE' : 'MUTE', p.mutedBySelf ? '#065f46' : '#1e293b', hov === 'mute');
        drawCellBtn(496, 98, 'REPORT', '#991b1b', hov === 'report');
        if (isAdmin) {
          drawCellBtn(604, 66, 'KICK', '#b45309', hov === 'kick');
          drawCellBtn(678, 66, 'BAN', '#09090b', hov === 'ban');
        }
      }
    });

    this.tex.needsUpdate = true;
  }

  public dispose() {
    this.tex.dispose();
    this.panelMesh.geometry.dispose();
    (this.panelMesh.material as THREE.Material).dispose();
  }
}
