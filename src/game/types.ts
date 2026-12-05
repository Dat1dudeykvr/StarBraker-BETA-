import * as THREE from 'three';

export type GameMode = 'tag' | 'shadow_hunt';

export type CameraViewMode = 'first_person' | 'third_person';

export type LocomotionStyle = 'gorilla_pure';

export type SurfaceType = 'grass' | 'wood' | 'bark' | 'stone' | 'leaves' | 'water';

export type StarShirt = 'beta_tester' | null;
export type StarBadge = 'admin' | null;

export interface BoxCollider {
  kind: 'box';
  center: THREE.Vector3;
  halfExtents: THREE.Vector3;
  quaternion: THREE.Quaternion;
  invQuaternion: THREE.Quaternion;
  surface: SurfaceType;
  bounceBoost?: number;
}

export interface CylinderCollider {
  kind: 'cylinder';
  base: THREE.Vector3;
  axis: THREE.Vector3;
  height: number;
  radiusBottom: number;
  radiusTop: number;
  surface: SurfaceType;
}

export interface SphereCollider {
  kind: 'sphere';
  center: THREE.Vector3;
  radius: number;
  scaleY?: number;
  surface: SurfaceType;
  bounceBoost?: number;
}

export type WorldCollider = BoxCollider | CylinderCollider | SphereCollider;

export interface StarColorOption {
  id: string;
  name: string;
  hex: number;
  css: string;
}

export const GORILLA_COLORS: StarColorOption[] = [
  { id: 'slate', name: 'Storm Star', hex: 0x6c7f94, css: '#6c7f94' },
  { id: 'sakura', name: 'Sakura Star', hex: 0xd9799b, css: '#d9799b' },
  { id: 'moss', name: 'Jade Star', hex: 0x458059, css: '#458059' },
  { id: 'cobalt', name: 'River Star', hex: 0x3b74ad, css: '#3b74ad' },
  { id: 'ochre', name: 'Amber Star', hex: 0xb86532, css: '#b86532' },
  { id: 'frost', name: 'Cloud Star', hex: 0xc8d2dc, css: '#c8d2dc' },
];

export type VoiceMicState = 'off' | 'active' | 'muted' | 'denied';

export interface RemotePlayerSnapshot {
  id: string;
  name: string;
  colorHex: number;
  pos: { x: number; y: number; z: number };
  yaw: number;
  headPitch?: number;
  headRoll?: number;
  leftHand: { x: number; y: number; z: number };
  rightHand: { x: number; y: number; z: number };
  rightHandDir?: { x: number; y: number; z: number };
  flashlightOn?: boolean;
  isLava: boolean;
  tagsCount: number;
  micEnabled?: boolean;
  speaking?: boolean;
  loudness?: number;
  shirt?: StarShirt;
  badge?: StarBadge;
  betaBadge?: boolean;
  isAdmin?: boolean;
}

export interface BotSnapshot {
  id: string;
  name: string;
  colorHex: number;
  pos: { x: number; y: number; z: number };
  yaw: number;
  isLava: boolean;
}

export interface MonsterSnapshot {
  active: boolean;
  pos: { x: number; y: number; z: number };
  yaw: number;
  alerted: boolean;
  targetName: string | null;
}

export interface HudSnapshot {
  speed: number;
  altitude: number;
  maxAltitude: number;
  isVrActive: boolean;
  vrSupported: boolean;
  vrControllersActive: number;
  vrMenuOpen: boolean;
  locomotionStyle: LocomotionStyle;
  mode: GameMode;
  playerIsLava: boolean;
  survivorsCount: number;
  totalGorillas: number;
  roundTimeLeft: number;
  roundStatus: 'active' | 'lava_win' | 'survivors_win';
  roundWinners: string[];
  tagsCount: number;
  lastEventText: string | null;
  roomId: string;
  vrUsername: string;
  mpConnected: boolean;
  mpRemoteCount: number;
  totalOnlinePlayers: number;
  mpRoster: {
    id: string;
    name: string;
    isLava: boolean;
    isSelf: boolean;
    micEnabled: boolean;
    speaking: boolean;
    shirt: StarShirt;
    badge: StarBadge;
    betaBadge: boolean;
  }[];
  voiceMicState: VoiceMicState;
  voicePeerCount: number;
  voiceError: string | null;
  loudness: number;
  tooLoud: boolean;
  flashlightOn: boolean;
  horrorMonsterAlert: boolean;
  shirt: StarShirt;
  badge: StarBadge;
  betaBadge: boolean;
  isAdmin: boolean;
  adminClaimed: boolean;
  isBetaUnlocked: boolean;
  betaClaimed: boolean;
}
