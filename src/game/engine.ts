import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { soundEngine } from './audio';
import { BotManager } from './bots';
import {
  createGorillaRig,
  GorillaRig,
  poseGorillaArmToWorldTarget,
  poseGorillaFlashlight,
  setGorillaAppearance,
  setGorillaCosmetics,
  updateWristWatch,
} from './gorillaRig';
import {
  GorillaLocomotion,
  VrControllerSample,
  VrInputFrame,
} from './locomotion';
import { MultiplayerClient } from './multiplayer';
import { RemotePlayerManager } from './remotePlayers';
import { createProceduralTextures } from './textures';
import {
  BotSnapshot,
  formatRoundTime,
  GameMode,
  GORILLA_COLORS,
  HudSnapshot,
  LocomotionStyle,
  MonsterSnapshot,
  RemotePlayerSnapshot,
  rgb10ToHex,
  StarBadge,
  StarShirt,
} from './types';
import { HouseModerationBoard3D, StartMenu3D } from './vrMenu';
import { VoiceChatManager } from './voiceChat';
import { buildCanopyWorld, CanopyWorld } from './world';

interface SurfacePulse {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
}

interface TrackedXrHand {
  rayController: THREE.XRTargetRaySpace;
  gripController: THREE.XRGripSpace;
  inputSource: XRInputSource | null;
}

const STORAGE_NAME_KEY = 'starbraker_vr_username';
const STORAGE_NAME_LOCKED_KEY = 'starbraker_vr_name_locked';
const STORAGE_COLOR_KEY = 'starbraker_color_hex';
const STORAGE_SHIRT_UNLOCKED_KEY = 'starbraker_shirt_unlocked';
const STORAGE_SHIRT_EQUIPPED_KEY = 'starbraker_shirt_equipped';
const STORAGE_BETA_BADGE_EQUIPPED_KEY = 'starbraker_beta_badge_equipped';
const STORAGE_ADMIN_BADGE_EQUIPPED_KEY = 'starbraker_admin_badge_equipped';

const RESERVED_DEV_NAMES = new Set(['dat1dudeykvr', 'lake', 'indigo', 'xander']);

const _camTarget = new THREE.Vector3();
const _camDesired = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _tmpQuat = new THREE.Quaternion();
const _leftVrPos = new THREE.Vector3();
const _rightVrPos = new THREE.Vector3();
const _vrHeadPos = new THREE.Vector3();
const _vrHeadWorldPos = new THREE.Vector3();
const _vrHeadWorldQuat = new THREE.Quaternion();
const _vrHeadEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _rightAimDir = new THREE.Vector3(0, 0, -1);
const _rightRayOrigin = new THREE.Vector3();
const _rayMatrix = new THREE.Matrix4();
const _clickRaycaster = new THREE.Raycaster();
const _ndcMouse = new THREE.Vector2();

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export class CanopyGameEngine {
  private container: HTMLElement;
  private onHudUpdate: (snap: HudSnapshot) => void;
  private onContextLost: (lost: boolean) => void;

  private isSoftwareGl: boolean;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private playerRig!: THREE.Group;
  private world!: CanopyWorld;
  private bots!: BotManager;
  private remotePlayers!: RemotePlayerManager;
  private multiplayer!: MultiplayerClient;
  private voiceChat!: VoiceChatManager;
  private startMenu!: StartMenu3D;
  private houseBoard!: HouseModerationBoard3D;
  private playerGorilla!: GorillaRig;
  private locomotion = new GorillaLocomotion();

  private xrController0!: THREE.XRTargetRaySpace;
  private xrController1!: THREE.XRTargetRaySpace;
  private xrGrip0!: THREE.XRGripSpace;
  private xrGrip1!: THREE.XRGripSpace;
  private trackedLeftHand: TrackedXrHand | null = null;
  private trackedRightHand: TrackedXrHand | null = null;
  private prevVrMenuBtn = false;
  private prevVrResetBtn = false;
  private prevVrFlashlightBtn = false;
  private prevVrRightTrigger = false;
  private prevVrAdminToggleBtn = false;
  private vrSupported = false;
  private isVrActive = false;

  private mode: GameMode = 'tag';
  private readonly locomotionStyle: LocomotionStyle = 'gorilla_pure';
  private playerColorHex = GORILLA_COLORS[0].hex;
  private readonly armPower = 1.0;

  // Player-only rare cosmetics, Admin & Beta session (tokens kept in memory / local storage)
  private playerShirt: StarShirt = null;
  private shirtUnlocked = false;
  private playerBadge: StarBadge = null;
  private playerBetaBadge = false;
  private isAdmin = false;
  private adminClaimed = false;
  private adminToken: string | null = null;
  private adminStickMode: 'kick' | 'ban' = 'kick';
  private adminStickTarget: { id: string; name: string } | null = null;
  private isBetaUnlocked = false;
  private betaClaimed = false;
  private betaToken: string | null = null;

  // Multiplayer & VR Username state
  private roomId = 'SAKURA';
  private vrUsername = `QuestStar_${Math.floor(100 + Math.random() * 900)}`;
  private vrUsernameLocked = false;
  private mpConnected = false;
  private totalOnlinePlayers = 1;
  private maxRoomPlayers = 10;
  private mpRoster: HudSnapshot['mpRoster'] = [];
  private poseEmitAccum = 0;
  private noiseEmitAccum = 0;

  // Mode & Horror Monster state
  private playerIsLava = false;
  private playerCaught = false;
  private shadowHuntWaiting = true;
  private lastShadowMonsterFogActive = false;
  private lastSentLoudness = 0;
  private desktopPoseAccum = 0;
  private tagsCount = 0;
  private roundTimeLeft = 150;
  /** performance.now() moment the active round ends: the countdown runs off this wall clock, not frame deltas */
  private roundDeadlineMs = 0;
  /** performance.now() moment the next round starts (only meaningful while the round is over) */
  private nextRoundDeadlineMs = 0;
  private roundStatus: 'active' | 'lava_win' | 'survivors_win' = 'active';
  private roundWinners: string[] = [];
  private wristWinnerNames: string[] = [];
  private wristWinnerTimer = 0;
  private roundResetDelay = 0;
  private lastEventText: string | null = null;
  private eventBannerTimer = 0;
  private impactNoiseLevel = 0;
  private effectiveLoudness = 0;
  private tooLoud = false;
  private flashlightOn = false;
  private headPitch = 0;
  private headRoll = 0;
  private rightHandDir = new THREE.Vector3(0, 0, -1);
  private latestServerBots: BotSnapshot[] = [];
  private remoteMonster: MonsterSnapshot = {
    active: false,
    pos: { x: 0, y: 1.5, z: -20 },
    yaw: 0,
    alerted: false,
    targetName: null,
  };

  // Lighting handles for smooth Tag (Japan) <-> Shadow Hunt theme swap
  private skyDome!: THREE.Mesh;
  private hemiLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private horrorFlashlight!: THREE.PointLight;

  // Live Start Hub Mirror render target
  private mirrorRt!: THREE.WebGLRenderTarget;
  private mirrorCam!: THREE.PerspectiveCamera;
  private mirrorEyePos = new THREE.Vector3();
  private mirrorPassAccum = 1.0;

  // Impact visual rings
  private pulsePool: SurfacePulse[] = [];
  private pulseIndex = 0;

  // Loop & lifecycle
  private clock = new THREE.Clock();
  private elapsedTime = 0;
  private frameId = 0;
  private disposed = false;
  private hudEmitAccum = 0;
  private display3dAccum = 0;

  private handleResizeBound: () => void;
  private handleWebglLostBound: (e: Event) => void;
  private handleWebglRestoredBound: () => void;

  constructor(
    container: HTMLElement,
    onHudUpdate: (snap: HudSnapshot) => void,
    onContextLost: (lost: boolean) => void,
  ) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.onContextLost = onContextLost;
    this.isSoftwareGl = detectSoftwareGl();

    this.handleResizeBound = this.onResize.bind(this);
    this.handleWebglLostBound = (e: Event) => {
      e.preventDefault();
      this.onContextLost(true);
    };
    this.handleWebglRestoredBound = () => {
      this.onContextLost(false);
    };

    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const rawRoom = params.get('room');
      if (rawRoom) {
        const cleaned = rawRoom.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
        if (cleaned.length >= 2) this.roomId = cleaned;
      }

      try {
        const savedName = window.localStorage.getItem(STORAGE_NAME_KEY);
        if (savedName && savedName.trim().length > 0) {
          this.vrUsername = savedName.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 20) || this.vrUsername;
        }
        this.vrUsernameLocked = window.localStorage.getItem(STORAGE_NAME_LOCKED_KEY) === '1';
        const rawCol = window.localStorage.getItem(STORAGE_COLOR_KEY);
        if (rawCol !== null) {
          const savedCol = Number(rawCol);
          if (Number.isFinite(savedCol) && savedCol >= 0 && savedCol <= 0xffffff) {
            this.playerColorHex = Math.floor(savedCol);
          }
        }
        const savedAdmin = window.localStorage.getItem('starbraker_admin_token');
        if (savedAdmin) {
          this.adminToken = savedAdmin;
          this.isAdmin = true;
        }
        const savedBeta = window.localStorage.getItem('starbraker_beta_token');
        if (savedBeta) {
          this.betaToken = savedBeta;
          this.isBetaUnlocked = true;
        }
        this.shirtUnlocked = window.localStorage.getItem(STORAGE_SHIRT_UNLOCKED_KEY) === '1';
        if (this.shirtUnlocked && window.localStorage.getItem(STORAGE_SHIRT_EQUIPPED_KEY) === '1') {
          this.playerShirt = 'beta_tester';
        }
        if (this.isAdmin && window.localStorage.getItem(STORAGE_ADMIN_BADGE_EQUIPPED_KEY) === '1') {
          this.playerBadge = 'admin';
        }
        if (this.isBetaUnlocked && window.localStorage.getItem(STORAGE_BETA_BADGE_EQUIPPED_KEY) === '1') {
          this.playerBetaBadge = true;
        }
      } catch {
        // Ignore storage errors
      }
    }

    this.initScene();
    this.initVoiceAndMultiplayer();
    this.bindEvents();
    void this.checkVrSupport();
    void this.refreshAdminStatus();
    void this.refreshBetaStatus();
    this.startRound(this.mode);
    this.startLoop();
  }

  private async refreshAdminStatus() {
    try {
      const headers: Record<string, string> = {};
      if (this.adminToken) {
        headers.Authorization = `Bearer ${this.adminToken}`;
      }
      const res = await fetch('/api/admin/status', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as { configured?: boolean; authenticated?: boolean };
      this.adminClaimed = Boolean(data.configured);
      if (data.authenticated) {
        this.isAdmin = true;
      }
      this.emitHud();
    } catch {
      // Ignore transient fetch issues
    }
  }

  public async submitAdminPasscode(passcode: string, isClaim: boolean): Promise<{ ok: boolean; error?: string }> {
    try {
      const endpoint = isClaim ? '/api/admin/claim' : '/api/admin/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode }),
      });
      const data = (await res.json()) as { ok?: boolean; token?: string; error?: string };
      if (!res.ok || !data.token) {
        return { ok: false, error: data.error || 'Admin unlock failed' };
      }
      this.adminToken = data.token;
      this.isAdmin = true;
      this.adminClaimed = true;
      this.playerBadge = 'admin';
      try {
        window.localStorage.setItem('starbraker_admin_token', data.token);
        window.localStorage.setItem(STORAGE_ADMIN_BADGE_EQUIPPED_KEY, '1');
      } catch {}
      setGorillaCosmetics(this.playerGorilla, this.playerShirt, this.playerBadge, this.playerBetaBadge);
      this.multiplayer?.sendAdminAuth(data.token);
      this.multiplayer?.sendCosmetics(this.playerShirt, this.playerBadge, this.playerBetaBadge);
      this.setBanner('AdMiN & AdMiN Stick Unlocked! Toggle anytime inside Start Menu.');
      this.emitHud();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error reaching server' };
    }
  }

  private async refreshBetaStatus() {
    try {
      const headers: Record<string, string> = {};
      if (this.betaToken) {
        headers.Authorization = `Bearer ${this.betaToken}`;
      }
      const res = await fetch('/api/beta/status', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as { configured?: boolean; authenticated?: boolean };
      this.betaClaimed = Boolean(data.configured);
      if (data.authenticated) {
        this.isBetaUnlocked = true;
      }
      this.emitHud();
    } catch {
      // Ignore transient fetch issues
    }
  }

  public async submitBetaCode(code: string, isClaim: boolean): Promise<{ ok: boolean; error?: string }> {
    try {
      const endpoint = isClaim ? '/api/beta/claim' : '/api/beta/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: code }),
      });
      const data = (await res.json()) as { ok?: boolean; token?: string; error?: string };
      if (!res.ok || !data.token) {
        return { ok: false, error: data.error || 'Beta code check failed' };
      }
      this.betaToken = data.token;
      this.isBetaUnlocked = true;
      this.betaClaimed = true;
      this.playerBetaBadge = true;
      try {
        window.localStorage.setItem('starbraker_beta_token', data.token);
        window.localStorage.setItem(STORAGE_BETA_BADGE_EQUIPPED_KEY, '1');
      } catch {}
      setGorillaCosmetics(this.playerGorilla, this.playerShirt, this.playerBadge, this.playerBetaBadge);
      this.multiplayer?.sendBetaAuth(data.token);
      this.multiplayer?.sendCosmetics(this.playerShirt, this.playerBadge, this.playerBetaBadge);
      this.setBanner('BETA TESTER Badge Unlocked & Equipped!');
      this.emitHud();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error reaching server' };
    }
  }

  public async unlockVrUsername(passcode: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch('/api/name/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode }),
      });
      const data = (await res.json()) as { ok?: boolean; token?: string; error?: string };
      if (!res.ok || !data.token) {
        return { ok: false, error: data.error || 'Invalid unlock passcode' };
      }
      this.vrUsernameLocked = false;
      try {
        window.localStorage.removeItem(STORAGE_NAME_LOCKED_KEY);
      } catch {}
      this.multiplayer?.sendNameUnlock(data.token);
      this.setBanner('Name unlocked! You can now type a new Star name.');
      this.emitHud();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error reaching server' };
    }
  }

  private initScene() {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.xr.enabled = true;

    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const skyColor = new THREE.Color(0xe68867);
    this.scene.background = skyColor;
    this.scene.fog = new THREE.FogExp2(0xe68867, 0.0044);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 4;
    skyCanvas.height = 256;
    const sCtx = skyCanvas.getContext('2d')!;
    const grad = sCtx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#281f47');
    grad.addColorStop(0.26, '#7a3b69');
    grad.addColorStop(0.52, '#d85f4b');
    grad.addColorStop(0.74, '#ff9d47');
    grad.addColorStop(1.0, '#ffd478');
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 4, 256);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(260, 24, 16),
      new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false }),
    );
    this.scene.add(this.skyDome);

    this.hemiLight = new THREE.HemisphereLight(0xf48fb1, 0x2e2336, 0.82);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xff9a3c, 2.25);
    this.sunLight.position.set(68, 17, -75);
    this.sunLight.castShadow = !this.isSoftwareGl;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 4;
    this.sunLight.shadow.camera.far = 185;
    this.sunLight.shadow.camera.left = -72;
    this.sunLight.shadow.camera.right = 72;
    this.sunLight.shadow.camera.top = 72;
    this.sunLight.shadow.camera.bottom = -72;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.02;
    this.scene.add(this.sunLight);

    this.rimLight = new THREE.DirectionalLight(0xb565a7, 0.65);
    this.rimLight.position.set(-44, 28, 40);
    this.scene.add(this.rimLight);

    // Camera, Player Rig & Horror Headlamp
    this.camera = new THREE.PerspectiveCamera(75, width / height, 0.05, 340);
    this.horrorFlashlight = new THREE.PointLight(0xeef2ff, 0, 22, 1.6);
    this.camera.add(this.horrorFlashlight);

    this.playerRig = new THREE.Group();
    this.playerRig.add(this.camera);
    this.scene.add(this.playerRig);

    this.xrController0 = this.renderer.xr.getController(0);
    this.xrController1 = this.renderer.xr.getController(1);
    this.xrGrip0 = this.renderer.xr.getControllerGrip(0);
    this.xrGrip1 = this.renderer.xr.getControllerGrip(1);
    this.playerRig.add(this.xrController0);
    this.playerRig.add(this.xrController1);
    this.playerRig.add(this.xrGrip0);
    this.playerRig.add(this.xrGrip1);

    const registerXrController = (
      rayController: THREE.XRTargetRaySpace,
      gripController: THREE.XRGripSpace,
    ) => {
      rayController.addEventListener('connected', (event) => {
        const src = event.data;
        if (!src) return;
        if (src.handedness === 'left') {
          this.trackedLeftHand = { rayController, gripController, inputSource: src };
        } else if (src.handedness === 'right') {
          this.trackedRightHand = { rayController, gripController, inputSource: src };
        }
      });
      rayController.addEventListener('disconnected', () => {
        if (this.trackedLeftHand?.rayController === rayController) {
          this.trackedLeftHand = null;
        }
        if (this.trackedRightHand?.rayController === rayController) {
          this.trackedRightHand = null;
        }
      });
    };
    registerXrController(this.xrController0, this.xrGrip0);
    registerXrController(this.xrController1, this.xrGrip1);

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const textures = createProceduralTextures(maxAniso);
    this.world = buildCanopyWorld(this.scene, textures, {
      skyDome: this.skyDome,
      hemiLight: this.hemiLight,
      sunLight: this.sunLight,
      rimLight: this.rimLight,
    });

    // Player Star Rig: Keep torso & cosmetics visible below eye level so body moves & turns with your head!
    this.playerGorilla = createGorillaRig(this.playerColorHex, {
      withPointLight: true,
      hideHead: true,
      withWristWatch: true,
      withFlashlightSpot: true,
      furTexture: textures.fur,
    });
    this.scene.add(this.playerGorilla.root);
    setGorillaCosmetics(
      this.playerGorilla,
      this.playerShirt,
      this.playerBadge,
      this.playerBetaBadge,
    );
    this.syncPlayerVisibility();

    const mirrorRes = this.isSoftwareGl ? 256 : 512;
    this.mirrorRt = new THREE.WebGLRenderTarget(mirrorRes, mirrorRes, {
      depthBuffer: true,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    this.world.setMirrorTexture(this.mirrorRt.texture);
    this.mirrorCam = new THREE.PerspectiveCamera(42, 3.35 / 2.75, 0.08, 120);

    this.bots = new BotManager(this.scene, textures.fur);
    this.remotePlayers = new RemotePlayerManager(this.scene, textures.fur);
    this.startMenu = new StartMenu3D(this.scene);
    this.startMenu.setAnchor(this.world.menuAnchors.sakura.pos, this.world.menuAnchors.sakura.rotY);
    this.houseBoard = new HouseModerationBoard3D(this.scene);
    this.houseBoard.setAnchor(
      this.world.houseBoardAnchors.sakura.pos,
      this.world.houseBoardAnchors.sakura.rotY,
    );

    const ringGeo = new THREE.RingGeometry(0.11, 0.22, 18);
    for (let i = 0; i < 14; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xfef3c7,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.pulsePool.push({ mesh, life: 0, maxLife: 0.35 });
    }

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }
  }

  private initVoiceAndMultiplayer() {
    this.voiceChat = new VoiceChatManager(
      (targetId, signal) => {
        this.multiplayer?.sendVoiceSignal(targetId, signal);
      },
      (micEnabled, speaking, loudness) => {
        this.multiplayer?.sendVoiceState(micEnabled, speaking, Math.max(loudness, this.impactNoiseLevel));
        this.emitHud();
      },
    );

    const syncRoster = (players: RemotePlayerSnapshot[]) => {
      const selfId = this.multiplayer?.playerId ?? null;
      this.mpRoster = players.map((p) => ({
        id: p.id,
        name: p.name,
        isLava: p.isLava,
        caught: Boolean(p.caught),
        isSelf: p.id === selfId,
        micEnabled: Boolean(p.micEnabled),
        speaking: Boolean(p.speaking),
        mutedBySelf: this.voiceChat ? this.voiceChat.isPeerMuted(p.id) : false,
        shirt: p.shirt ?? null,
        badge: p.badge ?? null,
        betaBadge: Boolean(p.betaBadge),
      }));
    };

    const syncMultiplayerMatchState = (data: {
      mode: GameMode;
      maxPlayers?: number;
      totalOnlinePlayers?: number;
      roundStatus: 'active' | 'lava_win' | 'survivors_win';
      roundTimeLeft: number;
      nextRoundIn?: number;
      roundWinners?: string[];
      shadowHuntWaiting?: boolean;
      players: RemotePlayerSnapshot[];
      bots?: BotSnapshot[];
      monster?: MonsterSnapshot;
    }) => {
      if (typeof data.maxPlayers === 'number' && data.maxPlayers > 0) {
        this.maxRoomPlayers = data.maxPlayers;
      }
      if (typeof data.totalOnlinePlayers === 'number') {
        this.totalOnlinePlayers = Math.max(data.players.length, data.totalOnlinePlayers);
      } else {
        this.totalOnlinePlayers = Math.max(1, data.players.length);
      }
      if (data.mode !== this.mode) {
        this.applyModeVisuals(data.mode);
      }
      if (data.monster) {
        this.remoteMonster = data.monster;
      }
      this.latestServerBots = data.bots ?? [];
      this.shadowHuntWaiting =
        data.mode === 'shadow_hunt' && (Boolean(data.shadowHuntWaiting) || data.players.length < 2);

      const selfId = this.multiplayer?.playerId ?? null;
      this.voiceChat.setSelfId(selfId);
      this.remotePlayers.setMode(data.mode);
      this.remotePlayers.syncList(data.players, selfId);
      this.voiceChat.syncPeers(data.players.filter((p) => p.id !== selfId).map((p) => p.id));
      syncRoster(data.players);

      const hasTagBots = this.mode === 'tag';
      this.bots.setVisible(hasTagBots && this.latestServerBots.length > 0);
      this.bots.setMonsterVisible(false);

      const prevStatus = this.roundStatus;
      this.roundStatus = data.roundStatus;
      this.setRoundClock(data.roundTimeLeft, data.nextRoundIn ?? 0, true);
      this.roundWinners = data.roundWinners ?? [];

      if (prevStatus === 'active' && data.roundStatus !== 'active') {
        soundEngine.playVictory();
        if (data.roundStatus === 'survivors_win' && this.roundWinners.length > 0) {
          this.wristWinnerNames = [...this.roundWinners];
          this.wristWinnerTimer = 6.5;
        }
        this.setBanner(
          data.roundStatus === 'lava_win'
            ? this.mode === 'shadow_hunt'
              ? `${this.roundWinners[0] ?? 'The Shadow Monster'} caught all Survivors!`
              : 'All Stars Tagged! Next round starting...'
            : this.roundWinners.length > 0
              ? `Survived Timer: ${this.roundWinners.join(', ')}!`
              : 'Survivors won the round!',
        );
      }

      const selfSnap = data.players.find((p) => p.id === selfId);
      if (selfSnap) {
        this.tagsCount = selfSnap.tagsCount;
        if (selfSnap.isAdmin) this.isAdmin = true;
        if (selfSnap.name && selfSnap.name !== this.vrUsername && !this.vrUsernameLocked) {
          this.vrUsername = selfSnap.name;
          if (this.multiplayer) this.multiplayer.playerName = selfSnap.name;
        }
        this.playerCaught = Boolean(selfSnap.caught);
        const becameShadowMonster =
          this.mode === 'shadow_hunt' && !this.playerIsLava && selfSnap.isLava;
        const appearanceChanged = selfSnap.isLava !== this.playerIsLava;
        this.playerIsLava = selfSnap.isLava;
        if (appearanceChanged) {
          setGorillaAppearance(
            this.playerGorilla,
            this.playerColorHex,
            selfSnap.isLava,
            this.mode === 'shadow_hunt',
          );
        }
        if (becameShadowMonster) {
          this.locomotion.reset(new THREE.Vector3(0, 1.5, -20));
          soundEngine.playMonsterRoar();
          this.setBanner(
            'YOU ARE THE SHADOW MONSTER! Vision limited to 5m — hunt by NOISE & LIGHTS!',
          );
        }
      }
    };

    this.multiplayer = new MultiplayerClient(
      this.roomId,
      this.vrUsername,
      this.playerColorHex,
      {
        onConnectionChange: (connected) => {
          this.mpConnected = connected;
          if (!connected) {
            this.totalOnlinePlayers = 1;
            this.maxRoomPlayers = 10;
            this.latestServerBots = [];
            this.remotePlayers.clearAll();
            this.bots.setVisible(this.mode === 'tag');
            if (this.mode === 'tag') {
              this.bots.resetAll(0);
            }
          }
          this.emitHud();
        },
        onWelcome: (data) => {
          const switchedRooms = this.roomId !== data.roomId;
          this.roomId = data.roomId;
          if (switchedRooms) {
            this.remotePlayers.clearAll();
            this.voiceChat.clearPeers();
            // New room = new spawn, so nobody starts a room standing somewhere random from the last one
            this.locomotion.reset(this.world.getSpawnPos(data.mode));
          }
          syncMultiplayerMatchState(data);
          this.setBanner(
            data.mode === 'shadow_hunt' && data.players.length < 2
              ? `Shadow Hunt Room ${data.roomId} — Waiting for 2+ players (${data.players.length}/2)`
              : data.players.length > 1
                ? `Joined Room ${data.roomId} (${data.players.length}/${data.maxPlayers ?? 10} Stars)`
                : `Room ${data.roomId} ready (Up to ${data.maxPlayers ?? 10} Players)`,
          );
          this.emitHud();
        },
        onRoomState: (data) => {
          syncMultiplayerMatchState(data);
        },
        onPlayerJoined: (player) => {
          this.remotePlayers.addOrUpdate(player);
          this.setBanner(`${player.name} joined Room ${this.roomId}!`);
        },
        onPlayerLeft: (id) => {
          this.remotePlayers.remove(id);
        },
        onPlayerTagged: (data) => {
          const selfId = this.multiplayer.playerId;
          if (this.mode === 'shadow_hunt') {
            soundEngine.playMonsterRoar();
          } else {
            soundEngine.playTagHit(true);
          }
          if (data.targetId === selfId) {
            if (this.mode === 'shadow_hunt') {
              this.playerCaught = true;
              this.spawnImpactPulse(this.locomotion.bodyPos, _up, 0xdc2626, 3.2);
              this.locomotion.reset(this.world.getSpawnPos('shadow_hunt'));
              this.setBanner(`JUMP SCARE! ${data.attackerName} caught you!`);
            } else {
              this.playerIsLava = true;
              setGorillaAppearance(this.playerGorilla, this.playerColorHex, true, false);
              this.spawnImpactPulse(this.locomotion.bodyPos, _up, 0xff5a14, 2.2);
              this.setBanner(`${data.attackerName} tagged you! Chase the remaining stars!`);
            }
          } else {
            this.setBanner(
              this.mode === 'shadow_hunt'
                ? `${data.targetName} was caught by ${data.attackerName}!`
                : `${data.attackerName} tagged ${data.targetName}!`,
            );
          }
        },
        onRoomMode: (data) => {
          this.latestServerBots = data.bots ?? [];
          if (typeof data.totalOnlinePlayers === 'number') {
            this.totalOnlinePlayers = Math.max(1, data.totalOnlinePlayers);
          }
          this.shadowHuntWaiting = Boolean(data.shadowHuntWaiting);
          this.playerCaught = false;
          this.applyModeVisuals(data.mode);
          this.roundStatus = data.roundStatus;
          this.setRoundClock(data.roundTimeLeft);
          this.roundWinners = [];
          if (data.monster) this.remoteMonster = data.monster;
          const hasTagBots = data.mode === 'tag';
          this.bots.setVisible(hasTagBots && this.latestServerBots.length > 0);
          this.bots.setMonsterVisible(false);
          this.setBanner(
            data.mode === 'shadow_hunt'
              ? data.shadowHuntWaiting
                ? 'SHADOW HUNT — Need 2+ players in room to start! Invite a friend!'
                : 'SHADOW HUNT Active (3:00 Timer) — Stay Quiet & Beware [A] Light!'
              : data.mode === 'comp_tag'
                ? 'Switched to Japan Sakura COMP TAG (2:30 Timer · Real Players Only)!'
                : 'Switched to Japan Sakura TAG (2:30 Timer · AI Active)!',
          );
          this.emitHud();
        },
        onRoundReset: (data) => {
          if (this.mpConnected) {
            this.roundStatus = data.roundStatus;
            this.setRoundClock(data.roundTimeLeft);
            this.roundWinners = [];
            this.playerCaught = false;
            this.shadowHuntWaiting = Boolean(data.shadowHuntWaiting);
            // Everyone starts a round back at spawn. (This used to skip anyone who was IT last round, so after
            // "All Stars Tagged" nobody respawned.) The server names the new IT in its very next snapshot.
            if (this.playerIsLava) {
              this.playerIsLava = false;
              setGorillaAppearance(
                this.playerGorilla,
                this.playerColorHex,
                false,
                data.mode === 'shadow_hunt',
              );
            }
            this.locomotion.reset(this.world.getSpawnPos(data.mode));
            this.setBanner(
              data.mode === 'shadow_hunt'
                ? data.shadowHuntWaiting
                  ? 'Waiting for 2+ players in Shadow Hunt...'
                  : 'New Shadow Hunt Round Started!'
                : 'New Multiplayer Round!',
            );
          }
        },
        onAdminVerified: (ok) => {
          this.isAdmin = ok;
          if (!ok && this.playerBadge === 'admin') {
            this.playerBadge = null;
            setGorillaCosmetics(
              this.playerGorilla,
              this.playerShirt,
              this.playerBadge,
              this.playerBetaBadge,
            );
          }
          this.emitHud();
        },
        onBetaVerified: (ok) => {
          this.isBetaUnlocked = ok;
          this.emitHud();
        },
        onNameUnlocked: () => {
          this.vrUsernameLocked = false;
          try {
            window.localStorage.removeItem(STORAGE_NAME_LOCKED_KEY);
          } catch {}
          this.emitHud();
        },
        onVoiceSignal: (fromId, signal) => {
          void this.voiceChat.handleSignal(fromId, signal);
        },
        onKicked: ({ reason, banned }) => {
          soundEngine.playButtonClick(false);
          this.setBanner(banned ? `BANNED: ${reason}` : `KICKED: ${reason}`);
          this.emitHud();
        },
        onNotice: (message) => {
          this.setBanner(message);
          this.emitHud();
        },
        onError: (msg) => {
          this.setBanner(msg);
          this.emitHud();
        },
      },
    );
    this.multiplayer.nameLocked = this.vrUsernameLocked;
    this.multiplayer.preferredMode = this.mode;
    this.multiplayer.adminToken = this.adminToken;
    this.multiplayer.betaToken = this.betaToken;
    this.multiplayer.shirt = this.playerShirt;
    this.multiplayer.badge = this.playerBadge;
    this.multiplayer.betaBadge = this.playerBetaBadge;
  }

  private bindEvents() {
    window.addEventListener('resize', this.handleResizeBound);
    const dom = this.renderer.domElement;
    dom.addEventListener('webglcontextlost', this.handleWebglLostBound);
    dom.addEventListener('webglcontextrestored', this.handleWebglRestoredBound);
    dom.addEventListener('pointerdown', (e) => {
      if (this.isVrActive || e.button !== 0) return;
      const rect = dom.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      _ndcMouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _ndcMouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _clickRaycaster.setFromCamera(_ndcMouse, this.camera);
      const hitMenu = this.startMenu.handleClickRay(
        _clickRaycaster.ray.origin,
        _clickRaycaster.ray.direction,
        this.buildMenuState(),
        this.getMenuActions(),
      );
      if (hitMenu) {
        soundEngine.playButtonClick(true);
        this.emitHud();
        return;
      }
      const hitBoard = this.houseBoard.handleRay(
        _clickRaycaster.ray.origin,
        _clickRaycaster.ray.direction,
        true,
        this.mpRoster,
        this.isAdmin,
        this.getBoardActions(),
      );
      if (hitBoard) {
        soundEngine.playButtonClick(true);
        this.emitHud();
      }
    });

    this.renderer.xr.addEventListener('sessionstart', () => {
      this.isVrActive = true;
      try {
        this.renderer.xr.setFramebufferScaleFactor(1.15);
      } catch {
        // Ignore unsupported framebuffer scaling
      }
      this.camera.position.set(0, 1.6, 0);
      this.camera.rotation.set(0, 0, 0);
      this.resetPlayerPosition();
      this.playerRig.position.copy(this.locomotion.rigFloorPos);
      this.playerRig.rotation.set(0, this.locomotion.rigYaw, 0);
      this.playerRig.updateMatrixWorld(true);
      this.syncPlayerVisibility();
      this.emitHud();
    });
    this.renderer.xr.addEventListener('sessionend', () => {
      this.isVrActive = false;
      this.startMenu.close();
      this.syncPlayerVisibility();
      this.emitHud();
    });

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'm' || e.key === 'M' || e.key === 'Tab') {
        e.preventDefault();
        this.toggleVrMenu();
      }
    });
  }

  public toggleVrMenu() {
    const anchor =
      this.mode === 'shadow_hunt'
        ? this.world.menuAnchors.hall
        : this.world.menuAnchors.sakura;
    this.startMenu.toggleAt(anchor.pos, anchor.rotY);
    this.emitHud();
  }

  private async checkVrSupport() {
    if (typeof navigator !== 'undefined' && 'xr' in navigator && navigator.xr) {
      try {
        this.vrSupported = await navigator.xr.isSessionSupported('immersive-vr');
      } catch {
        this.vrSupported = false;
      }
      this.emitHud();
    }
  }

  public async enterVr() {
    if (!this.vrSupported || !navigator.xr) return;
    soundEngine.unlock();
    try {
      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      });
      await this.renderer.xr.setSession(session);
    } catch (err) {
      this.setBanner('VR session could not start on this headset');
      console.warn('WebXR session failed:', err);
    }
  }

  public joinRoom(roomId: string) {
    const clean = roomId.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'SAKURA';
    this.multiplayer.joinRoom(clean, this.vrUsername);
    this.emitHud();
  }

  public setMode(mode: GameMode) {
    this.applyModeVisuals(mode);
    this.startRound(mode);
    if (this.mpConnected) {
      this.multiplayer.setRoomMode(mode);
    }
    this.setBanner(
      mode === 'shadow_hunt'
        ? 'Haunted Labyrinth Shadow Hunt (3:00 Timer) — [A] Right Hand = Light!'
        : mode === 'comp_tag'
          ? 'Japan Sakura Comp Tag Active (2:30 Timer · Real Players Only)!'
          : 'Japan Sakura Tag Active (2:30 Timer · AI Active)!',
    );
    this.emitHud();
  }

  private applyModeVisuals(mode: GameMode) {
    const modeChanged = this.mode !== mode;
    this.mode = mode;
    if (this.multiplayer) {
      this.multiplayer.preferredMode = mode;
    }
    this.remotePlayers?.setMode(mode);
    this.lastShadowMonsterFogActive = false;
    this.world.setModeTheme(mode);
    if (mode === 'shadow_hunt') {
      this.world.setMirrorActive(false);
    }
    const menuAnchor =
      mode === 'shadow_hunt' ? this.world.menuAnchors.hall : this.world.menuAnchors.sakura;
    this.startMenu.setAnchor(menuAnchor.pos, menuAnchor.rotY);
    const boardAnchor =
      mode === 'shadow_hunt'
        ? this.world.houseBoardAnchors.hall
        : this.world.houseBoardAnchors.sakura;
    this.houseBoard.setAnchor(boardAnchor.pos, boardAnchor.rotY);

    this.horrorFlashlight.intensity = !this.isVrActive && mode === 'shadow_hunt' ? 0.65 : 0;
    if (modeChanged) {
      this.playerCaught = false;
      this.shadowHuntWaiting = mode === 'shadow_hunt' && (!this.mpConnected || this.mpRoster.length < 2);
      if (mode === 'shadow_hunt') {
        this.flashlightOn = false;
      }
      this.locomotion.reset(this.world.getSpawnPos(mode));
    }
  }

  public toggleFlashlight(haptic?: VrControllerSample['hapticActuator']) {
    this.flashlightOn = !this.flashlightOn;
    soundEngine.playFlashlightClick(this.flashlightOn);
    void haptic?.pulse(0.42, 28);
    this.setBanner(this.flashlightOn ? 'Flashlight: ON' : 'Flashlight: OFF');
    this.emitHud();
  }

  public async toggleVoiceMic() {
    await this.voiceChat.toggleMic();
    if (this.voiceChat.micState === 'active') {
      this.setBanner('Voice Chat Mic: LIVE (3D Spatial)');
    } else if (this.voiceChat.micState === 'muted') {
      this.setBanner('Voice Chat Mic: MUTED');
    } else if (this.voiceChat.lastError) {
      this.setBanner(this.voiceChat.lastError);
    }
    this.emitHud();
  }

  public syncSpeakerMuted(muted: boolean) {
    soundEngine.setMuted(muted);
    this.voiceChat.setSpeakerMuted(muted);
    this.emitHud();
  }

  public setVrUsername(name: string, lockNow = false) {
    if (this.vrUsernameLocked) {
      this.setBanner('Username is locked forever (one-time name policy).');
      this.emitHud();
      return;
    }
    const clean = name.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 20) || 'QuestStar';
    if (RESERVED_DEV_NAMES.has(clean.toLowerCase()) && !this.isAdmin) {
      this.setBanner(`"${clean}" is a reserved Developer name.`);
      this.emitHud();
      return;
    }
    this.vrUsername = clean;
    if (lockNow) {
      this.vrUsernameLocked = true;
    }
    try {
      window.localStorage.setItem(STORAGE_NAME_KEY, clean);
      if (lockNow) {
        window.localStorage.setItem(STORAGE_NAME_LOCKED_KEY, '1');
      }
    } catch {
      // Ignore storage errors
    }
    this.multiplayer.updateMeta(clean, this.playerColorHex, lockNow);
    if (lockNow) {
      this.setBanner(`Username permanently locked as "${clean}".`);
    }
    this.emitHud();
  }

  public setPlayerRgb10(r: number, g: number, b: number) {
    this.setPlayerColor(rgb10ToHex(r, g, b));
  }

  public setPlayerColor(hex: number) {
    this.playerColorHex = hex;
    try {
      window.localStorage.setItem(STORAGE_COLOR_KEY, String(hex));
    } catch {
      // Ignore storage errors
    }
    setGorillaAppearance(
      this.playerGorilla,
      hex,
      this.playerIsLava,
      this.mode === 'shadow_hunt',
    );
    this.multiplayer?.updateMeta(this.vrUsername, hex);
    this.emitHud();
  }

  public toggleShirtCosmetic() {
    if (!this.shirtUnlocked) {
      this.setBanner('Find & press the secret red button behind the stump to unlock BETA Shirt!');
      this.emitHud();
      return;
    }
    this.playerShirt = this.playerShirt === 'beta_tester' ? null : 'beta_tester';
    try {
      window.localStorage.setItem(
        STORAGE_SHIRT_EQUIPPED_KEY,
        this.playerShirt === 'beta_tester' ? '1' : '0',
      );
    } catch {}
    setGorillaCosmetics(
      this.playerGorilla,
      this.playerShirt,
      this.playerBadge,
      this.playerBetaBadge,
    );
    this.multiplayer?.sendCosmetics(this.playerShirt, this.playerBadge, this.playerBetaBadge);
    this.setBanner(
      this.playerShirt === 'beta_tester' ? 'BETA TESTER Shirt Equipped!' : 'Removed BETA TESTER Shirt',
    );
    this.emitHud();
  }

  public toggleBetaBadgeCosmetic() {
    if (!this.isBetaUnlocked) {
      this.setBanner('Enter Beta Code (4465) in Beta drawer to unlock BETA TESTER Badge!');
      this.emitHud();
      return;
    }
    this.playerBetaBadge = !this.playerBetaBadge;
    try {
      window.localStorage.setItem(
        STORAGE_BETA_BADGE_EQUIPPED_KEY,
        this.playerBetaBadge ? '1' : '0',
      );
    } catch {}
    setGorillaCosmetics(
      this.playerGorilla,
      this.playerShirt,
      this.playerBadge,
      this.playerBetaBadge,
    );
    this.multiplayer?.sendCosmetics(this.playerShirt, this.playerBadge, this.playerBetaBadge);
    this.setBanner(
      this.playerBetaBadge ? 'BETA TESTER Badge Equipped!' : 'Removed BETA TESTER Badge',
    );
    this.emitHud();
  }

  public toggleAdminBadgeCosmetic() {
    if (!this.isAdmin) {
      this.setBanner('Owner AdMiN passcode required first!');
      this.emitHud();
      return;
    }
    this.playerBadge = this.playerBadge === 'admin' ? null : 'admin';
    try {
      window.localStorage.setItem(
        STORAGE_ADMIN_BADGE_EQUIPPED_KEY,
        this.playerBadge === 'admin' ? '1' : '0',
      );
    } catch {}
    setGorillaCosmetics(
      this.playerGorilla,
      this.playerShirt,
      this.playerBadge,
      this.playerBetaBadge,
    );
    this.multiplayer?.sendCosmetics(this.playerShirt, this.playerBadge, this.playerBetaBadge);
    this.setBanner(
      this.playerBadge === 'admin'
        ? 'AdMiN Badge & AdMiN Stick Equipped!'
        : 'Removed AdMiN Badge & Stick',
    );
    this.emitHud();
  }

  public togglePeerMute(peerId: string) {
    const next = !this.voiceChat.isPeerMuted(peerId);
    this.voiceChat.setPeerMuted(peerId, next);
    this.mpRoster = this.mpRoster.map((p) =>
      p.id === peerId ? { ...p, mutedBySelf: next } : p,
    );
    this.emitHud();
  }

  public reportPlayer(targetId: string, targetName: string) {
    this.multiplayer?.reportPlayer(targetId, 'Player Board Report');
    this.setBanner(`Reported ${targetName}.`);
    this.emitHud();
  }

  public adminActionPlayer(targetId: string, targetName: string, action: 'kick' | 'ban') {
    if (!this.isAdmin) {
      this.setBanner('Owner AdMiN required for Kick/Ban!');
      this.emitHud();
      return;
    }
    this.multiplayer?.adminAction(targetId, action);
    this.setBanner(`AdMiN ${action.toUpperCase()} sent for ${targetName}.`);
    this.emitHud();
  }

  public resetPlayerPosition() {
    this.locomotion.reset(this.world.getSpawnPos(this.mode));
    this.setBanner(
      this.mode === 'shadow_hunt' ? 'Returned to Airlock Spawn' : 'Returned to Start Hub',
    );
  }

  private syncPlayerVisibility() {
    // Keep torso & chest visible below eye level so body + rare shirt/badge move & turn with you!
    this.playerGorilla.torsoMesh.visible = true;
    this.playerGorilla.chestMesh.visible = true;
    this.playerGorilla.headGroup.visible = false;
  }

  /**
   * Sync the round countdown to a known value (from the server or a local round start).
   * `soft` = a routine 20Hz server snapshot: nudge the clock toward the server's value instead of snapping to it,
   * so network jitter never makes the displayed seconds flicker. Big differences still snap immediately.
   */
  private setRoundClock(timeLeftSec: number, nextRoundInSec = 0, soft = false) {
    const nowMs = performance.now();
    const t = Number.isFinite(timeLeftSec) ? Math.max(0, timeLeftSec) : 0;
    const nextT = Number.isFinite(nextRoundInSec) ? Math.max(0, nextRoundInSec) : 0;
    const softAnchor = (deadlineMs: number, targetSec: number) => {
      const diff = targetSec - (deadlineMs - nowMs) / 1000;
      if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || Math.abs(diff) > 0.35) {
        return nowMs + targetSec * 1000;
      }
      return deadlineMs + diff * 100; // close 10% of the gap per snapshot
    };
    this.roundDeadlineMs =
      soft && this.roundStatus === 'active' ? softAnchor(this.roundDeadlineMs, t) : nowMs + t * 1000;
    this.nextRoundDeadlineMs =
      soft && this.roundStatus !== 'active'
        ? softAnchor(this.nextRoundDeadlineMs, nextT)
        : nowMs + nextT * 1000;
    this.roundTimeLeft =
      this.roundStatus === 'active' ? Math.max(0, (this.roundDeadlineMs - nowMs) / 1000) : t;
  }

  /** Advance the countdown from the wall clock so it stays smooth and correct between server updates. */
  private tickRoundClock() {
    if (this.roundStatus === 'active') {
      this.roundTimeLeft = Math.max(0, (this.roundDeadlineMs - performance.now()) / 1000);
    }
  }

  /** Seconds until the next round starts while the current one is over (0 while a round is running). */
  private getNextRoundIn(): number {
    if (this.roundStatus === 'active') return 0;
    if (this.mpConnected) {
      return Math.max(0, (this.nextRoundDeadlineMs - performance.now()) / 1000);
    }
    return Math.max(0, this.roundResetDelay);
  }

  private startRound(mode: GameMode) {
    this.tagsCount = 0;
    this.roundStatus = 'active';
    this.setRoundClock(mode === 'shadow_hunt' ? 180 : 150);
    this.roundWinners = [];
    this.roundResetDelay = 0;
    this.playerCaught = false;
    this.shadowHuntWaiting = mode === 'shadow_hunt' && (!this.mpConnected || this.mpRoster.length < 2);

    this.locomotion.reset(this.world.getSpawnPos(mode));
    this.playerIsLava = false;
    setGorillaAppearance(this.playerGorilla, this.playerColorHex, false, mode === 'shadow_hunt');

    this.bots.setMonsterVisible(false);
    if (!this.mpConnected) {
      if (mode === 'tag') {
        this.bots.setVisible(true);
        this.bots.resetAll(0);
      } else {
        this.bots.setVisible(false);
      }
    } else {
      this.bots.setVisible(mode === 'tag' && this.latestServerBots.length > 0);
    }
    this.emitHud();
  }

  private setBanner(text: string) {
    this.lastEventText = text;
    this.eventBannerTimer = 3.4;
  }

  private spawnImpactPulse(pos: THREE.Vector3, normal: THREE.Vector3, colorHex: number, scale = 1.0) {
    const pulse = this.pulsePool[this.pulseIndex];
    this.pulseIndex = (this.pulseIndex + 1) % this.pulsePool.length;
    pulse.life = pulse.maxLife;
    pulse.mesh.visible = true;
    pulse.mesh.position.copy(pos).addScaledVector(normal, 0.03);
    _tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    pulse.mesh.quaternion.copy(_tmpQuat);
    pulse.mesh.scale.setScalar(0.55 * scale);
    const mat = pulse.mesh.material as THREE.MeshBasicMaterial;
    mat.color.setHex(colorHex);
    mat.opacity = 0.85;
  }

  private onResize() {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private startLoop() {
    if (this.isSoftwareGl) {
      const afterDraw = (cb: () => void) => {
        const gl = this.renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
        gl.flush();
        const poll = () => {
          if (this.disposed) return;
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            this.frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            this.frameId = window.setTimeout(cb, 80);
          }
        };
        this.frameId = window.setTimeout(poll, 5);
      };

      const tick = () => {
        if (this.disposed) return;
        const dt = Math.min(this.clock.getDelta(), 0.05);
        this.updateFrame(dt);
        this.renderStartMirror(dt);
        this.renderer.render(this.scene, this.camera);
        afterDraw(tick);
      };
      this.frameId = window.requestAnimationFrame(tick);
    } else {
      this.renderer.setAnimationLoop(() => {
        if (this.disposed) return;
        const dt = Math.min(this.clock.getDelta(), 0.05);
        this.updateFrame(dt);
        this.renderStartMirror(dt);
        this.renderer.render(this.scene, this.camera);
      });
    }
  }

  private renderStartMirror(dt: number) {
    if (this.mode !== 'tag' && this.mode !== 'comp_tag') {
      this.world.setMirrorActive(false);
      return;
    }

    if (this.isVrActive) {
      this.mirrorEyePos.copy(_vrHeadWorldPos);
    } else {
      this.mirrorEyePos.copy(this.camera.position);
    }

    const mPos = this.world.mirrorPlanePos;
    // Only render mirror when player is in front of it and within 10 meters (100 m^2)
    const inFrontWithin10m =
      this.mirrorEyePos.x < mPos.x - 0.1 && this.mirrorEyePos.distanceToSquared(mPos) <= 100.0;
    this.world.setMirrorActive(inFrontWithin10m);
    if (!inFrontWithin10m) {
      this.mirrorPassAccum = 1.0;
      return;
    }

    this.mirrorPassAccum += dt;
    const interval = this.isSoftwareGl ? 0.14 : 0.025;
    if (this.mirrorPassAccum < interval) return;
    this.mirrorPassAccum = 0;

    // Exact virtual reflected eye & off-axis planar projection onto the 3.35m x 2.75m mirror glass
    const mirrorX = mPos.x;
    const distToMirror = Math.max(0.18, mirrorX - this.mirrorEyePos.x);
    this.mirrorCam.position.set(
      2 * mirrorX - this.mirrorEyePos.x,
      this.mirrorEyePos.y,
      this.mirrorEyePos.z,
    );
    this.mirrorCam.up.set(0, 1, 0);
    this.mirrorCam.lookAt(this.mirrorEyePos.x, this.mirrorEyePos.y, this.mirrorEyePos.z);
    this.mirrorCam.updateMatrixWorld(true);

    const near = Math.max(0.05, distToMirror - 0.02);
    const scale = near / distToMirror;
    const halfW = 3.35 * 0.5;
    const halfH = 2.75 * 0.5;
    const left = -(mPos.z + halfW - this.mirrorEyePos.z) * scale;
    const right = -(mPos.z - halfW - this.mirrorEyePos.z) * scale;
    const bottom = (mPos.y - halfH - this.mirrorEyePos.y) * scale;
    const top = (mPos.y + halfH - this.mirrorEyePos.y) * scale;
    this.mirrorCam.projectionMatrix.makePerspective(left, right, top, bottom, near, 120);
    this.mirrorCam.projectionMatrixInverse.copy(this.mirrorCam.projectionMatrix).invert();

    const prevXrEnabled = this.renderer.xr.enabled;
    const prevTarget = this.renderer.getRenderTarget();
    const prevHeadVisible = this.playerGorilla.headGroup.visible;
    const prevShadowAutoUpdate = this.renderer.shadowMap.autoUpdate;

    this.renderer.xr.enabled = false;
    this.renderer.shadowMap.autoUpdate = false;
    this.playerGorilla.headGroup.visible = true;
    this.playerGorilla.root.updateMatrixWorld(true);
    this.world.setMirrorVisibleForPass(false);
    this.renderer.setRenderTarget(this.mirrorRt);
    this.renderer.setScissorTest(false);
    this.renderer.clear();
    this.renderer.render(this.scene, this.mirrorCam);

    this.renderer.setRenderTarget(prevTarget);
    this.world.setMirrorVisibleForPass(true);
    this.playerGorilla.headGroup.visible = prevHeadVisible;
    this.renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
    this.renderer.xr.enabled = prevXrEnabled;
  }

  private sampleTrackedVrHand(
    tracked: TrackedXrHand | null,
    fallbackRay: THREE.XRTargetRaySpace,
    fallbackGrip: THREE.XRGripSpace,
    outPos: THREE.Vector3,
  ) {
    const rayController = tracked?.rayController ?? fallbackRay;
    const gripController = tracked?.gripController ?? fallbackGrip;
    const gp = tracked?.inputSource?.gamepad;
    let hapticActuator: VrControllerSample['hapticActuator'];
    let gripping = false;
    let triggerPressed = false;
    let stickX = 0;
    let stickPressed = false;
    let facePrimaryPressed = false;
    let faceSecondaryPressed = false;

    if (gp) {
      const act = (
        gp as unknown as {
          hapticActuators?: { pulse: (v: number, d: number) => Promise<boolean> }[];
        }
      ).hapticActuators?.[0];
      if (act) hapticActuator = act;

      triggerPressed = Boolean(gp.buttons[0]?.pressed);
      gripping = Boolean(gp.buttons[0]?.pressed || gp.buttons[1]?.pressed);
      stickPressed = Boolean(gp.buttons[3]?.pressed);
      facePrimaryPressed = Boolean(gp.buttons[4]?.pressed);
      faceSecondaryPressed = Boolean(gp.buttons[5]?.pressed);
      stickX = gp.axes[2] ?? gp.axes[0] ?? 0;
    }

    // Physical Grip space matches actual Quest controller hand position; fall back to ray space if grip pose unavailable
    const hasGripPose =
      gripController.position.lengthSq() > 0.0004 && Number.isFinite(gripController.position.x);
    const hasRayPose =
      rayController.position.lengthSq() > 0.0004 && Number.isFinite(rayController.position.x);
    if (hasGripPose) {
      outPos.copy(gripController.position);
    } else if (hasRayPose) {
      outPos.copy(rayController.position);
    } else {
      outPos.set(0, 0, 0);
    }

    return {
      rayController,
      sample: {
        active: hasGripPose || hasRayPose,
        localPos: outPos,
        gripping,
        hapticActuator,
      },
      triggerPressed,
      stickX,
      stickPressed,
      facePrimaryPressed,
      faceSecondaryPressed,
    };
  }

  private buildMenuState() {
    const hasTagBots = this.mode === 'tag';
    const totalStars = this.mpConnected
      ? 1 + this.remotePlayers.getCount() + (hasTagBots ? this.latestServerBots.length : 0)
      : hasTagBots
        ? 1 + this.bots.bots.length
        : 1;
    const survivorsCount = this.mpConnected
      ? this.mpRoster.filter((p) => !p.isLava).length +
        (hasTagBots ? this.latestServerBots.filter((b) => !b.isLava).length : 0)
      : (this.playerIsLava ? 0 : 1) +
        (hasTagBots ? this.bots.bots.filter((b) => !b.isLava).length : 0);
    const starsOnline = 1 + this.remotePlayers.getCount();
    const totalOnlinePlayers = this.mpConnected
      ? Math.max(starsOnline, this.totalOnlinePlayers)
      : 1;

    return {
      vrUsername: this.vrUsername,
      roomId: this.roomId,
      mode: this.mode,
      playerIsLava: this.playerIsLava,
      survivorsCount,
      totalStars,
      starsOnline,
      maxRoomPlayers: this.maxRoomPlayers,
      totalOnlinePlayers,
      roundTimeLeft: this.roundTimeLeft,
      colorHex: this.playerColorHex,
      muted: soundEngine.isMuted(),
      micState: this.voiceChat.micState,
      loudness: this.effectiveLoudness,
      tooLoud: this.tooLoud,
      shirt: this.playerShirt,
      shirtUnlocked: this.shirtUnlocked,
      badge: this.playerBadge,
      isAdmin: this.isAdmin,
      betaBadge: this.playerBetaBadge,
      isBetaUnlocked: this.isBetaUnlocked,
    };
  }

  private getMenuActions() {
    return {
      onSelectColor: (hex: number) => this.setPlayerColor(hex),
      onJoinRoom: (room: string) => this.joinRoom(room),
      onSelectMode: (mode: GameMode) => this.setMode(mode),
      onToggleShirt: () => this.toggleShirtCosmetic(),
      onToggleBetaBadge: () => this.toggleBetaBadgeCosmetic(),
      onToggleAdminBadge: () => this.toggleAdminBadgeCosmetic(),
      onReturnToHub: () => this.resetPlayerPosition(),
      onToggleMic: () => {
        void this.toggleVoiceMic();
      },
      onToggleMute: () => {
        this.syncSpeakerMuted(!soundEngine.isMuted());
      },
    };
  }

  private getBoardActions() {
    return {
      onTogglePeerMute: (id: string) => this.togglePeerMute(id),
      onReportPlayer: (id: string, name: string) => this.reportPlayer(id, name),
      onAdminAction: (id: string, name: string, action: 'kick' | 'ban') =>
        this.adminActionPlayer(id, name, action),
    };
  }

  private checkWorldButtonPresses(
    leftHaptic?: VrControllerSample['hapticActuator'],
    rightHaptic?: VrControllerSample['hapticActuator'],
  ) {
    for (const btn of this.world.buttons) {
      if (btn.modeFilter === 'sakura' && this.mode === 'shadow_hunt') continue;
      if (btn.modeFilter === 'shadow_hunt' && this.mode !== 'shadow_hunt') continue;
      if (btn.cooldown > 0) continue;

      const dLeft = this.locomotion.leftHand.worldPos.distanceTo(btn.worldPos);
      const dRight = this.locomotion.rightHand.worldPos.distanceTo(btn.worldPos);
      const hitLeft = dLeft < btn.radius;
      const hitRight = dRight < btn.radius;
      if (!hitLeft && !hitRight) continue;

      btn.cooldown = 0.75;
      btn.pressAnim = 1.0;
      const h = hitLeft ? leftHaptic : rightHaptic;

      if (btn.id === 'beta_shirt') {
        this.shirtUnlocked = true;
        this.playerShirt = this.playerShirt === 'beta_tester' ? null : 'beta_tester';
        try {
          window.localStorage.setItem(STORAGE_SHIRT_UNLOCKED_KEY, '1');
          window.localStorage.setItem(
            STORAGE_SHIRT_EQUIPPED_KEY,
            this.playerShirt === 'beta_tester' ? '1' : '0',
          );
        } catch {}
        setGorillaCosmetics(
          this.playerGorilla,
          this.playerShirt,
          this.playerBadge,
          this.playerBetaBadge,
        );
        this.multiplayer?.sendCosmetics(
          this.playerShirt,
          this.playerBadge,
          this.playerBetaBadge,
        );
        soundEngine.playButtonClick(true);
        this.spawnImpactPulse(btn.worldPos, _up, 0xef4444, 1.3);
        this.setBanner(
          this.playerShirt === 'beta_tester'
            ? 'Unlocked & Equipped BETA TESTER Shirt!'
            : 'Removed BETA TESTER Shirt (See Cosmetics in Menu)',
        );
        void h?.pulse(0.75, 65);
        this.emitHud();
      } else if (btn.id === 'menu_button') {
        this.toggleVrMenu();
        soundEngine.playButtonClick(this.startMenu.open);
        this.spawnImpactPulse(btn.worldPos, _up, 0xf59e0b, 1.3);
        void h?.pulse(0.65, 50);
        this.emitHud();
      }
    }
  }

  private updateFrame(dt: number) {
    this.elapsedTime += dt;
    this.world.updateWorldEffects(this.elapsedTime, dt);
    this.impactNoiseLevel = Math.max(0, this.impactNoiseLevel - dt * 1.15);

    if (this.eventBannerTimer > 0) {
      this.eventBannerTimer -= dt;
      if (this.eventBannerTimer <= 0) {
        this.lastEventText = null;
      }
    }

    if (this.wristWinnerTimer > 0) {
      this.wristWinnerTimer = Math.max(0, this.wristWinnerTimer - dt);
    }

    const powerScale = (this.playerIsLava ? 1.12 : 1.0) * this.armPower;

    if (this.isVrActive) {
      const leftData = this.sampleTrackedVrHand(
        this.trackedLeftHand,
        this.xrController0,
        this.xrGrip0,
        _leftVrPos,
      );
      const rightData = this.sampleTrackedVrHand(
        this.trackedRightHand,
        this.xrController1,
        this.xrGrip1,
        _rightVrPos,
      );

      // Read HMD pose directly in local-floor rig space from xrCam (cyclopean midpoint when stereo)
      // IMPORTANT: Never call xrCam.updateMatrixWorld(true)! xrCam.parent is null, so calling it
      // overwrites xrCam.matrixWorld with local-floor coordinates and erases playerRig.matrixWorld.
      const xrCam = this.renderer.xr.getCamera();
      if (xrCam.cameras && xrCam.cameras.length >= 2) {
        _vrHeadPos
          .copy(xrCam.cameras[0].position)
          .add(xrCam.cameras[1].position)
          .multiplyScalar(0.5);
      } else {
        _vrHeadPos.copy(xrCam.position);
      }
      if (!Number.isFinite(_vrHeadPos.x) || _vrHeadPos.lengthSq() < 0.0025) {
        _vrHeadPos.set(0, 1.55, 0);
      }

      _vrHeadEuler.setFromQuaternion(xrCam.quaternion, 'YXZ');
      this.headPitch = THREE.MathUtils.clamp(_vrHeadEuler.x, -1.35, 1.35);
      this.headRoll = THREE.MathUtils.clamp(_vrHeadEuler.z, -0.85, 0.85);

      const vrFrame: VrInputFrame = {
        headLocalPos: _vrHeadPos,
        headLocalYaw: _vrHeadEuler.y,
        left: leftData.sample,
        right: rightData.sample,
        turnStickX: rightData.stickX,
      };

      this.locomotion.stepVr(dt, this.world, vrFrame, this.locomotionStyle, powerScale);
      this.playerRig.position.copy(this.locomotion.rigFloorPos);
      this.playerRig.rotation.set(0, this.locomotion.rigYaw, 0);
      this.playerRig.updateMatrixWorld(true);

      // Re-sync XR camera matrixWorld with stepped playerRig (without overwriting xrCam.matrixWorld)
      if (this.renderer.xr.isPresenting) {
        this.renderer.xr.updateCamera(this.camera);
      }

      _vrHeadWorldPos.copy(_vrHeadPos).applyMatrix4(this.playerRig.matrixWorld);
      _tmpQuat.setFromAxisAngle(_up, this.locomotion.rigYaw);
      _vrHeadWorldQuat.copy(_tmpQuat).multiply(xrCam.quaternion);
      if (_vrHeadWorldPos.lengthSq() < 0.05 || !Number.isFinite(_vrHeadWorldPos.x)) {
        _vrHeadWorldPos.set(
          this.locomotion.bodyPos.x,
          this.locomotion.bodyPos.y + 0.48,
          this.locomotion.bodyPos.z,
        );
        _vrHeadWorldQuat.setFromAxisAngle(_up, this.locomotion.headYaw);
      }

      const menuBtn = leftData.faceSecondaryPressed || leftData.stickPressed;
      if (menuBtn && !this.prevVrMenuBtn) {
        this.toggleVrMenu();
      }
      this.prevVrMenuBtn = menuBtn;

      // Press A on Right Controller to toggle flashlight ON/OFF!
      const flashlightBtn = rightData.facePrimaryPressed;
      if (flashlightBtn && !this.prevVrFlashlightBtn) {
        this.toggleFlashlight(rightData.sample.hapticActuator);
      }
      this.prevVrFlashlightBtn = flashlightBtn;

      // Press X on Left Controller to return to Start Hub / Airlock Spawn
      const resetBtn = leftData.facePrimaryPressed;
      if (resetBtn && !this.prevVrResetBtn) {
        this.resetPlayerPosition();
      }
      this.prevVrResetBtn = resetBtn;

      // Press B on Right Controller to toggle AdMiN Stick mode (KICK / BAN)
      const adminToggleBtn = rightData.faceSecondaryPressed;
      if (adminToggleBtn && !this.prevVrAdminToggleBtn && this.isAdmin && this.playerBadge === 'admin') {
        this.adminStickMode = this.adminStickMode === 'kick' ? 'ban' : 'kick';
        soundEngine.playButtonClick(true);
        this.setBanner(`AdMiN Stick Mode: ${this.adminStickMode.toUpperCase()}`);
      }
      this.prevVrAdminToggleBtn = adminToggleBtn;

      // Aim direction & origin of right ray controller
      rightData.rayController.updateMatrixWorld(true);
      _rayMatrix.extractRotation(rightData.rayController.matrixWorld);
      _rightRayOrigin.setFromMatrixPosition(rightData.rayController.matrixWorld);
      _rightAimDir.set(0, 0, -1).applyMatrix4(_rayMatrix).normalize();
      this.rightHandDir.copy(_rightAimDir);

      const rightTriggerJustPressed = rightData.triggerPressed && !this.prevVrRightTrigger;
      this.prevVrRightTrigger = rightData.triggerPressed;

      if (this.startMenu.open) {
        this.startMenu.updateInteraction(
          rightData.rayController,
          rightTriggerJustPressed,
          this.buildMenuState(),
          this.getMenuActions(),
        );
      } else {
        this.startMenu.updateInteraction(null, false, this.buildMenuState(), this.getMenuActions());
      }

      const hitHouseBoard = this.houseBoard.handleRay(
        _rightRayOrigin,
        _rightAimDir,
        rightTriggerJustPressed && !this.startMenu.open,
        this.mpRoster,
        this.isAdmin,
        this.getBoardActions(),
      );
      if (hitHouseBoard) {
        soundEngine.playButtonClick(true);
        void rightData.sample.hapticActuator?.pulse(0.6, 45);
      }

      // AdMiN Stick targeting remote Stars when AdMiN badge is equipped
      if (this.isAdmin && this.playerBadge === 'admin') {
        const hitStar = this.remotePlayers.raycastTarget(_rightRayOrigin, _rightAimDir, 28);
        this.adminStickTarget = hitStar ? { id: hitStar.id, name: hitStar.name } : null;
        if (
          rightTriggerJustPressed &&
          !this.startMenu.open &&
          !hitHouseBoard &&
          this.adminStickTarget
        ) {
          this.adminActionPlayer(
            this.adminStickTarget.id,
            this.adminStickTarget.name,
            this.adminStickMode,
          );
          soundEngine.playButtonClick(true);
          void rightData.sample.hapticActuator?.pulse(0.9, 80);
        }
      } else {
        this.adminStickTarget = null;
      }

      // Check pressable in-world 3D buttons (BETA TESTER shirt behind stump & Start Menu button)
      this.checkWorldButtonPresses(leftData.sample.hapticActuator, rightData.sample.hapticActuator);
    } else {
      this.adminStickTarget = null;
      this.headPitch = 0;
      this.headRoll = 0;
      this.horrorFlashlight.intensity = this.mode === 'shadow_hunt' ? 0.65 : 0;
      this.playerRig.position.set(0, 0, 0);
      this.playerRig.rotation.set(0, 0, 0);
      const sway = Math.sin(this.elapsedTime * 0.22) * 1.6;
      if (this.mode === 'shadow_hunt') {
        _camDesired.set(sway, 2.8, 86.5);
        _camTarget.set(0, 1.6, 56.0);
      } else {
        _camDesired.set(sway, 11.4, 59.5);
        _camTarget.set(-2.0, 5.5, -6.0);
      }
      this.camera.position.copy(_camDesired);
      this.camera.lookAt(_camTarget);
      _rightAimDir
        .set(-Math.sin(this.locomotion.headYaw), -0.08, -Math.cos(this.locomotion.headYaw))
        .normalize();
      this.rightHandDir.copy(_rightAimDir);

      _vrHeadWorldPos.copy(this.camera.position);
      _vrHeadWorldQuat.copy(this.camera.quaternion);

      if (this.startMenu.open) {
        this.startMenu.updateInteraction(null, false, this.buildMenuState(), this.getMenuActions());
      }
    }

    for (const ev of this.locomotion.impactEvents) {
      if (ev.intensity > 0.72) {
        this.impactNoiseLevel = Math.min(0.48, Math.max(this.impactNoiseLevel, ev.intensity * 0.36));
      } else if (ev.intensity > 0.42) {
        this.impactNoiseLevel = Math.min(0.24, Math.max(this.impactNoiseLevel, ev.intensity * 0.14));
      }
      const col = this.playerIsLava
        ? this.mode === 'shadow_hunt'
          ? 0xdc2626
          : 0xff7b29
        : ev.surface === 'wood'
          ? 0xfde68a
          : ev.surface === 'leaves'
            ? 0xf9a8d4
            : 0xf8fafc;
      this.spawnImpactPulse(ev.position, ev.normal, col, ev.intensity);
    }

    soundEngine.updateWind(this.isVrActive ? this.locomotion.speed : 0);
    this.skyDome.position.copy(
      this.isVrActive ? this.locomotion.bodyPos : this.world.getSpawnPos(this.mode),
    );

    // Pose Player's Star Torso, Moving Head (Yaw/Pitch/Roll), Hands & Right-Hand Flashlight!
    const torsoLeanX = THREE.MathUtils.clamp(this.headPitch * 0.12, -0.14, 0.12);
    this.playerGorilla.root.position.copy(this.locomotion.bodyPos);
    this.playerGorilla.root.rotation.set(0, this.locomotion.headYaw, 0);
    this.playerGorilla.bodyPivot.rotation.x = torsoLeanX;
    this.playerGorilla.headGroup.rotation.set(
      this.headPitch - torsoLeanX,
      0,
      this.headRoll,
    );
    poseGorillaArmToWorldTarget(this.playerGorilla, 'left', this.locomotion.leftHand.worldPos);
    poseGorillaArmToWorldTarget(this.playerGorilla, 'right', this.locomotion.rightHand.worldPos);
    poseGorillaFlashlight(
      this.playerGorilla,
      this.flashlightOn,
      this.locomotion.rightHand.worldPos,
      this.rightHandDir,
    );

    // Enforce 5-meter max vision fog & through-wall Noise / Light reveals when local player is Shadow Monster
    const isShadowMonsterLocal =
      this.mode === 'shadow_hunt' &&
      this.playerIsLava &&
      this.roundStatus === 'active' &&
      !this.shadowHuntWaiting;
    if (isShadowMonsterLocal) {
      if (!this.lastShadowMonsterFogActive) {
        this.scene.fog = new THREE.Fog(0x010104, 1.0, 5.0);
        this.lastShadowMonsterFogActive = true;
      }
    } else if (this.lastShadowMonsterFogActive) {
      this.lastShadowMonsterFogActive = false;
      this.world.setModeTheme(this.mode);
    }

    const listenerPos = this.isVrActive ? _vrHeadWorldPos : this.camera.position;
    const listenerQuat = this.isVrActive ? _vrHeadWorldQuat : this.camera.quaternion;
    this.remotePlayers.update(dt, {
      active: isShadowMonsterLocal,
      eyePos: listenerPos,
      world: this.world,
    });

    const speakingMap = this.voiceChat.updateSpatialAudio(
      listenerPos,
      listenerQuat,
      (peerId) => this.remotePlayers.getAvatarPosition(peerId),
    );
    this.remotePlayers.setLocalSpeaking(speakingMap);

    // Compute live loudness for wrist watch meter & Monster sound reveal (>= 0.30)
    this.effectiveLoudness = Math.min(1, Math.max(this.voiceChat.localLoudness, this.impactNoiseLevel));
    this.tooLoud = this.effectiveLoudness >= 0.30;

    this.noiseEmitAccum += dt;
    if (
      this.noiseEmitAccum >= 0.1 &&
      this.mpConnected &&
      (this.voiceChat.micState === 'active' ||
        this.effectiveLoudness > 0.04 ||
        Math.abs(this.effectiveLoudness - this.lastSentLoudness) > 0.04)
    ) {
      this.noiseEmitAccum = 0;
      this.lastSentLoudness = this.effectiveLoudness;
      this.multiplayer.sendVoiceState(
        this.voiceChat.micState === 'active',
        this.voiceChat.localLoudness > 0.14,
        this.effectiveLoudness,
      );
    }

    this.poseEmitAccum += dt;
    this.desktopPoseAccum += dt;
    if (this.mpConnected && ((this.isVrActive && this.poseEmitAccum >= 0.05) || (!this.isVrActive && this.desktopPoseAccum >= 0.25))) {
      this.poseEmitAccum = 0;
      this.desktopPoseAccum = 0;
      this.multiplayer.sendPose(
        this.locomotion.bodyPos,
        this.locomotion.headYaw,
        this.headPitch,
        this.headRoll,
        this.locomotion.leftHand.worldPos,
        this.locomotion.rightHand.worldPos,
        this.rightHandDir,
        this.flashlightOn,
      );
    }

    this.bots.setMonsterVisible(false);
    if (!this.mpConnected) {
      if (this.mode === 'tag') {
        this.bots.setVisible(true);
        this.bots.update(
          dt,
          this.world,
          this.locomotion.bodyPos,
          this.playerIsLava,
          this.isVrActive && this.roundStatus === 'active',
          this.locomotion.speed,
          false,
        );
        if (this.isVrActive) {
          this.stepTagMode(dt);
        }
      } else if (this.mode === 'comp_tag') {
        // Comp Tag has NO AI bots — waits cleanly for 2+ multiplayer players!
        this.bots.setVisible(false);
        this.roundStatus = 'active';
        this.setRoundClock(150);
      } else {
        // Shadow Hunt has NO AI — waits cleanly for 2+ multiplayer players!
        this.bots.setVisible(false);
        this.roundStatus = 'active';
        this.setRoundClock(180);
        this.shadowHuntWaiting = true;
      }
    } else {
      this.tickRoundClock();
      if (this.mode === 'tag') {
        this.bots.syncServerBots(this.latestServerBots, dt);
      } else {
        this.bots.setVisible(false);
      }
    }

    for (const p of this.pulsePool) {
      if (!p.mesh.visible) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
      } else {
        const t = 1 - p.life / p.maxLife;
        p.mesh.scale.setScalar(0.6 + t * 1.45);
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.78;
      }
    }

    // Update 3D Wrist Watch, Start House Player Board & Room Roster Scoreboard
    this.display3dAccum += dt;
    if (this.display3dAccum >= 0.12) {
      this.display3dAccum = 0;
      const alt = this.locomotion.altitude;
      const hasTagBots = this.mode === 'tag';

      const survivors = this.mpConnected
        ? this.mpRoster.filter((p) => !p.isLava && !p.caught).length +
          (hasTagBots ? this.latestServerBots.filter((b) => !b.isLava).length : 0)
        : (this.playerIsLava || this.playerCaught ? 0 : 1) +
          (hasTagBots ? this.bots.bots.filter((b) => !b.isLava).length : 0);
      const total = this.mpConnected
        ? 1 +
          this.remotePlayers.getCount() +
          (hasTagBots ? this.latestServerBots.length : 0)
        : hasTagBots
          ? 1 + this.bots.bots.length
          : 1;

      updateWristWatch(
        this.playerGorilla,
        this.locomotion.speed,
        alt,
        this.playerIsLava || this.playerCaught,
        this.mode,
        this.effectiveLoudness,
        this.tooLoud,
        {
          timeLeftSec: this.roundTimeLeft,
          nextRoundIn: this.getNextRoundIn(),
          survivorsLeft: survivors,
          totalPlayers: total,
          winnerNames: this.wristWinnerNames,
          showWinnerPopup: this.wristWinnerTimer > 0,
        },
      );

      this.houseBoard.redrawIfDue(this.roomId, this.mpRoster, this.isAdmin);

      const starsOnline = 1 + this.remotePlayers.getCount();
      const totalOnlinePlayers = this.mpConnected
        ? Math.max(starsOnline, this.totalOnlinePlayers)
        : 1;
      const nextRoundIn = this.getNextRoundIn();
      const timeStr =
        nextRoundIn > 0.05
          ? `NEXT ROUND ${Math.ceil(nextRoundIn - 1e-6)}s`
          : formatRoundTime(this.roundTimeLeft);

      const playersList = this.mpConnected
        ? this.mpRoster.map((p) => ({
            name: p.name,
            isLava: p.isLava,
            isSelf: p.isSelf,
            isAdmin: p.badge === 'admin',
            isBeta: p.betaBadge,
          }))
        : [
            {
              name: this.vrUsername,
              isLava: this.playerIsLava,
              isSelf: true,
              isAdmin: this.isAdmin && this.playerBadge === 'admin',
              isBeta: this.playerBetaBadge,
            },
          ];

      this.world.updateScoreboard({
        mode: this.mode,
        vrUsername: this.vrUsername,
        roomCode: this.roomId,
        statusLine: `STARS ONLINE ${starsOnline}/${this.maxRoomPlayers} · IN GAME ${totalOnlinePlayers} · ${timeStr}`,
        metaLine:
          this.mode === 'shadow_hunt'
            ? this.shadowHuntWaiting || !this.mpConnected || starsOnline < 2
              ? `WAITING FOR 2+ PLAYERS TO START (${starsOnline}/2) · NO AI`
              : this.playerIsLava
                ? `YOU ARE THE MONSTER (5m VISION) · HUNT NOISE & LIGHTS`
                : this.tooLoud
                  ? 'WARNING: TOO LOUD! MONSTER SEES YOU THROUGH WALLS!'
                  : `SURVIVORS ${survivors}/${total} · 3:00 Timer · Hide in Dark Rooms`
            : this.mode === 'comp_tag'
              ? !this.mpConnected || starsOnline < 2
                ? `COMP TAG: WAITING FOR 2+ PLAYERS (${starsOnline}/2) · NO AI`
                : `${survivors}/${total} LEFT · 2:30 Timer · Real Players Only`
              : `${survivors}/${total} LEFT · 2:30 Timer · AI Active`,
        hintLine: 'Menu Button = RGB & Cosmetics · Start House = Report/Mute · [A] Light',
        playersList,
      });
    }

    this.hudEmitAccum += dt;
    if (this.hudEmitAccum >= 0.05) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }
  }

  private stepTagMode(dt: number) {
    const activeTagMode: GameMode = this.mode === 'comp_tag' ? 'comp_tag' : 'tag';
    if (this.roundStatus !== 'active') {
      this.roundResetDelay -= dt;
      if (this.roundResetDelay <= 0) {
        this.startRound(activeTagMode);
      }
      return;
    }

    this.tickRoundClock();

    const tagDistSq = 1.25 * 1.25;
    for (let i = 0; i < this.bots.bots.length; i++) {
      const bot = this.bots.bots[i];
      if (bot.tagCooldown > 0) continue;

      const dPlayer = Math.min(
        bot.pos.distanceToSquared(this.locomotion.bodyPos),
        bot.pos.distanceToSquared(this.locomotion.leftHand.worldPos),
        bot.pos.distanceToSquared(this.locomotion.rightHand.worldPos),
      );

      if (dPlayer < tagDistSq) {
        if (bot.isLava && !this.playerIsLava) {
          this.playerIsLava = true;
          setGorillaAppearance(this.playerGorilla, this.playerColorHex, true);
          soundEngine.playTagHit(true);
          this.spawnImpactPulse(this.locomotion.bodyPos, _up, 0xff5a14, 2.2);
          this.setBanner(`${bot.name} tagged you! Chase the remaining stars!`);
          bot.tagCooldown = 1.0;
        } else if (this.playerIsLava && !bot.isLava) {
          this.bots.setLava(bot, true);
          bot.tagCooldown = 1.0;
          this.tagsCount += 1;
          soundEngine.playTagHit(true);
          this.spawnImpactPulse(bot.pos, _up, 0xff5a14, 2.2);
          this.setBanner(`Tagged ${bot.name}!`);
        }
      }

      if (bot.isLava) {
        for (let j = 0; j < this.bots.bots.length; j++) {
          if (i === j) continue;
          const other = this.bots.bots[j];
          if (other.isLava || other.tagCooldown > 0) continue;
          if (bot.pos.distanceToSquared(other.pos) < tagDistSq) {
            this.bots.setLava(other, true);
            other.tagCooldown = 1.0;
            soundEngine.playTagHit(true);
            this.spawnImpactPulse(other.pos, _up, 0xff5a14, 1.9);
            this.setBanner(`${bot.name} tagged ${other.name}`);
          }
        }
      }
    }

    const survivors =
      (this.playerIsLava ? 0 : 1) + this.bots.bots.filter((b) => !b.isLava).length;

    if (survivors === 0) {
      this.roundStatus = 'lava_win';
      this.roundResetDelay = 4.5;
      soundEngine.playVictory();
      this.setBanner('All Stars Tagged! Next round starting...');
    } else if (this.roundTimeLeft <= 0) {
      this.roundStatus = 'survivors_win';
      const winners: string[] = [];
      if (!this.playerIsLava) winners.push(this.vrUsername);
      for (const b of this.bots.bots) {
        if (!b.isLava) winners.push(b.name);
      }
      this.roundWinners = winners;
      if (winners.length > 0) {
        this.wristWinnerNames = [...winners];
        this.wristWinnerTimer = 6.5;
      }
      this.roundResetDelay = 5.0;
      soundEngine.playVictory();
      this.setBanner(
        winners.length > 0
          ? `Survived 2:30 Timer: ${winners.join(', ')}!`
          : 'Survivors won the round!',
      );
    }
  }

  private emitHud() {
    const altitude = this.locomotion.altitude;
    const hasTagBots = this.mode === 'tag';
    const totalGorillas = this.mpConnected
      ? 1 +
        (this.remotePlayers ? this.remotePlayers.getCount() : 0) +
        (hasTagBots ? this.latestServerBots.length : 0)
      : hasTagBots
        ? 1 + this.bots.bots.length
        : 1;
    const survivorsCount = this.mpConnected
      ? this.mpRoster.filter((p) => !p.isLava && !p.caught).length +
        (hasTagBots ? this.latestServerBots.filter((b) => !b.isLava).length : 0)
      : (this.playerIsLava || this.playerCaught ? 0 : 1) +
        (hasTagBots ? this.bots.bots.filter((b) => !b.isLava).length : 0);

    const vrControllersActive =
      (this.trackedLeftHand ? 1 : 0) + (this.trackedRightHand ? 1 : 0);

    const isWaitingShadowHunt =
      this.mode === 'shadow_hunt' && (!this.mpConnected || this.shadowHuntWaiting || totalGorillas < 2);

    this.onHudUpdate({
      speed: this.locomotion.speed,
      altitude,
      maxAltitude: this.locomotion.maxAltitude,
      isVrActive: this.isVrActive,
      vrSupported: this.vrSupported,
      vrControllersActive,
      vrMenuOpen: this.startMenu ? this.startMenu.open : false,
      locomotionStyle: this.locomotionStyle,
      mode: this.mode,
      playerIsLava: this.playerIsLava,
      playerCaught: this.playerCaught,
      shadowHuntWaiting: isWaitingShadowHunt,
      survivorsCount,
      totalGorillas,
      roundTimeLeft: this.roundTimeLeft,
      roundStatus: this.roundStatus,
      roundWinners: this.roundWinners,
      tagsCount: this.tagsCount,
      lastEventText: this.lastEventText,
      roomId: this.roomId,
      vrUsername: this.vrUsername,
      vrUsernameLocked: this.vrUsernameLocked,
      playerColorHex: this.playerColorHex,
      mpConnected: this.mpConnected,
      mpRemoteCount: this.remotePlayers ? this.remotePlayers.getCount() : 0,
      totalOnlinePlayers: this.mpConnected
        ? Math.max(1 + (this.remotePlayers ? this.remotePlayers.getCount() : 0), this.totalOnlinePlayers)
        : 1,
      mpRoster: this.mpRoster,
      voiceMicState: this.voiceChat ? this.voiceChat.micState : 'off',
      voicePeerCount: this.voiceChat ? this.voiceChat.getConnectedPeerCount() : 0,
      voiceError: this.voiceChat ? this.voiceChat.lastError : null,
      loudness: this.effectiveLoudness,
      tooLoud: this.tooLoud,
      flashlightOn: this.flashlightOn,
      horrorMonsterAlert: this.mode === 'shadow_hunt' && this.tooLoud,
      shirt: this.playerShirt,
      shirtUnlocked: this.shirtUnlocked,
      badge: this.playerBadge,
      betaBadge: this.playerBetaBadge,
      adminStickMode: this.adminStickMode,
      adminStickTargetName: this.adminStickTarget?.name ?? null,
      isAdmin: this.isAdmin,
      adminClaimed: this.adminClaimed,
      isBetaUnlocked: this.isBetaUnlocked,
      betaClaimed: this.betaClaimed,
    });
  }

  public dispose() {
    this.disposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.renderer.setAnimationLoop(null);

    this.voiceChat?.dispose();
    this.multiplayer?.dispose();
    this.remotePlayers?.clearAll();
    this.startMenu?.dispose();
    this.houseBoard?.dispose();

    window.removeEventListener('resize', this.handleResizeBound);

    const dom = this.renderer.domElement;
    dom.removeEventListener('webglcontextlost', this.handleWebglLostBound);
    dom.removeEventListener('webglcontextrestored', this.handleWebglRestoredBound);

    this.mirrorRt?.dispose();
    this.world.dispose();
    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
