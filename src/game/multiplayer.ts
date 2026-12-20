import * as THREE from 'three';
import {
  BotSnapshot,
  GameMode,
  MonsterSnapshot,
  RemotePlayerSnapshot,
  StarBadge,
  StarShirt,
} from './types';
import { VoiceSignalPayload } from './voiceChat';

export interface MultiplayerCallbacks {
  onConnectionChange: (connected: boolean) => void;
  onWelcome: (data: {
    playerId: string;
    roomId: string;
    maxPlayers?: number;
    totalOnlinePlayers?: number;
    mode: GameMode;
    roundStatus: 'active' | 'lava_win' | 'survivors_win';
    roundTimeLeft: number;
    roundWinners?: string[];
    shadowHuntWaiting?: boolean;
    players: RemotePlayerSnapshot[];
    bots?: BotSnapshot[];
    monster?: MonsterSnapshot;
  }) => void;
  onRoomState: (data: {
    mode: GameMode;
    maxPlayers?: number;
    totalOnlinePlayers?: number;
    roundStatus: 'active' | 'lava_win' | 'survivors_win';
    roundTimeLeft: number;
    roundWinners?: string[];
    shadowHuntWaiting?: boolean;
    players: RemotePlayerSnapshot[];
    bots?: BotSnapshot[];
    monster?: MonsterSnapshot;
  }) => void;
  onPlayerJoined: (player: RemotePlayerSnapshot) => void;
  onPlayerLeft: (id: string) => void;
  onPlayerTagged: (data: {
    attackerId: string;
    attackerName: string;
    targetId: string;
    targetName: string;
    caught?: boolean;
  }) => void;
  onRoomMode: (data: {
    mode: GameMode;
    totalOnlinePlayers?: number;
    roundStatus: 'active' | 'lava_win' | 'survivors_win';
    roundTimeLeft: number;
    shadowHuntWaiting?: boolean;
    bots?: BotSnapshot[];
    monster?: MonsterSnapshot;
  }) => void;
  onRoundReset: (data: {
    mode: GameMode;
    roundStatus: 'active' | 'lava_win' | 'survivors_win';
    roundTimeLeft: number;
    shadowHuntWaiting?: boolean;
  }) => void;
  onAdminVerified: (isAdmin: boolean) => void;
  onBetaVerified: (isBetaUnlocked: boolean) => void;
  onNameUnlocked?: () => void;
  onVoiceSignal: (fromId: string, signal: VoiceSignalPayload) => void;
  onKicked?: (data: { reason: string; banned: boolean }) => void;
  onNotice?: (message: string) => void;
  onError: (message: string) => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private disposed = false;
  private connected = false;
  private callbacks: MultiplayerCallbacks;

  public playerId: string | null = null;
  public clientId: string;
  public roomId: string;
  public playerName: string;
  public nameLocked = false;
  public preferredMode: GameMode = 'tag';
  public colorHex: number;
  public adminToken: string | null = null;
  public betaToken: string | null = null;
  public shirt: StarShirt = null;
  public badge: StarBadge = null;
  public betaBadge = false;

  constructor(
    initialRoomId: string,
    initialName: string,
    initialColorHex: number,
    callbacks: MultiplayerCallbacks,
  ) {
    this.roomId = initialRoomId;
    this.playerName = initialName;
    this.colorHex = initialColorHex;
    this.callbacks = callbacks;
    this.clientId = this.getOrCreateClientId();
    this.connect();
  }

  private getOrCreateClientId(): string {
    if (typeof window === 'undefined') {
      return `srv_${Math.random().toString(36).slice(2, 12)}`;
    }
    try {
      const existing = window.sessionStorage.getItem('starbraker_client_id');
      if (existing && existing.length >= 4) return existing;
      const created = `cl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem('starbraker_client_id', created);
      return created;
    } catch {
      return `cl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    }
  }

  public isConnected(): boolean {
    return this.connected;
  }

  private connect() {
    if (this.disposed || typeof window === 'undefined') return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.disposed) {
          ws.close();
          return;
        }
        this.connected = true;
        this.callbacks.onConnectionChange(true);
        if (this.pingTimer !== null) {
          window.clearInterval(this.pingTimer);
        }
        this.pingTimer = window.setInterval(() => {
          this.send({ type: 'ping' });
        }, 10000);
        this.send({
          type: 'room:join',
          clientId: this.clientId,
          roomId: this.roomId,
          mode: this.preferredMode,
          name: this.playerName,
          nameLocked: this.nameLocked,
          colorHex: this.colorHex,
          adminToken: this.adminToken,
          betaToken: this.betaToken,
          shirt: this.shirt,
          badge: this.badge,
          betaBadge: this.betaBadge,
        });
      });

      ws.addEventListener('message', (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;

        switch (msg.type) {
          case 'room:welcome': {
            this.playerId = String(msg.playerId);
            this.roomId = String(msg.roomId);
            const rawMode =
              msg.mode === 'infection'
                ? 'tag'
                : msg.mode === 'comp_tag'
                  ? 'comp_tag'
                  : msg.mode === 'shadow_hunt'
                    ? 'shadow_hunt'
                    : 'tag';
            this.callbacks.onWelcome({
              playerId: this.playerId,
              roomId: this.roomId,
              maxPlayers: typeof msg.maxPlayers === 'number' ? msg.maxPlayers : 10,
              totalOnlinePlayers:
                typeof msg.totalOnlinePlayers === 'number' ? msg.totalOnlinePlayers : undefined,
              mode: rawMode,
              roundStatus: msg.roundStatus as 'active' | 'lava_win' | 'survivors_win',
              roundTimeLeft: Number(msg.roundTimeLeft ?? (rawMode === 'shadow_hunt' ? 180 : 150)),
              roundWinners: Array.isArray(msg.roundWinners)
                ? msg.roundWinners.map((w) => String(w))
                : [],
              shadowHuntWaiting: Boolean(msg.shadowHuntWaiting),
              players: Array.isArray(msg.players)
                ? (msg.players as RemotePlayerSnapshot[])
                : [],
              bots: Array.isArray(msg.bots) ? (msg.bots as BotSnapshot[]) : undefined,
              monster: msg.monster as MonsterSnapshot | undefined,
            });
            break;
          }
          case 'room:state': {
            const rawMode =
              msg.mode === 'infection'
                ? 'tag'
                : msg.mode === 'comp_tag'
                  ? 'comp_tag'
                  : msg.mode === 'shadow_hunt'
                    ? 'shadow_hunt'
                    : 'tag';
            this.callbacks.onRoomState({
              mode: rawMode,
              maxPlayers: typeof msg.maxPlayers === 'number' ? msg.maxPlayers : 10,
              totalOnlinePlayers:
                typeof msg.totalOnlinePlayers === 'number' ? msg.totalOnlinePlayers : undefined,
              roundStatus: msg.roundStatus as 'active' | 'lava_win' | 'survivors_win',
              roundTimeLeft: Number(msg.roundTimeLeft ?? (rawMode === 'shadow_hunt' ? 180 : 150)),
              roundWinners: Array.isArray(msg.roundWinners)
                ? msg.roundWinners.map((w) => String(w))
                : [],
              shadowHuntWaiting: Boolean(msg.shadowHuntWaiting),
              players: Array.isArray(msg.players)
                ? (msg.players as RemotePlayerSnapshot[])
                : [],
              bots: Array.isArray(msg.bots) ? (msg.bots as BotSnapshot[]) : undefined,
              monster: msg.monster as MonsterSnapshot | undefined,
            });
            break;
          }
          case 'player:joined': {
            if (msg.player) {
              this.callbacks.onPlayerJoined(msg.player as RemotePlayerSnapshot);
            }
            break;
          }
          case 'player:left': {
            if (typeof msg.id === 'string') {
              this.callbacks.onPlayerLeft(msg.id);
            }
            break;
          }
          case 'player:tagged': {
            this.callbacks.onPlayerTagged({
              attackerId: String(msg.attackerId ?? ''),
              attackerName: String(msg.attackerName ?? 'Star'),
              targetId: String(msg.targetId ?? ''),
              targetName: String(msg.targetName ?? 'Star'),
              caught: Boolean(msg.caught),
            });
            break;
          }
          case 'room:mode': {
            const rawMode =
              msg.mode === 'infection'
                ? 'tag'
                : msg.mode === 'comp_tag'
                  ? 'comp_tag'
                  : msg.mode === 'shadow_hunt'
                    ? 'shadow_hunt'
                    : 'tag';
            this.callbacks.onRoomMode({
              mode: rawMode,
              totalOnlinePlayers:
                typeof msg.totalOnlinePlayers === 'number' ? msg.totalOnlinePlayers : undefined,
              roundStatus: msg.roundStatus as 'active' | 'lava_win' | 'survivors_win',
              roundTimeLeft: Number(msg.roundTimeLeft ?? (rawMode === 'shadow_hunt' ? 180 : 150)),
              shadowHuntWaiting: Boolean(msg.shadowHuntWaiting),
              bots: Array.isArray(msg.bots) ? (msg.bots as BotSnapshot[]) : undefined,
              monster: msg.monster as MonsterSnapshot | undefined,
            });
            break;
          }
          case 'room:round_reset': {
            const rawMode =
              msg.mode === 'infection'
                ? 'tag'
                : msg.mode === 'comp_tag'
                  ? 'comp_tag'
                  : msg.mode === 'shadow_hunt'
                    ? 'shadow_hunt'
                    : 'tag';
            this.callbacks.onRoundReset({
              mode: rawMode,
              roundStatus: msg.roundStatus as 'active' | 'lava_win' | 'survivors_win',
              roundTimeLeft: Number(msg.roundTimeLeft ?? (rawMode === 'shadow_hunt' ? 180 : 150)),
              shadowHuntWaiting: Boolean(msg.shadowHuntWaiting),
            });
            break;
          }
          case 'admin:verified': {
            this.callbacks.onAdminVerified(Boolean(msg.isAdmin));
            break;
          }
          case 'beta:verified': {
            this.callbacks.onBetaVerified(Boolean(msg.isBetaUnlocked));
            break;
          }
          case 'name:unlocked': {
            this.nameLocked = false;
            this.callbacks.onNameUnlocked?.();
            break;
          }
          case 'voice:signal': {
            if (typeof msg.fromId === 'string' && msg.signal && typeof msg.signal === 'object') {
              this.callbacks.onVoiceSignal(msg.fromId, msg.signal as VoiceSignalPayload);
            }
            break;
          }
          case 'player:kicked': {
            this.callbacks.onKicked?.({
              reason: String(msg.reason ?? 'Removed from room'),
              banned: Boolean(msg.banned),
            });
            break;
          }
          case 'room:notice': {
            if (typeof msg.message === 'string') {
              this.callbacks.onNotice?.(msg.message);
            }
            break;
          }
          case 'room:error': {
            if (typeof msg.message === 'string') {
              this.callbacks.onError(msg.message);
            }
            break;
          }
        }
      });

      const handleDisconnect = () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        if (this.pingTimer !== null) {
          window.clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (this.connected) {
          this.connected = false;
          this.callbacks.onConnectionChange(false);
        }
        if (!this.disposed && this.reconnectTimer === null) {
          this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, 2000);
        }
      };

      ws.addEventListener('close', handleDisconnect);
      ws.addEventListener('error', handleDisconnect);
    } catch {
      this.connected = false;
      this.callbacks.onConnectionChange(false);
    }
  }

  private send(payload: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public joinRoom(roomId: string, name?: string) {
    const cleanRoom = roomId.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'SAKURA';
    this.roomId = cleanRoom;
    if (name !== undefined) {
      const cleanName = name.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 20) || 'Star';
      this.playerName = cleanName;
    }
    this.send({
      type: 'room:join',
      clientId: this.clientId,
      roomId: this.roomId,
      mode: this.preferredMode,
      name: this.playerName,
      nameLocked: this.nameLocked,
      colorHex: this.colorHex,
      adminToken: this.adminToken,
      betaToken: this.betaToken,
      shirt: this.shirt,
      badge: this.badge,
      betaBadge: this.betaBadge,
    });
  }

  public updateMeta(name: string, colorHex: number, locked?: boolean) {
    const cleanName = name.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 20) || 'Star';
    this.playerName = cleanName;
    this.colorHex = colorHex;
    if (typeof locked === 'boolean') {
      this.nameLocked = locked;
    }
    this.send({
      type: 'player:meta',
      name: this.playerName,
      colorHex: this.colorHex,
      lockName: Boolean(locked),
    });
  }

  public sendNameUnlock(token: string) {
    this.nameLocked = false;
    this.send({ type: 'player:unlock_name', token });
  }

  public sendAdminAuth(token: string) {
    this.adminToken = token;
    this.send({ type: 'admin:auth', token });
  }

  public sendBetaAuth(token: string) {
    this.betaToken = token;
    this.send({ type: 'beta:auth', token });
  }

  public sendCosmetics(shirt: StarShirt, badge: StarBadge, betaBadge: boolean) {
    this.shirt = shirt;
    this.badge = badge;
    this.betaBadge = betaBadge;
    this.send({ type: 'player:cosmetics', shirt, badge, betaBadge });
  }

  public reportPlayer(targetId: string, reason = 'Misconduct') {
    this.send({ type: 'player:report', targetId, reason });
  }

  public adminAction(targetId: string, action: 'kick' | 'ban') {
    this.send({ type: 'admin:action', targetId, action });
  }

  public setRoomMode(mode: GameMode) {
    this.preferredMode = mode;
    this.send({ type: 'room:set_mode', mode });
  }

  public sendVoiceState(micEnabled: boolean, speaking: boolean, loudness: number) {
    this.send({ type: 'voice:state', micEnabled, speaking, loudness: +loudness.toFixed(3) });
  }

  public sendVoiceSignal(targetId: string, signal: VoiceSignalPayload) {
    this.send({ type: 'voice:signal', targetId, signal });
  }

  public sendPose(
    pos: THREE.Vector3,
    yaw: number,
    headPitch: number,
    headRoll: number,
    leftHand: THREE.Vector3,
    rightHand: THREE.Vector3,
    rightHandDir: THREE.Vector3,
    flashlightOn: boolean,
  ) {
    this.send({
      type: 'pose',
      pos: { x: +pos.x.toFixed(3), y: +pos.y.toFixed(3), z: +pos.z.toFixed(3) },
      yaw: +yaw.toFixed(3),
      headPitch: +headPitch.toFixed(3),
      headRoll: +headRoll.toFixed(3),
      leftHand: { x: +leftHand.x.toFixed(3), y: +leftHand.y.toFixed(3), z: +leftHand.z.toFixed(3) },
      rightHand: {
        x: +rightHand.x.toFixed(3),
        y: +rightHand.y.toFixed(3),
        z: +rightHand.z.toFixed(3),
      },
      rightHandDir: {
        x: +rightHandDir.x.toFixed(3),
        y: +rightHandDir.y.toFixed(3),
        z: +rightHandDir.z.toFixed(3),
      },
      flashlightOn,
    });
  }

  public dispose() {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
