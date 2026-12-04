import * as THREE from 'three';
import { GameMode, RemotePlayerSnapshot } from './types';
import { VoiceSignalPayload } from './voiceChat';

export interface MultiplayerCallbacks {
  onConnectionChange: (connected: boolean) => void;
  onWelcome: (data: {
    playerId: string;
    roomId: string;
    mode: GameMode;
    roundStatus: 'active' | 'lava_win' | 'survivors_win';
    roundTimeLeft: number;
    players: RemotePlayerSnapshot[];
  }) => void;
  onRoomState: (data: {
    mode: GameMode;
    roundStatus: 'active' | 'lava_win' | 'survivors_win';
    roundTimeLeft: number;
    players: RemotePlayerSnapshot[];
  }) => void;
  onPlayerJoined: (player: RemotePlayerSnapshot) => void;
  onPlayerLeft: (id: string) => void;
  onPlayerTagged: (data: {
    attackerId: string;
    attackerName: string;
    targetId: string;
    targetName: string;
  }) => void;
  onRoomMode: (data: {
    mode: GameMode;
    roundStatus: 'active' | 'lava_win' | 'survivors_win';
    roundTimeLeft: number;
  }) => void;
  onRoundReset: (data: {
    mode: GameMode;
    roundStatus: 'active' | 'lava_win' | 'survivors_win';
    roundTimeLeft: number;
  }) => void;
  onVoiceSignal: (fromId: string, signal: VoiceSignalPayload) => void;
  onError: (message: string) => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private disposed = false;
  private connected = false;
  private callbacks: MultiplayerCallbacks;

  public playerId: string | null = null;
  public roomId: string;
  public playerName: string;
  public colorHex: number;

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
    this.connect();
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
        this.send({
          type: 'room:join',
          roomId: this.roomId,
          name: this.playerName,
          colorHex: this.colorHex,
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
            this.callbacks.onWelcome({
              playerId: this.playerId,
              roomId: this.roomId,
              mode: msg.mode as GameMode,
              roundStatus: msg.roundStatus as 'active' | 'lava_win' | 'survivors_win',
              roundTimeLeft: Number(msg.roundTimeLeft ?? 75),
              players: Array.isArray(msg.players)
                ? (msg.players as RemotePlayerSnapshot[])
                : [],
            });
            break;
          }
          case 'room:state': {
            this.callbacks.onRoomState({
              mode: msg.mode as GameMode,
              roundStatus: msg.roundStatus as 'active' | 'lava_win' | 'survivors_win',
              roundTimeLeft: Number(msg.roundTimeLeft ?? 75),
              players: Array.isArray(msg.players)
                ? (msg.players as RemotePlayerSnapshot[])
                : [],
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
            });
            break;
          }
          case 'room:mode': {
            this.callbacks.onRoomMode({
              mode: msg.mode as GameMode,
              roundStatus: msg.roundStatus as 'active' | 'lava_win' | 'survivors_win',
              roundTimeLeft: Number(msg.roundTimeLeft ?? 75),
            });
            break;
          }
          case 'room:round_reset': {
            this.callbacks.onRoundReset({
              mode: msg.mode as GameMode,
              roundStatus: msg.roundStatus as 'active' | 'lava_win' | 'survivors_win',
              roundTimeLeft: Number(msg.roundTimeLeft ?? 75),
            });
            break;
          }
          case 'voice:signal': {
            if (typeof msg.fromId === 'string' && msg.signal && typeof msg.signal === 'object') {
              this.callbacks.onVoiceSignal(msg.fromId, msg.signal as VoiceSignalPayload);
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
      const cleanName = name.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 14) || 'Star';
      this.playerName = cleanName;
    }
    this.send({
      type: 'room:join',
      roomId: this.roomId,
      name: this.playerName,
      colorHex: this.colorHex,
    });
  }

  public updateMeta(name: string, colorHex: number) {
    const cleanName = name.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 14) || 'Star';
    this.playerName = cleanName;
    this.colorHex = colorHex;
    this.send({
      type: 'player:meta',
      name: this.playerName,
      colorHex: this.colorHex,
    });
  }

  public setRoomMode(mode: GameMode) {
    this.send({ type: 'room:set_mode', mode });
  }

  public sendVoiceState(micEnabled: boolean, speaking: boolean) {
    this.send({ type: 'voice:state', micEnabled, speaking });
  }

  public sendVoiceSignal(targetId: string, signal: VoiceSignalPayload) {
    this.send({ type: 'voice:signal', targetId, signal });
  }

  public sendPose(
    pos: THREE.Vector3,
    yaw: number,
    leftHand: THREE.Vector3,
    rightHand: THREE.Vector3,
  ) {
    this.send({
      type: 'pose',
      pos: { x: +pos.x.toFixed(3), y: +pos.y.toFixed(3), z: +pos.z.toFixed(3) },
      yaw: +yaw.toFixed(3),
      leftHand: { x: +leftHand.x.toFixed(3), y: +leftHand.y.toFixed(3), z: +leftHand.z.toFixed(3) },
      rightHand: {
        x: +rightHand.x.toFixed(3),
        y: +rightHand.y.toFixed(3),
        z: +rightHand.z.toFixed(3),
      },
    });
  }

  public dispose() {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
