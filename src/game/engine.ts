import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { soundEngine } from './audio';
import { BotManager } from './bots';
import {
  createGorillaRig,
  GorillaRig,
  poseGorillaArmToWorldTarget,
  setGorillaAppearance,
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
  GameMode,
  GORILLA_COLORS,
  HudSnapshot,
  LocomotionStyle,
  RemotePlayerSnapshot,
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
  controller: THREE.XRTargetRaySpace;
  inputSource: XRInputSource | null;
}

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
  private trackedLeftHand: TrackedXrHand | null = null;
  private trackedRightHand: TrackedXrHand | null = null;
  private prevVrMenuBtn = false;
  private prevVrResetBtn = false;
  private prevVrRightTrigger = false;
  private vrSupported = false;
  private isVrActive = false;

  private readonly mode: GameMode = 'infection';
  private locomotionStyle: LocomotionStyle = 'gorilla_pure';
  private playerColorHex = GORILLA_COLORS[0].hex;
  private readonly armPower = 1.0; // Fixed 1.00x

  // Multiplayer & VR Username state
  private roomId = 'SAKURA';
  private vrUsername = `QuestStar_${Math.floor(100 + Math.random() * 900)}`;
  private mpConnected = false;
  private mpRoster: {
    id: string;
    name: string;
    isLava: boolean;
    isSelf: boolean;
    micEnabled: boolean;
    speaking: boolean;
  }[] = [];
  private poseEmitAccum = 0;

  // Infection mode state
  private playerIsLava = false;
  private tagsCount = 0;
  private roundTimeLeft = 75;
  private roundStatus: 'active' | 'lava_win' | 'survivors_win' = 'active';
  private roundResetDelay = 0;
  private lastEventText: string | null = null;
  private eventBannerTimer = 0;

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
  private skyDome!: THREE.Mesh;

  // Bound event listeners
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

    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const rawRoom = params?.get('room');
    if (rawRoom) {
      const cleaned = rawRoom.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
      if (cleaned.length >= 2) this.roomId = cleaned;
    }

    this.initScene();
    this.initVoiceAndMultiplayer();
    this.bindEvents();
    void this.checkVrSupport();
    this.startInfection();
    this.startLoop();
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
    const skyColor = new THREE.Color(0xebb0b8);
    this.scene.background = skyColor;
    this.scene.fog = new THREE.FogExp2(0xebb0b8, 0.0042);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    // Sunset Sakura Sky Dome scaled for 2x bigger valley
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 4;
    skyCanvas.height = 256;
    const sCtx = skyCanvas.getContext('2d')!;
    const grad = sCtx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#8d6a9f');
    grad.addColorStop(0.32, '#e79ab0');
    grad.addColorStop(0.62, '#f7ba9c');
    grad.addColorStop(0.84, '#ffe3a8');
    grad.addColorStop(1.0, '#ffd49b');
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 4, 256);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(260, 24, 16),
      new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false }),
    );
    this.scene.add(this.skyDome);

    // 3-Point Sunset Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0xf3bfd4, 0x3b4d31, 0.9);
    this.scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xffd8a8, 1.95);
    sunLight.position.set(48, 36, -44);
    sunLight.castShadow = !this.isSoftwareGl;
    sunLight.shadow.mapSize.width = 2048;
    sunLight.shadow.mapSize.height = 2048;
    sunLight.shadow.camera.near = 4;
    sunLight.shadow.camera.far = 185;
    sunLight.shadow.camera.left = -72;
    sunLight.shadow.camera.right = 72;
    sunLight.shadow.camera.top = 72;
    sunLight.shadow.camera.bottom = -72;
    sunLight.shadow.bias = -0.0005;
    sunLight.shadow.normalBias = 0.02;
    this.scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0xd4a4e8, 0.55);
    rimLight.position.set(-44, 28, 40);
    this.scene.add(rimLight);

    // Camera & VR Player Rig
    this.camera = new THREE.PerspectiveCamera(75, width / height, 0.08, 340);
    this.playerRig = new THREE.Group();
    this.playerRig.add(this.camera);
    this.scene.add(this.playerRig);

    this.xrController0 = this.renderer.xr.getController(0);
    this.xrController1 = this.renderer.xr.getController(1);
    this.playerRig.add(this.xrController0);
    this.playerRig.add(this.xrController1);

    const registerXrController = (controller: THREE.XRTargetRaySpace) => {
      controller.addEventListener('connected', (event) => {
        const src = event.data;
        if (!src) return;
        if (src.handedness === 'left') {
          this.trackedLeftHand = { controller, inputSource: src };
        } else if (src.handedness === 'right') {
          this.trackedRightHand = { controller, inputSource: src };
        }
      });
      controller.addEventListener('disconnected', () => {
        if (this.trackedLeftHand?.controller === controller) {
          this.trackedLeftHand = null;
        }
        if (this.trackedRightHand?.controller === controller) {
          this.trackedRightHand = null;
        }
      });
    };
    registerXrController(this.xrController0);
    registerXrController(this.xrController1);

    // Build Procedural World & Textures
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const textures = createProceduralTextures(maxAniso);
    this.world = buildCanopyWorld(this.scene, textures);

    // Build Player Star Rig (hands & wrist watch visible in VR)
    this.playerGorilla = createGorillaRig(this.playerColorHex, {
      withPointLight: true,
      hideHead: true,
      withWristWatch: true,
      furTexture: textures.fur,
    });
    this.scene.add(this.playerGorilla.root);
    this.syncPlayerVisibility();

    // Build AI Star Bots (when solo) & Remote Multiplayer Avatars & 3D VR Menu
    this.bots = new BotManager(this.scene, textures.fur);
    this.remotePlayers = new RemotePlayerManager(this.scene, textures.fur);
    this.vrMenu = new VrMenu3D(this.scene);

    // Pooled surface impact rings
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
      (micEnabled, speaking) => {
        this.multiplayer?.sendVoiceState(micEnabled, speaking);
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
      }));
    };

    const syncMultiplayerMatchState = (data: {
      mode: GameMode;
      roundStatus: 'active' | 'lava_win' | 'survivors_win';
      roundTimeLeft: number;
      players: RemotePlayerSnapshot[];
    }) => {
      const selfId = this.multiplayer?.playerId ?? null;
      this.voiceChat.setSelfId(selfId);
      this.remotePlayers.syncList(data.players, selfId);
      this.voiceChat.syncPeers(
        data.players.filter((p) => p.id !== selfId).map((p) => p.id),
      );
      syncRoster(data.players);

      const isMpMatch = this.remotePlayers.getCount() > 0;
      const wasSolo = this.bots.isVisible();
      this.bots.setVisible(!isMpMatch);

      if (isMpMatch) {
        const prevStatus = this.roundStatus;
        this.roundStatus = data.roundStatus;
        this.roundTimeLeft = data.roundTimeLeft;

        if (prevStatus === 'active' && data.roundStatus !== 'active') {
          soundEngine.playVictory();
          this.setBanner(
            data.roundStatus === 'lava_win'
              ? 'All Stars Infected! Next round starting...'
              : 'Survivors won the round!',
          );
        }

        const selfSnap = data.players.find((p) => p.id === selfId);
        if (selfSnap) {
          this.tagsCount = selfSnap.tagsCount;
          if (selfSnap.isLava !== this.playerIsLava) {
            this.playerIsLava = selfSnap.isLava;
            setGorillaAppearance(this.playerGorilla, this.playerColorHex, selfSnap.isLava);
          }
        }
      } else if (!wasSolo) {
        this.startInfection();
      }
    };

    this.multiplayer = new MultiplayerClient(
      this.roomId,
      this.vrUsername,
      this.playerColorHex,
      {
        onConnectionChange: (connected) => {
          this.mpConnected = connected;
          this.emitHud();
        },
        onWelcome: (data) => {
          this.roomId = data.roomId;
          syncMultiplayerMatchState(data);
          this.setBanner(
            data.players.length > 1
              ? `Joined Room ${data.roomId} (${data.players.length} Stars online)`
              : `Room ${data.roomId} ready in Start Hub`,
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
          soundEngine.playTagHit(true);
          if (data.targetId === selfId) {
            this.playerIsLava = true;
            setGorillaAppearance(this.playerGorilla, this.playerColorHex, true);
            this.spawnImpactPulse(this.locomotion.bodyPos, _up, 0xff5a14, 2.2);
            this.setBanner(`${data.attackerName} tagged you! Chase the remaining stars!`);
          } else {
            this.setBanner(`${data.attackerName} tagged ${data.targetName}!`);
          }
        },
        onRoomMode: () => {},
        onRoundReset: (data) => {
          if (this.remotePlayers.getCount() > 0) {
            this.roundStatus = data.roundStatus;
            this.roundTimeLeft = data.roundTimeLeft;
            this.setBanner('New Multiplayer Infection Round!');
          }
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
    this.roomId = clean;
    this.remotePlayers.clearAll();
    this.voiceChat.clearPeers();
    this.multiplayer.joinRoom(clean, this.vrUsername);
    this.emitHud();
  }

  public async toggleVoiceMic() {
    await this.voiceChat.toggleMic();
    if (this.voiceChat.micState === 'active') {
      this.setBanner('Voice Chat Mic: LIVE (3D Proximity)');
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
    this.multiplayer.updateMeta(clean, this.playerColorHex);
    this.emitHud();
  }

  public setLocomotionStyle(style: LocomotionStyle) {
    this.locomotionStyle = style;
    this.setBanner(
      style === 'gorilla_pure'
        ? 'Locomotion: Pure Arm-Push'
        : 'Locomotion: Hybrid Stick + Arm-Push',
    );
    this.emitHud();
  }

  public setPlayerColor(hex: number) {
    this.playerColorHex = hex;
    setGorillaAppearance(this.playerGorilla, hex, this.playerIsLava);
    this.multiplayer?.updateMeta(this.vrUsername, hex);
    this.emitHud();
  }

  public resetPlayerPosition() {
    this.locomotion.reset(this.world.startSpawnPos);
    this.setBanner('Returned to Start Hub');
  }

  private syncPlayerVisibility() {
    this.playerGorilla.torsoMesh.visible = false;
    this.playerGorilla.chestMesh.visible = false;
    this.playerGorilla.headGroup.visible = false;
  }

  private startInfection() {
    this.tagsCount = 0;
    this.roundTimeLeft = 75;
    this.roundStatus = 'active';
    this.roundResetDelay = 0;

    const isMpMatch = this.remotePlayers?.getCount() > 0;
    this.locomotion.reset(this.world.startSpawnPos);
    this.playerIsLava = false;
    setGorillaAppearance(this.playerGorilla, this.playerColorHex, false);
    if (!isMpMatch) {
      this.bots.resetAll(0);
      this.setBanner('Infection Tag — Hop out of the Start Hub!');
    }

    this.emitHud();
  }

  private setBanner(text: string) {
    this.lastEventText = text;
    this.eventBannerTimer = 3.2;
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
        this.renderer.render(this.scene, this.camera);
        afterDraw(tick);
      };
      this.frameId = window.requestAnimationFrame(tick);
    } else {
      this.renderer.setAnimationLoop(() => {
        if (this.disposed) return;
        const dt = Math.min(this.clock.getDelta(), 0.05);
        this.updateFrame(dt);
        this.renderer.render(this.scene, this.camera);
      });
    }
  }

  private sampleTrackedVrHand(
    tracked: TrackedXrHand | null,
    fallbackController: THREE.XRTargetRaySpace,
    outPos: THREE.Vector3,
  ) {
    const controller = tracked?.controller ?? fallbackController;
    const gp = tracked?.inputSource?.gamepad;
    let hapticActuator: VrControllerSample['hapticActuator'];
    let gripping = false;
    let triggerPressed = false;
    let stickX = 0;
    let stickY = 0;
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
      stickY = gp.axes[3] ?? gp.axes[1] ?? 0;
    }

    outPos.copy(controller.position);
    return {
      controller,
      sample: {
        active: Boolean(tracked) || controller.position.lengthSq() > 0.0001,
        localPos: outPos,
        gripping,
        hapticActuator,
      },
      triggerPressed,
      stickX,
      stickY,
      stickPressed,
      facePrimaryPressed,
      faceSecondaryPressed,
    };
  }

  private updateFrame(dt: number) {
    this.elapsedTime += dt;
    this.world.updateWorldEffects(this.elapsedTime);

    if (this.eventBannerTimer > 0) {
      this.eventBannerTimer -= dt;
      if (this.eventBannerTimer <= 0) {
        this.lastEventText = null;
      }
    }

    const powerScale = (this.playerIsLava ? 1.12 : 1.0) * this.armPower;

    if (this.isVrActive) {
      const leftData = this.sampleTrackedVrHand(
        this.trackedLeftHand,
        this.xrController0,
        _leftVrPos,
      );
      const rightData = this.sampleTrackedVrHand(
        this.trackedRightHand,
        this.xrController1,
        _rightVrPos,
      );

      const xrCam = this.renderer.xr.getCamera();
      _vrHeadPos.copy(xrCam.position);
      _vrHeadEuler.setFromQuaternion(xrCam.quaternion, 'YXZ');
      xrCam.getWorldPosition(_vrHeadWorldPos);
      xrCam.getWorldQuaternion(_vrHeadWorldQuat);

      // Left VR Controller Menu button (Y = buttons[5], or Left Thumbstick Press = buttons[3]) toggles 3D Game Menu
      const menuBtn = leftData.faceSecondaryPressed || leftData.stickPressed;
      if (menuBtn && !this.prevVrMenuBtn) {
        this.vrMenu.toggle(_vrHeadWorldPos, _vrHeadWorldQuat);
        this.emitHud();
      }
      this.prevVrMenuBtn = menuBtn;

      // Right A or Left X resets to Start Hub
      const resetBtn = rightData.facePrimaryPressed || leftData.facePrimaryPressed;
      if (resetBtn && !this.prevVrResetBtn) {
        this.resetPlayerPosition();
      }
      this.prevVrResetBtn = resetBtn;

      const rightTriggerJustPressed =
        rightData.triggerPressed && !this.prevVrRightTrigger;
      this.prevVrRightTrigger = rightData.triggerPressed;

      if (this.vrMenu.open) {
        const totalStars =
          this.remotePlayers.getCount() > 0
            ? 1 + this.remotePlayers.getCount()
            : 1 + this.bots.bots.length;
        const survivorsCount =
          this.remotePlayers.getCount() > 0
            ? this.mpRoster.filter((p) => !p.isLava).length
            : (this.playerIsLava ? 0 : 1) + this.bots.bots.filter((b) => !b.isLava).length;

        this.vrMenu.updateInteraction(
          rightData.controller,
          rightTriggerJustPressed,
          {
            vrUsername: this.vrUsername,
            roomId: this.roomId,
            playerIsLava: this.playerIsLava,
            survivorsCount,
            totalStars,
            roundTimeLeft: this.roundTimeLeft,
            speed: this.locomotion.speed,
            altitude: this.locomotion.altitude,
            colorHex: this.playerColorHex,
            locomotionStyle: this.locomotionStyle,
            muted: soundEngine.isMuted(),
            micState: this.voiceChat.micState,
          },
          {
            onSelectColor: (hex) => this.setPlayerColor(hex),
            onJoinRoom: (room) => this.joinRoom(room),
            onToggleLocomotion: () =>
              this.setLocomotionStyle(
                this.locomotionStyle === 'gorilla_pure' ? 'hybrid_stick' : 'gorilla_pure',
              ),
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

      const vrFrame: VrInputFrame = {
        headLocalPos: _vrHeadPos,
        headLocalYaw: _vrHeadEuler.y,
        left: leftData.sample,
        right: rightData.sample,
        moveStickX: leftData.stickX,
        moveStickY: leftData.stickY,
        turnStickX: rightData.stickX,
      };

      this.locomotion.stepVr(dt, this.world, vrFrame, this.locomotionStyle, powerScale);

      // Position VR rig cleanly
      this.playerRig.position.copy(this.locomotion.rigFloorPos);
      this.playerRig.rotation.set(0, this.locomotion.rigYaw, 0);
    } else {
      // Non-VR browser: VR-only entry lobby camera framing the Starting Stump Hub overlooking the 2x valley
      this.playerRig.position.set(0, 0, 0);
      this.playerRig.rotation.set(0, 0, 0);
      const sway = Math.sin(this.elapsedTime * 0.16) * 2.2;
      _camDesired.set(sway, 11.4, 59.5);
      _camTarget.set(-2.0, 5.5, -6.0);
      this.camera.position.copy(_camDesired);
      this.camera.lookAt(_camTarget);
    }

    // Spawn surface impact ring visuals
    for (const ev of this.locomotion.impactEvents) {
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

    // Keep sky dome centered
    this.skyDome.position.copy(this.isVrActive ? this.locomotion.bodyPos : this.world.startSpawnPos);

    // Pose Player's Star Hands & Wrist Watch
    this.playerGorilla.root.position.copy(this.locomotion.bodyPos);
    this.playerGorilla.root.rotation.set(0, this.locomotion.rigYaw, 0);
    poseGorillaArmToWorldTarget(this.playerGorilla, 'left', this.locomotion.leftHand.worldPos);
    poseGorillaArmToWorldTarget(this.playerGorilla, 'right', this.locomotion.rightHand.worldPos);

    // Update Remote Multiplayer Avatars & 3D Spatial Voice Chat
    this.remotePlayers.update(dt);
    const listenerPos = this.isVrActive ? _vrHeadWorldPos : this.camera.position;
    const listenerQuat = this.isVrActive ? _vrHeadWorldQuat : this.camera.quaternion;
    const speakingMap = this.voiceChat.updateSpatialAudio(
      listenerPos,
      listenerQuat,
      (peerId) => this.remotePlayers.getAvatarPosition(peerId),
    );
    this.remotePlayers.setLocalSpeaking(speakingMap);

    this.poseEmitAccum += dt;
    if (this.poseEmitAccum >= 0.05) {
      this.poseEmitAccum = 0;
      if (this.mpConnected && this.isVrActive) {
        this.multiplayer.sendPose(
          this.locomotion.bodyPos,
          this.locomotion.rigYaw,
          this.locomotion.leftHand.worldPos,
          this.locomotion.rightHand.worldPos,
        );
      }
    }

    const isMpMatch = this.remotePlayers.getCount() > 0;
    if (!isMpMatch) {
      this.bots.update(
        dt,
        this.world,
        this.locomotion.bodyPos,
        this.playerIsLava,
        this.isVrActive && this.roundStatus === 'active',
      );
      if (this.isVrActive) {
        this.stepInfectionMode(dt);
      }
    }

    // Update Impact Rings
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

    // Update 3D In-World Wrist Watch & Start Hub Scoreboard
    this.display3dAccum += dt;
    if (this.display3dAccum >= 0.2) {
      this.display3dAccum = 0;
      const alt = this.locomotion.altitude;
      updateWristWatch(
        this.playerGorilla,
        this.locomotion.speed,
        alt,
        this.playerIsLava,
        `Infection · ${this.vrUsername}`,
      );

      const survivors = isMpMatch
        ? this.mpRoster.filter((p) => !p.isLava).length
        : (this.playerIsLava ? 0 : 1) + this.bots.bots.filter((b) => !b.isLava).length;
      const total = isMpMatch ? 1 + this.remotePlayers.getCount() : 1 + this.bots.bots.length;
      const sec = Math.max(0, Math.floor(this.roundTimeLeft));
      const timeStr = `${Math.floor(sec / 60)}:${(sec % 60).toString().padStart(2, '0')}`;
      this.world.updateScoreboard({
        vrUsername: this.vrUsername,
        roomCode: this.roomId,
        statusLine: `SURVIVORS ${survivors}/${total} · ${timeStr}`,
        metaLine:
          this.voiceChat.micState === 'active'
            ? 'Voice Chat: Mic LIVE (3D Spatial) · 1.00x Arm'
            : this.voiceChat.micState === 'muted'
              ? 'Voice Chat: Mic MUTED · Hearing Room'
              : 'Voice Chat: Ready (Tap Mic to Talk)',
        hintLine: 'Left Menu (Y / Stick) = Pop-Up Menu · R-Stick = Turn',
      });
    }

    this.hudEmitAccum += dt;
    if (this.hudEmitAccum >= 0.05) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }
  }

  private stepInfectionMode(dt: number) {
    if (this.roundStatus !== 'active') {
      this.roundResetDelay -= dt;
      if (this.roundResetDelay <= 0) {
        this.startInfection();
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
            this.setBanner(`${bot.name} infected ${other.name}`);
          }
        }
      }
    }

    const survivors =
      (this.playerIsLava ? 0 : 1) + this.bots.bots.filter((b) => !b.isLava).length;

    if (survivors === 0) {
      this.roundStatus = 'lava_win';
      this.roundResetDelay = 4.0;
      soundEngine.playVictory();
      this.setBanner('All Stars Infected! Next round starting...');
    } else if (this.roundTimeLeft <= 0) {
      this.roundStatus = 'survivors_win';
      this.roundResetDelay = 4.0;
      soundEngine.playVictory();
      this.setBanner(
        this.playerIsLava ? 'Survivors escaped this round!' : 'You survived the Sakura Hunt!',
      );
    }
  }

  private emitHud() {
    const altitude = this.locomotion.altitude;
    const isMpMatch = this.remotePlayers ? this.remotePlayers.getCount() > 0 : false;
    const totalGorillas = isMpMatch
      ? 1 + this.remotePlayers.getCount()
      : 1 + this.bots.bots.length;
    const survivorsCount = isMpMatch
      ? this.mpRoster.filter((p) => !p.isLava).length
      : (this.playerIsLava ? 0 : 1) + this.bots.bots.filter((b) => !b.isLava).length;

    const vrControllersActive =
      (this.trackedLeftHand ? 1 : 0) + (this.trackedRightHand ? 1 : 0);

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
      tagsCount: this.tagsCount,
      lastEventText: this.lastEventText,
      roomId: this.roomId,
      vrUsername: this.vrUsername,
      mpConnected: this.mpConnected,
      mpRemoteCount: this.remotePlayers ? this.remotePlayers.getCount() : 0,
      mpRoster: this.mpRoster,
      voiceMicState: this.voiceChat ? this.voiceChat.micState : 'off',
      voicePeerCount: this.voiceChat ? this.voiceChat.getConnectedPeerCount() : 0,
      voiceError: this.voiceChat ? this.voiceChat.lastError : null,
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

    this.world.dispose();
    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
