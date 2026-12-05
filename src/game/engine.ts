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
  GameMode,
  GORILLA_COLORS,
  HudSnapshot,
  LocomotionStyle,
  MonsterSnapshot,
  RemotePlayerSnapshot,
  StarBadge,
  StarShirt,
} from './types';
import { VrMenu3D } from './vrMenu';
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
const STORAGE_COLOR_KEY = 'starbraker_color_hex';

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
  private vrMenu!: VrMenu3D;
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
  private vrSupported = false;
  private isVrActive = false;

  private mode: GameMode = 'tag';
  private readonly locomotionStyle: LocomotionStyle = 'gorilla_pure';
  private playerColorHex = GORILLA_COLORS[0].hex;
  private readonly armPower = 1.0;

  // Player-only rare cosmetics, Admin & Beta session (tokens kept in memory only!)
  private playerShirt: StarShirt = null;
  private playerBadge: StarBadge = null;
  private playerBetaBadge = false;
  private isAdmin = false;
  private adminClaimed = false;
  private adminToken: string | null = null;
  private isBetaUnlocked = false;
  private betaClaimed = false;
  private betaToken: string | null = null;

  // Multiplayer & VR Username state
  private roomId = 'SAKURA';
  private vrUsername = `QuestStar_${Math.floor(100 + Math.random() * 900)}`;
  private mpConnected = false;
  private totalOnlinePlayers = 1;
  private maxRoomPlayers = 10;
  private mpRoster: HudSnapshot['mpRoster'] = [];
  private poseEmitAccum = 0;
  private noiseEmitAccum = 0;

  // Mode & Horror Monster state
  private playerIsLava = false;
  private tagsCount = 0;
  private roundTimeLeft = 120;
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
          this.vrUsername = savedName.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 14) || this.vrUsername;
        }
        const savedCol = Number(window.localStorage.getItem(STORAGE_COLOR_KEY));
        if (GORILLA_COLORS.some((c) => c.hex === savedCol)) {
          this.playerColorHex = savedCol;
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
      try {
        window.localStorage.setItem('starbraker_admin_token', data.token);
      } catch {}
      this.multiplayer?.sendAdminAuth(data.token);
      this.setBanner('AdMiN Unlocked! Press the black-and-white AdMiN button in Start Hub!');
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
    this.camera = new THREE.PerspectiveCamera(75, width / height, 0.08, 340);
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
    this.vrMenu = new VrMenu3D(this.scene);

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
        isSelf: p.id === selfId,
        micEnabled: Boolean(p.micEnabled),
        speaking: Boolean(p.speaking),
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
      roundWinners?: string[];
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

      const selfId = this.multiplayer?.playerId ?? null;
      this.voiceChat.setSelfId(selfId);
      this.remotePlayers.syncList(data.players, selfId);
      this.voiceChat.syncPeers(data.players.filter((p) => p.id !== selfId).map((p) => p.id));
      syncRoster(data.players);

      this.bots.setVisible(this.mode === 'tag' && this.latestServerBots.length > 0);
      this.bots.setMonsterVisible(this.mode === 'shadow_hunt');

      const prevStatus = this.roundStatus;
      this.roundStatus = data.roundStatus;
      this.roundTimeLeft = data.roundTimeLeft;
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
              ? 'Shadow Stalker caught everyone! New round starting...'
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
        if (selfSnap.isLava !== this.playerIsLava) {
          this.playerIsLava = selfSnap.isLava;
          setGorillaAppearance(this.playerGorilla, this.playerColorHex, selfSnap.isLava);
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
            this.startRound(this.mode);
          }
          this.emitHud();
        },
        onWelcome: (data) => {
          const switchedRooms = this.roomId !== data.roomId;
          this.roomId = data.roomId;
          if (switchedRooms) {
            this.remotePlayers.clearAll();
            this.voiceChat.clearPeers();
          }
          syncMultiplayerMatchState(data);
          this.setBanner(
            data.players.length > 1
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
            this.playerIsLava = true;
            setGorillaAppearance(this.playerGorilla, this.playerColorHex, true);
            this.spawnImpactPulse(this.locomotion.bodyPos, _up, 0xdc2626, 2.4);
            this.setBanner(
              this.mode === 'shadow_hunt'
                ? 'The Shadow Stalker heard you and caught you!'
                : `${data.attackerName} tagged you! Chase the remaining stars!`,
            );
          } else {
            this.setBanner(
              this.mode === 'shadow_hunt'
                ? `${data.targetName} was caught by the Shadow Stalker!`
                : `${data.attackerName} tagged ${data.targetName}!`,
            );
          }
        },
        onRoomMode: (data) => {
          this.latestServerBots = data.bots ?? [];
          if (typeof data.totalOnlinePlayers === 'number') {
            this.totalOnlinePlayers = Math.max(1, data.totalOnlinePlayers);
          }
          this.applyModeVisuals(data.mode);
          this.roundStatus = data.roundStatus;
          this.roundTimeLeft = data.roundTimeLeft;
          this.roundWinners = [];
          if (data.monster) this.remoteMonster = data.monster;
          this.bots.setVisible(data.mode === 'tag' && this.latestServerBots.length > 0);
          this.bots.setMonsterVisible(data.mode === 'shadow_hunt');
          this.setBanner(
            data.mode === 'shadow_hunt'
              ? 'Haunted Labyrinth SHADOW HUNT (No Timer) — [A] = Light, Hide in Dark Rooms!'
              : 'Switched to Japan Sakura TAG (2:00 Timer)!',
          );
          this.emitHud();
        },
        onRoundReset: (data) => {
          if (this.mpConnected) {
            this.roundStatus = data.roundStatus;
            this.roundTimeLeft = data.roundTimeLeft;
            this.roundWinners = [];
            this.setBanner('New Multiplayer Round!');
          }
        },
        onAdminVerified: (ok) => {
          this.isAdmin = ok;
          this.emitHud();
        },
        onBetaVerified: (ok) => {
          this.isBetaUnlocked = ok;
          this.emitHud();
        },
        onVoiceSignal: (fromId, signal) => {
          void this.voiceChat.handleSignal(fromId, signal);
        },
        onError: (msg) => {
          this.setBanner(msg);
        },
      },
    );
  }

  private bindEvents() {
    window.addEventListener('resize', this.handleResizeBound);
    const dom = this.renderer.domElement;
    dom.addEventListener('webglcontextlost', this.handleWebglLostBound);
    dom.addEventListener('webglcontextrestored', this.handleWebglRestoredBound);

    this.renderer.xr.addEventListener('sessionstart', () => {
      this.isVrActive = true;
      this.resetPlayerPosition();
      this.syncPlayerVisibility();
      this.emitHud();
    });
    this.renderer.xr.addEventListener('sessionend', () => {
      this.isVrActive = false;
      this.vrMenu.close();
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
    if (this.isVrActive) {
      const xrCam = this.renderer.xr.getCamera();
      xrCam.updateMatrixWorld(true);
      xrCam.getWorldPosition(_vrHeadWorldPos);
      xrCam.getWorldQuaternion(_vrHeadWorldQuat);
      if (_vrHeadWorldPos.lengthSq() < 0.1 || !Number.isFinite(_vrHeadWorldPos.x)) {
        _vrHeadWorldPos.set(
          this.locomotion.bodyPos.x,
          this.locomotion.bodyPos.y + 0.42,
          this.locomotion.bodyPos.z,
        );
        _vrHeadWorldQuat.setFromAxisAngle(_up, this.locomotion.headYaw);
      }
    } else {
      _vrHeadWorldPos.copy(this.camera.position);
      _vrHeadWorldQuat.copy(this.camera.quaternion);
    }
    this.vrMenu.toggle(_vrHeadWorldPos, _vrHeadWorldQuat);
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
        ? 'Haunted Labyrinth Shadow Hunt (No Timer) — [A] Right Hand = Light!'
        : 'Japan Sakura Tag Active (2:00 Timer)!',
    );
    this.emitHud();
  }

  private applyModeVisuals(mode: GameMode) {
    const modeChanged = this.mode !== mode;
    this.mode = mode;
    this.world.setModeTheme(mode);
    if (mode !== 'tag') {
      this.world.setMirrorActive(false);
    }
    this.horrorFlashlight.intensity = !this.isVrActive && mode === 'shadow_hunt' ? 0.65 : 0;
    if (modeChanged) {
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

  public setVrUsername(name: string) {
    const clean = name.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 14) || 'QuestStar';
    this.vrUsername = clean;
    try {
      window.localStorage.setItem(STORAGE_NAME_KEY, clean);
    } catch {
      // Ignore storage errors
    }
    this.multiplayer.updateMeta(clean, this.playerColorHex);
    this.emitHud();
  }

  public setPlayerColor(hex: number) {
    this.playerColorHex = hex;
    try {
      window.localStorage.setItem(STORAGE_COLOR_KEY, String(hex));
    } catch {
      // Ignore storage errors
    }
    setGorillaAppearance(this.playerGorilla, hex, this.playerIsLava);
    this.multiplayer?.updateMeta(this.vrUsername, hex);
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

  private startRound(mode: GameMode) {
    this.tagsCount = 0;
    this.roundTimeLeft = 150;
    this.roundStatus = 'active';
    this.roundWinners = [];
    this.roundResetDelay = 0;

    this.locomotion.reset(this.world.getSpawnPos(mode));
    this.playerIsLava = false;
    setGorillaAppearance(this.playerGorilla, this.playerColorHex, false);

    if (!this.mpConnected) {
      if (mode === 'shadow_hunt') {
        this.bots.setVisible(false);
        this.bots.setMonsterVisible(true);
        this.bots.resetMonster();
      } else {
        this.bots.setMonsterVisible(false);
        this.bots.setVisible(true);
        this.bots.resetAll(0);
      }
    } else {
      this.bots.setVisible(mode === 'tag' && this.latestServerBots.length > 0);
      this.bots.setMonsterVisible(mode === 'shadow_hunt');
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
    if (this.mode !== 'tag') {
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

    const near = 0.08;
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

    // Physical Grip space matches actual Quest controller hand position (not aim tip!)
    outPos.copy(gripController.position);
    return {
      rayController,
      sample: {
        active: Boolean(tracked) || gripController.position.lengthSq() > 0.0001,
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

  private checkWorldButtonPresses(
    leftHaptic?: VrControllerSample['hapticActuator'],
    rightHaptic?: VrControllerSample['hapticActuator'],
  ) {
    if (this.mode !== 'tag') return;
    for (const btn of this.world.buttons) {
      if (btn.cooldown > 0) continue;
      const dLeft = this.locomotion.leftHand.worldPos.distanceTo(btn.worldPos);
      const dRight = this.locomotion.rightHand.worldPos.distanceTo(btn.worldPos);
      const hitLeft = dLeft < btn.radius;
      const hitRight = dRight < btn.radius;
      if (!hitLeft && !hitRight) continue;

      btn.cooldown = 0.75;
      btn.pressAnim = 1.0;

      if (btn.id === 'beta_shirt') {
        this.playerShirt = this.playerShirt === 'beta_tester' ? null : 'beta_tester';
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
            ? 'Equipped secret BETA TESTER Red Shirt!'
            : 'Removed BETA TESTER Shirt',
        );
        const h = hitLeft ? leftHaptic : rightHaptic;
        void h?.pulse(0.75, 65);
        this.emitHud();
      } else if (btn.id === 'admin_badge') {
        if (!this.isAdmin) {
          soundEngine.playButtonClick(false);
          this.setBanner('AdMiN ONLY — Unlock Admin passcode in browser menu first!');
          const h = hitLeft ? leftHaptic : rightHaptic;
          void h?.pulse(0.35, 35);
          this.emitHud();
          continue;
        }
        this.playerBadge = this.playerBadge === 'admin' ? null : 'admin';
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
        this.spawnImpactPulse(btn.worldPos, _up, 0xffffff, 1.4);
        this.setBanner(
          this.playerBadge === 'admin'
            ? 'Equipped AdMiN Black-and-White Badge!'
            : 'Removed AdMiN Badge',
        );
        const h = hitLeft ? leftHaptic : rightHaptic;
        void h?.pulse(0.85, 70);
        this.emitHud();
      } else if (btn.id === 'beta_badge') {
        if (!this.isBetaUnlocked) {
          soundEngine.playButtonClick(false);
          this.setBanner('BETA TESTER Badge locked — Enter Beta Code in browser menu first!');
          const h = hitLeft ? leftHaptic : rightHaptic;
          void h?.pulse(0.35, 35);
          this.emitHud();
          continue;
        }
        this.playerBetaBadge = !this.playerBetaBadge;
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
        this.spawnImpactPulse(btn.worldPos, _up, 0xdc2626, 1.4);
        this.setBanner(
          this.playerBetaBadge
            ? 'Equipped BETA TESTER Badge!'
            : 'Removed BETA TESTER Badge',
        );
        const h = hitLeft ? leftHaptic : rightHaptic;
        void h?.pulse(0.85, 70);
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

    const powerScale = (this.playerIsLava && this.mode === 'tag' ? 1.12 : 1.0) * this.armPower;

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

      const xrCam = this.renderer.xr.getCamera();
      xrCam.updateMatrixWorld(true);
      xrCam.getWorldPosition(_vrHeadWorldPos);
      xrCam.getWorldQuaternion(_vrHeadWorldQuat);
      _vrHeadEuler.setFromQuaternion(_vrHeadWorldQuat, 'YXZ');
      this.headPitch = THREE.MathUtils.clamp(_vrHeadEuler.x, -1.35, 1.35);
      this.headRoll = THREE.MathUtils.clamp(_vrHeadEuler.z, -0.85, 0.85);

      this.camera.updateMatrixWorld(true);
      _vrHeadPos.copy(this.camera.position);

      const vrFrame: VrInputFrame = {
        headLocalPos: _vrHeadPos,
        headLocalYaw: _vrHeadEuler.y - this.locomotion.rigYaw,
        left: leftData.sample,
        right: rightData.sample,
        turnStickX: rightData.stickX,
      };

      this.locomotion.stepVr(dt, this.world, vrFrame, this.locomotionStyle, powerScale);
      this.playerRig.position.copy(this.locomotion.rigFloorPos);
      this.playerRig.rotation.set(0, this.locomotion.rigYaw, 0);
      this.playerRig.updateMatrixWorld(true);

      // Re-query true world-space VR head pose synced with updated player locomotion
      xrCam.updateMatrixWorld(true);
      xrCam.getWorldPosition(_vrHeadWorldPos);
      xrCam.getWorldQuaternion(_vrHeadWorldQuat);
      if (_vrHeadWorldPos.lengthSq() < 0.1 || !Number.isFinite(_vrHeadWorldPos.x)) {
        _vrHeadWorldPos.set(
          this.locomotion.bodyPos.x,
          this.locomotion.bodyPos.y + 0.42,
          this.locomotion.bodyPos.z,
        );
        _vrHeadWorldQuat.setFromAxisAngle(_up, this.locomotion.headYaw);
      }

      const menuBtn = leftData.faceSecondaryPressed || leftData.stickPressed;
      if (menuBtn && !this.prevVrMenuBtn) {
        this.vrMenu.toggle(_vrHeadWorldPos, _vrHeadWorldQuat);
        this.emitHud();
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

      // Aim direction of right hand flashlight
      _rightAimDir.set(0, 0, -1).transformDirection(rightData.rayController.matrixWorld).normalize();
      this.rightHandDir.copy(_rightAimDir);

      const rightTriggerJustPressed =
        rightData.triggerPressed && !this.prevVrRightTrigger;
      this.prevVrRightTrigger = rightData.triggerPressed;

      if (this.vrMenu.open) {
        // Keep the player's personal 3D menu following them across the map!
        this.vrMenu.updateFollow(_vrHeadWorldPos, _vrHeadWorldQuat, dt);

        const totalStars = this.mpConnected
          ? 1 +
            this.remotePlayers.getCount() +
            (this.mode === 'tag' ? this.latestServerBots.length : 0)
          : this.mode === 'shadow_hunt'
            ? 1
            : 1 + this.bots.bots.length;
        const survivorsCount = this.mpConnected
          ? this.mpRoster.filter((p) => !p.isLava).length +
            (this.mode === 'tag' ? this.latestServerBots.filter((b) => !b.isLava).length : 0)
          : (this.playerIsLava ? 0 : 1) +
            (this.mode === 'tag' ? this.bots.bots.filter((b) => !b.isLava).length : 0);

        const starsOnline = 1 + this.remotePlayers.getCount();
        const totalOnlinePlayers = this.mpConnected
          ? Math.max(starsOnline, this.totalOnlinePlayers)
          : 1;

        this.vrMenu.updateInteraction(
          rightData.rayController,
          rightTriggerJustPressed,
          {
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
            speed: this.locomotion.speed,
            altitude: this.locomotion.altitude,
            colorHex: this.playerColorHex,
            muted: soundEngine.isMuted(),
            micState: this.voiceChat.micState,
            loudness: this.effectiveLoudness,
            tooLoud: this.tooLoud,
            flashlightOn: this.flashlightOn,
            shirt: this.playerShirt,
            badge: this.playerBadge,
            betaBadge: this.playerBetaBadge,
          },
          {
            onSelectColor: (hex) => this.setPlayerColor(hex),
            onJoinRoom: (room) => this.joinRoom(room),
            onToggleMode: () => this.setMode(this.mode === 'tag' ? 'shadow_hunt' : 'tag'),
            onReturnToHub: () => this.resetPlayerPosition(),
            onToggleMic: () => {
              void this.toggleVoiceMic();
            },
            onToggleMute: () => {
              this.syncSpeakerMuted(!soundEngine.isMuted());
            },
          },
        );
      }

      // Check pressable in-world 3D buttons (BETA TESTER shirt & AdMiN badge)
      this.checkWorldButtonPresses(leftData.sample.hapticActuator, rightData.sample.hapticActuator);
    } else {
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

      if (this.vrMenu.open) {
        this.vrMenu.updateFollow(_vrHeadWorldPos, _vrHeadWorldQuat, dt);
      }
    }

    for (const ev of this.locomotion.impactEvents) {
      // Keep running arm-swings strictly in the GREEN noise zone (1–3 bars, <= 0.24)
      if (ev.intensity > 0.45) {
        this.impactNoiseLevel = Math.min(0.24, Math.max(this.impactNoiseLevel, ev.intensity * 0.14));
      }
      const col = this.playerIsLava
        ? 0xff7b29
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

    this.remotePlayers.update(dt);
    const listenerPos = this.isVrActive ? _vrHeadWorldPos : this.camera.position;
    const listenerQuat = this.isVrActive ? _vrHeadWorldQuat : this.camera.quaternion;
    const speakingMap = this.voiceChat.updateSpatialAudio(
      listenerPos,
      listenerQuat,
      (peerId) => this.remotePlayers.getAvatarPosition(peerId),
    );
    this.remotePlayers.setLocalSpeaking(speakingMap);

    // Compute live loudness for wrist watch meter & Shadow Stalker sound detection
    this.effectiveLoudness = Math.min(1, Math.max(this.voiceChat.localLoudness, this.impactNoiseLevel));
    this.tooLoud = this.effectiveLoudness >= 0.46;

    this.noiseEmitAccum += dt;
    if (this.noiseEmitAccum >= 0.1 && this.mpConnected && (this.voiceChat.micState === 'active' || this.effectiveLoudness > 0.14)) {
      this.noiseEmitAccum = 0;
      this.multiplayer.sendVoiceState(
        this.voiceChat.micState === 'active',
        this.voiceChat.localLoudness > 0.14,
        this.effectiveLoudness,
      );
    }

    this.poseEmitAccum += dt;
    if (this.poseEmitAccum >= 0.05) {
      this.poseEmitAccum = 0;
      if (this.mpConnected && this.isVrActive) {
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
    }

    if (!this.mpConnected) {
      if (this.mode === 'tag') {
        this.bots.update(
          dt,
          this.world,
          this.locomotion.bodyPos,
          this.playerIsLava,
          this.isVrActive && this.roundStatus === 'active',
          this.locomotion.speed,
        );
        if (this.isVrActive) {
          this.stepTagMode(dt);
        }
      } else {
        // Offline Solo Shadow Hunt Horror Mode (3 min timer + Jump Scare!)
        if (this.isVrActive) {
          if (this.roundStatus === 'active') {
            this.roundTimeLeft = Math.max(0, this.roundTimeLeft - dt);
            if (this.roundTimeLeft <= 0) {
              this.roundStatus = 'survivors_win';
              this.roundWinners = [this.vrUsername];
              this.wristWinnerNames = [this.vrUsername];
              this.wristWinnerTimer = 6.5;
              this.roundResetDelay = 5.0;
              soundEngine.playVictory();
              this.setBanner('Survived the 3:00 Shadow Hunt timer!');
            }
          }

          const { caughtPlayerNow } = this.bots.updateSoloMonster(
            dt,
            this.world,
            this.locomotion.bodyPos,
            this.effectiveLoudness,
            this.playerIsLava,
            this.flashlightOn,
            this.locomotion.speed,
          );
          if (caughtPlayerNow && this.roundStatus === 'active') {
            this.playerIsLava = true;
            setGorillaAppearance(this.playerGorilla, this.playerColorHex, true);
            soundEngine.playMonsterRoar();
            this.spawnImpactPulse(this.locomotion.bodyPos, _up, 0xdc2626, 3.2);
            this.roundStatus = 'lava_win';
            this.roundResetDelay = 4.5;
            this.setBanner('JUMP SCARE! THE SHADOW STALKER CAUGHT YOU!');
          }
          this.stepShadowHuntSoloReset(dt);
        }
      }
    } else {
      if (this.mode === 'tag') {
        this.bots.syncServerBots(this.latestServerBots, dt);
      } else {
        this.bots.setVisible(false);
        if (this.remoteMonster.active) {
          this.bots.syncRemoteMonster(
            this.remoteMonster.pos,
            this.remoteMonster.yaw,
            this.remoteMonster.alerted,
            dt,
          );
        }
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

    // Update 3D Wrist Watch (Tag top-left timer, people left, & winner popup!) & Room Roster Scoreboard
    this.display3dAccum += dt;
    if (this.display3dAccum >= 0.12) {
      this.display3dAccum = 0;
      const alt = this.locomotion.altitude;

      const survivors = this.mpConnected
        ? this.mpRoster.filter((p) => !p.isLava).length +
          (this.mode === 'tag' ? this.latestServerBots.filter((b) => !b.isLava).length : 0)
        : (this.playerIsLava ? 0 : 1) +
          (this.mode === 'tag' ? this.bots.bots.filter((b) => !b.isLava).length : 0);
      const total = this.mpConnected
        ? 1 +
          this.remotePlayers.getCount() +
          (this.mode === 'tag' ? this.latestServerBots.length : 0)
        : this.mode === 'shadow_hunt'
          ? 1
          : 1 + this.bots.bots.length;

      updateWristWatch(
        this.playerGorilla,
        this.locomotion.speed,
        alt,
        this.playerIsLava,
        this.mode,
        this.effectiveLoudness,
        this.tooLoud,
        {
          timeLeftSec: this.roundTimeLeft,
          survivorsLeft: survivors,
          totalPlayers: total,
          winnerNames: this.wristWinnerNames,
          showWinnerPopup: this.wristWinnerTimer > 0,
        },
      );

      const starsOnline = 1 + this.remotePlayers.getCount();
      const totalOnlinePlayers = this.mpConnected
        ? Math.max(starsOnline, this.totalOnlinePlayers)
        : 1;
      const sec = Math.max(0, Math.floor(this.roundTimeLeft));
      const timeStr =
        this.mode === 'shadow_hunt'
          ? 'NO TIMER'
          : `${Math.floor(sec / 60)}:${(sec % 60).toString().padStart(2, '0')}`;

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
            ? this.tooLoud
              ? 'WARNING: TOO LOUD! THE STALKER HEARS YOU!'
              : `SURVIVORS ${survivors}/${total} · Hide In Rooms & Turn Light OFF [A]`
            : `${survivors}/${total} LEFT · AI Max 10`,
        hintLine: 'Left Menu (Y) = Menu · Right A = Flashlight · Left X = Spawn',
        playersList,
      });
    }

    this.hudEmitAccum += dt;
    if (this.hudEmitAccum >= 0.05) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }
  }

  private stepShadowHuntSoloReset(dt: number) {
    // No countdown timer in Shadow Hunt — reset cleanly if the Stalker catches you
    if (this.roundStatus !== 'active') {
      this.roundResetDelay -= dt;
      if (this.roundResetDelay <= 0) {
        this.startRound('shadow_hunt');
      }
    }
  }

  private stepTagMode(dt: number) {
    if (this.roundStatus !== 'active') {
      this.roundResetDelay -= dt;
      if (this.roundResetDelay <= 0) {
        this.startRound('tag');
      }
      return;
    }

    this.roundTimeLeft = Math.max(0, this.roundTimeLeft - dt);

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
          ? `Survived 2:00 Timer: ${winners.join(', ')}!`
          : 'Survivors won the round!',
      );
    }
  }

  private emitHud() {
    const altitude = this.locomotion.altitude;
    const totalGorillas = this.mpConnected
      ? 1 +
        (this.remotePlayers ? this.remotePlayers.getCount() : 0) +
        (this.mode === 'tag' ? this.latestServerBots.length : 0)
      : this.mode === 'shadow_hunt'
        ? 1
        : 1 + this.bots.bots.length;
    const survivorsCount = this.mpConnected
      ? this.mpRoster.filter((p) => !p.isLava).length +
        (this.mode === 'tag' ? this.latestServerBots.filter((b) => !b.isLava).length : 0)
      : (this.playerIsLava ? 0 : 1) +
        (this.mode === 'tag' ? this.bots.bots.filter((b) => !b.isLava).length : 0);

    const vrControllersActive =
      (this.trackedLeftHand ? 1 : 0) + (this.trackedRightHand ? 1 : 0);

    const monsterAlert =
      this.mode === 'shadow_hunt' &&
      (this.mpConnected ? this.remoteMonster.alerted : this.bots?.monsterAlerted ?? false);

    this.onHudUpdate({
      speed: this.locomotion.speed,
      altitude,
      maxAltitude: this.locomotion.maxAltitude,
      isVrActive: this.isVrActive,
      vrSupported: this.vrSupported,
      vrControllersActive,
      vrMenuOpen: this.vrMenu ? this.vrMenu.open : false,
      locomotionStyle: this.locomotionStyle,
      mode: this.mode,
      playerIsLava: this.playerIsLava,
      survivorsCount,
      totalGorillas,
      roundTimeLeft: this.roundTimeLeft,
      roundStatus: this.roundStatus,
      roundWinners: this.roundWinners,
      tagsCount: this.tagsCount,
      lastEventText: this.lastEventText,
      roomId: this.roomId,
      vrUsername: this.vrUsername,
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
      horrorMonsterAlert: monsterAlert,
      shirt: this.playerShirt,
      badge: this.playerBadge,
      betaBadge: this.playerBetaBadge,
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
    this.vrMenu?.dispose();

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
