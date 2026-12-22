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
    nextRoundIn?: number;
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
    nextRoundIn?: number;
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

function parseMode(raw: unknown): GameMode {
  return raw === 'comp_tag' ? 'comp_tag' : raw === 'shadow_hunt' ? 'shadow_hunt' : 'tag';
}

function defaultRoundSeconds(mode: GameMode): number {
  return mode === 'shadow_hunt' ? 180 : 150;
}

function parseRoundStatus(raw: unknown): 'active' | 'lava_win' | 'survivors_win' {
  return raw === 'lava_win' || raw === 'survivors_win' ? raw : 'active';
}

const PING_INTERVAL_MS = 4000;
// The server answers every ping and streams room state at 20Hz, so total silence this long = dead link
const STALE_AFTER_MS = 12000;
const CONNECT_TIMEOUT_MS = 10000;
const JOIN_RETRY_MS = 3000;
const MAX_JOIN_RETRIES = 10;

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private connectTimer: number | null = null;
  private joinRetryTimer: number | null = null;
  private wakeTimer: number | null = null;
  private disposed = false;
  /** true only while the server has actually put us in a room (after room:welcome) */
  private joined = false;
  /** set after being kicked/banned so we never silently re-join on reconnect */
  private removedFromRoom = false;
  private reconnectAttempts = 0;
  private joinRetries = 0;
  private lastMessageAt = 0;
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
    if (typeof window !== 'undefined') {
      // Quest browsers freeze/kill sockets when the headset sleeps or the tab is hidden:
      // check the link as soon as the player is back instead of waiting for a slow timeout.
      document.addEventListener('visibilitychange', this.handleVisibility);
      window.addEventListener('online', this.handleOnline);
    }
    this.connect();
  }

  private handleVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.scheduleWakeCheck();
    }
  };

  private handleOnline = () => {
    this.scheduleWakeCheck();
  };

  private scheduleWakeCheck() {
    if (this.disposed || typeof window === 'undefined') return;
    if (this.wakeTimer !== null) window.clearTimeout(this.wakeTimer);
    // Small delay so messages queued while we were asleep can arrive first
    this.wakeTimer = window.setTimeout(() => {
      this.wakeTimer = null;
      this.reconnectNow();
    }, 1200);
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

  /** True only while we are really inside a room on the server (not merely a half-open socket). */
  public isConnected(): boolean {
    return this.joined;
  }

  private setJoined(next: boolean) {
    if (this.joined === next) return;
    this.joined = next;
    this.callbacks.onConnectionChange(next);
  }

  private clearConnectTimer() {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearJoinRetry() {
    if (this.joinRetryTimer !== null) {
      window.clearTimeout(this.joinRetryTimer);
      this.joinRetryTimer = null;
    }
  }

  private stopTimers() {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private startTimers(ws: WebSocket) {
    this.stopTimers();
    this.pingTimer = window.setInterval(() => {
      this.send({ type: 'ping' });
    }, PING_INTERVAL_MS);
    this.watchdogTimer = window.setInterval(() => {
      if (this.ws !== ws) return;
      if (Date.now() - this.lastMessageAt > STALE_AFTER_MS) {
        this.dropSocket(ws);
      }
    }, 2000);
  }

  private scheduleReconnect() {
    if (this.disposed || typeof window === 'undefined' || this.reconnectTimer !== null) return;
    const attempt = this.reconnectAttempts++;
    const base = Math.min(10000, 1000 * 2 ** Math.min(attempt, 4)); // 1s, 2s, 4s, 8s, 10s...
    const delay = base * (0.75 + Math.random() * 0.5);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  /** Tears a socket down for good and starts the reconnect cycle. Safe to call more than once. */
  private dropSocket(ws: WebSocket) {
    const wasCurrent = this.ws === ws;
    if (wasCurrent) this.ws = null;
    try {
      ws.close();
    } catch {
      // ignore close errors on dead sockets
    }
    if (!wasCurrent) return;
    this.clearConnectTimer();
    this.stopTimers();
    const wasJoined = this.joined;
    this.setJoined(false);
    if (wasJoined) {
      this.callbacks.onNotice?.('Connection lost — reconnecting…');
    }
    this.scheduleReconnect();
  }

  /** Called when the player comes back (tab visible / network back): reconnect right away if needed. */
  private reconnectNow() {
    if (this.disposed) return;
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.CONNECTING) return;
    if (ws && ws.readyState === WebSocket.OPEN) {
      if (Date.now() - this.lastMessageAt <= STALE_AFTER_MS / 2) return; // link is alive
      this.dropSocket(ws);
    }
    this.reconnectAttempts = 0;
    this.connect();
  }

  private connect() {
    if (this.disposed || typeof window === 'undefined') return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const existing = this.ws;
    if (
      existing &&
      (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    // A server that is still waking up (cold start) can leave a socket hanging — give up and retry.
    this.clearConnectTimer();
    this.connectTimer = window.setTimeout(() => {
      this.connectTimer = null;
      if (this.ws === ws && ws.readyState !== WebSocket.OPEN) {
        this.dropSocket(ws);
      }
    }, CONNECT_TIMEOUT_MS);

    ws.addEventListener('open', () => {
      if (this.disposed || this.ws !== ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }
      this.clearConnectTimer();
      this.lastMessageAt = Date.now();
      this.startTimers(ws);
      if (!this.removedFromRoom) {
        this.sendJoin();
      }
    });

    ws.addEventListener('message', (event) => {
      if (this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      this.handleMessage(event.data);
    });

    ws.addEventListener('close', () => this.dropSocket(ws));
    ws.addEventListener('error', () => this.dropSocket(ws));
  }

  private handleMessage(raw: unknown) {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(raw)) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'pong': {
        break;
      }
      case 'room:welcome': {
        this.joinRetries = 0;
        this.clearJoinRetry();
        this.reconnectAttempts = 0;
        this.removedFromRoom = false;
        this.playerId = String(msg.playerId);
        this.roomId = String(msg.roomId);
        const mode = parseMode(msg.mode);
        // Mark "in a room" BEFORE the welcome callback so the engine is already in multiplayer mode
        this.setJoined(true);
        this.callbacks.onWelcome({
          playerId: this.playerId,
          roomId: this.roomId,
          maxPlayers: typeof msg.maxPlayers === 'number' ? msg.maxPlayers : 10,
          totalOnlinePlayers:
            typeof msg.totalOnlinePlayers === 'number' ? msg.totalOnlinePlayers : undefined,
          mode,
          roundStatus: parseRoundStatus(msg.roundStatus),
          roundTimeLeft: Number(msg.roundTimeLeft ?? defaultRoundSeconds(mode)),
          nextRoundIn: typeof msg.nextRoundIn === 'number' ? msg.nextRoundIn : undefined,
          roundWinners: Array.isArray(msg.roundWinners) ? msg.roundWinners.map((w) => String(w)) : [],
          shadowHuntWaiting: Boolean(msg.shadowHuntWaiting),
          players: Array.isArray(msg.players) ? (msg.players as RemotePlayerSnapshot[]) : [],
          bots: Array.isArray(msg.bots) ? (msg.bots as BotSnapshot[]) : undefined,
          monster: msg.monster as MonsterSnapshot | undefined,
        });
        break;
      }
      case 'room:state': {
        // Ignore stray snapshots that arrive after we were removed from the room
        if (!this.joined) break;
        const mode = parseMode(msg.mode);
        this.callbacks.onRoomState({
          mode,
          maxPlayers: typeof msg.maxPlayers === 'number' ? msg.maxPlayers : 10,
          totalOnlinePlayers:
            typeof msg.totalOnlinePlayers === 'number' ? msg.totalOnlinePlayers : undefined,
          roundStatus: parseRoundStatus(msg.roundStatus),
          roundTimeLeft: Number(msg.roundTimeLeft ?? defaultRoundSeconds(mode)),
          nextRoundIn: typeof msg.nextRoundIn === 'number' ? msg.nextRoundIn : undefined,
          roundWinners: Array.isArray(msg.roundWinners) ? msg.roundWinners.map((w) => String(w)) : [],
          shadowHuntWaiting: Boolean(msg.shadowHuntWaiting),
          players: Array.isArray(msg.players) ? (msg.players as RemotePlayerSnapshot[]) : [],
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
        const mode = parseMode(msg.mode);
        this.callbacks.onRoomMode({
          mode,
          totalOnlinePlayers:
            typeof msg.totalOnlinePlayers === 'number' ? msg.totalOnlinePlayers : undefined,
          roundStatus: parseRoundStatus(msg.roundStatus),
          roundTimeLeft: Number(msg.roundTimeLeft ?? defaultRoundSeconds(mode)),
          shadowHuntWaiting: Boolean(msg.shadowHuntWaiting),
          bots: Array.isArray(msg.bots) ? (msg.bots as BotSnapshot[]) : undefined,
          monster: msg.monster as MonsterSnapshot | undefined,
        });
        break;
      }
      case 'room:round_reset': {
        const mode = parseMode(msg.mode);
        this.callbacks.onRoundReset({
          mode,
          roundStatus: parseRoundStatus(msg.roundStatus),
          roundTimeLeft: Number(msg.roundTimeLeft ?? defaultRoundSeconds(mode)),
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
        // The server has already taken us out of the room: stop acting as if we were still in it,
        // and never auto-rejoin (that would silently undo a kick/ban).
        this.removedFromRoom = true;
        this.clearJoinRetry();
        this.setJoined(false);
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
          if (!this.joined) {
            this.scheduleJoinRetry(msg.message);
          }
        }
        break;
      }
    }
  }

  /**
   * A join can be refused because our username is still held by an old/ghost session or the room is
   * momentarily full. Keep trying in the background instead of leaving the player stuck "connected" but
   * in no room. Bans / reserved names are never retried.
   */
  private scheduleJoinRetry(message: string) {
    if (this.disposed || this.removedFromRoom) return;
    if (!/already taken|is full/i.test(message)) return;
    if (this.joinRetries >= MAX_JOIN_RETRIES) {
      this.joinRetries = 0;
      this.callbacks.onNotice?.(
        'Could not join the room — playing offline. Change your username or room code and try again.',
      );
      return;
    }
    if (this.joinRetryTimer !== null) return;
    this.joinRetries += 1;
    this.joinRetryTimer = window.setTimeout(() => {
      this.joinRetryTimer = null;
      if (!this.joined && !this.disposed && !this.removedFromRoom) {
        this.sendJoin();
      }
    }, JOIN_RETRY_MS);
  }

  private send(payload: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private sendJoin() {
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

  public joinRoom(roomId: string, name?: string) {
    const cleanRoom = roomId.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'SAKURA';
    this.roomId = cleanRoom;
    if (name !== undefined) {
      const cleanName = name.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 20) || 'Star';
      this.playerName = cleanName;
    }
    // An explicit request from the player always counts, even after a kick
    this.removedFromRoom = false;
    this.joinRetries = 0;
    this.clearJoinRetry();
    this.sendJoin();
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
    if (typeof window !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibility);
      window.removeEventListener('online', this.handleOnline);
      if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
      if (this.wakeTimer !== null) window.clearTimeout(this.wakeTimer);
      this.clearConnectTimer();
      this.clearJoinRetry();
    }
    this.reconnectTimer = null;
    this.wakeTimer = null;
    this.stopTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }
}
