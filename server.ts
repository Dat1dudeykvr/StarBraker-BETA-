import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

type GameMode = 'infection';
type RoundStatus = 'active' | 'lava_win' | 'survivors_win';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface ServerPlayer {
  id: string;
  name: string;
  colorHex: number;
  pos: Vec3;
  yaw: number;
  leftHand: Vec3;
  rightHand: Vec3;
  isLava: boolean;
  tagsCount: number;
  micEnabled: boolean;
  speaking: boolean;
  tagCooldownUntil: number;
  lastHeartbeat: number;
  socket: WebSocket;
}

interface GameRoom {
  id: string;
  mode: GameMode;
  roundStatus: RoundStatus;
  roundEndsAt: number;
  roundResetAt: number;
  players: Map<string, ServerPlayer>;
}

const PORT = Number(process.env.PORT || 3000);
const ROUND_DURATION_MS = 75_000;
const ROUND_RESET_DELAY_MS = 4_000;
const TICK_MS = 50; // 20 Hz server tick
const MAX_PLAYERS_PER_ROOM = 16;

const rooms = new Map<string, GameRoom>();

function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return 'SAKURA';
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  return cleaned.length >= 2 ? cleaned : 'SAKURA';
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'QuestStar';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 14);
  return cleaned.length > 0 ? cleaned : 'QuestStar';
}

function sanitizeColor(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 0xffffff) {
    return raw;
  }
  return 0x6c7f94;
}

function clampVec3(raw: unknown, fallback: Vec3): Vec3 {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const v = raw as Record<string, unknown>;
  const x = typeof v.x === 'number' && Number.isFinite(v.x) ? v.x : fallback.x;
  const y = typeof v.y === 'number' && Number.isFinite(v.y) ? v.y : fallback.y;
  const z = typeof v.z === 'number' && Number.isFinite(v.z) ? v.z : fallback.z;

  const r = Math.hypot(x, z);
  let cx = x;
  let cz = z;
  if (r > 70.0) {
    const s = 70.0 / r;
    cx *= s;
    cz *= s;
  }
  const cy = Math.max(-2.0, Math.min(64.0, y));
  return { x: cx, y: cy, z: cz };
}

function clampHandRelativeToBody(raw: unknown, body: Vec3, fallbackOffset: Vec3): Vec3 {
  const clamped = clampVec3(raw, {
    x: body.x + fallbackOffset.x,
    y: body.y + fallbackOffset.y,
    z: body.z + fallbackOffset.z,
  });
  const dx = clamped.x - body.x;
  const dy = clamped.y - body.y;
  const dz = clamped.z - body.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist > 2.6) {
    const s = 2.6 / dist;
    return { x: body.x + dx * s, y: body.y + dy * s, z: body.z + dz * s };
  }
  return clamped;
}

function getOrCreateRoom(roomId: string): GameRoom {
  let room = rooms.get(roomId);
  if (!room) {
    room = {
      id: roomId,
      mode: 'infection',
      roundStatus: 'active',
      roundEndsAt: Date.now() + ROUND_DURATION_MS,
      roundResetAt: 0,
      players: new Map(),
    };
    rooms.set(roomId, room);
  }
  return room;
}

function sendJson(socket: WebSocket, payload: unknown) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function broadcastToRoom(room: GameRoom, payload: unknown, excludeId?: string) {
  const raw = JSON.stringify(payload);
  for (const player of room.players.values()) {
    if (excludeId && player.id === excludeId) continue;
    if (player.socket.readyState === WebSocket.OPEN) {
      player.socket.send(raw);
    }
  }
}

function serializePlayer(p: ServerPlayer) {
  return {
    id: p.id,
    name: p.name,
    colorHex: p.colorHex,
    pos: p.pos,
    yaw: p.yaw,
    leftHand: p.leftHand,
    rightHand: p.rightHand,
    isLava: p.isLava,
    tagsCount: p.tagsCount,
    micEnabled: p.micEnabled,
    speaking: p.speaking,
  };
}

function distSq(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function startInfectionRound(room: GameRoom, now: number) {
  room.roundStatus = 'active';
  room.roundEndsAt = now + ROUND_DURATION_MS;
  room.roundResetAt = 0;
  const list = Array.from(room.players.values());
  list.forEach((p) => {
    p.isLava = false;
    p.tagsCount = 0;
    p.tagCooldownUntil = now + 1000;
  });
  if (list.length >= 2) {
    const starter = list[Math.floor(Math.random() * list.length)];
    starter.isLava = true;
  }
}

function leaveCurrentRoom(socketRoomRef: { room: GameRoom | null; playerId: string }) {
  const { room, playerId } = socketRoomRef;
  if (!room) return;
  const removed = room.players.get(playerId);
  if (removed) {
    room.players.delete(playerId);
    broadcastToRoom(room, { type: 'player:left', id: playerId });
  }
  if (room.players.size === 0) {
    rooms.delete(room.id);
  }
  socketRoomRef.room = null;
}

async function main() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/rooms', (_req, res) => {
    const activeRooms = Array.from(rooms.values())
      .filter((r) => r.players.size > 0)
      .slice(0, 20)
      .map((r) => ({
        id: r.id,
        players: r.players.size,
        mode: r.mode,
      }));
    res.json({ rooms: activeRooms });
  });

  app.get('/.well-known/assetlinks.json', (_req, res) => {
    const packageName = process.env.QUEST_PACKAGE_NAME || 'com.starbraker.vr';
    const fingerprintsRaw = process.env.QUEST_SHA256_FINGERPRINT || '';
    const fingerprints = fingerprintsRaw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    res.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: packageName,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ]);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve('dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 32768,
  });

  wss.on('connection', (socket) => {
    const playerId = crypto.randomUUID().slice(0, 8);
    const socketRef: { room: GameRoom | null; playerId: string } = {
      room: null,
      playerId,
    };

    socket.on('message', (data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      const now = Date.now();

      if (msg.type === 'room:join') {
        const roomId = sanitizeRoomCode(msg.roomId);
        const name = sanitizeName(msg.name);
        const colorHex = sanitizeColor(msg.colorHex);

        if (socketRef.room && socketRef.room.id !== roomId) {
          leaveCurrentRoom(socketRef);
        }

        const room = getOrCreateRoom(roomId);
        if (!room.players.has(playerId) && room.players.size >= MAX_PLAYERS_PER_ROOM) {
          sendJson(socket, { type: 'room:error', message: 'Room is full (16 Stars max)' });
          return;
        }

        let player = room.players.get(playerId);
        if (!player) {
          const spawnPos = { x: 0, y: 10.4, z: 56.5 };
          player = {
            id: playerId,
            name,
            colorHex,
            pos: spawnPos,
            yaw: 0,
            leftHand: { x: -0.36, y: 10.14, z: 56.0 },
            rightHand: { x: 0.36, y: 10.14, z: 56.0 },
            isLava: false,
            tagsCount: 0,
            micEnabled: false,
            speaking: false,
            tagCooldownUntil: now + 1000,
            lastHeartbeat: now,
            socket,
          };
          room.players.set(playerId, player);
          socketRef.room = room;

          if (room.mode === 'infection' && room.players.size === 2) {
            // Fresh multiplayer match starts with 1 Lava Star when 2nd real player joins
            startInfectionRound(room, now);
          } else if (room.mode === 'infection' && room.players.size > 2) {
            const anyLava = Array.from(room.players.values()).some((p) => p.isLava);
            if (!anyLava) {
              player.isLava = true;
            }
          }

          broadcastToRoom(
            room,
            { type: 'player:joined', player: serializePlayer(player) },
            playerId,
          );
        } else {
          player.name = name;
          player.colorHex = colorHex;
          player.lastHeartbeat = now;
        }

        sendJson(socket, {
          type: 'room:welcome',
          playerId,
          roomId: room.id,
          mode: room.mode,
          roundStatus: room.roundStatus,
          roundTimeLeft: Math.max(0, (room.roundEndsAt - now) / 1000),
          players: Array.from(room.players.values()).map(serializePlayer),
        });
        return;
      }

      const room = socketRef.room;
      if (!room) return;
      const player = room.players.get(playerId);
      if (!player) return;
      player.lastHeartbeat = now;

      if (msg.type === 'pose') {
        const nextPos = clampVec3(msg.pos, player.pos);
        player.pos = nextPos;
        if (typeof msg.yaw === 'number' && Number.isFinite(msg.yaw)) {
          player.yaw = msg.yaw;
        }
        player.leftHand = clampHandRelativeToBody(msg.leftHand, nextPos, {
          x: -0.36,
          y: -0.26,
          z: -0.48,
        });
        player.rightHand = clampHandRelativeToBody(msg.rightHand, nextPos, {
          x: 0.36,
          y: -0.26,
          z: -0.48,
        });
        return;
      }

      if (msg.type === 'player:meta') {
        if (msg.name !== undefined) player.name = sanitizeName(msg.name);
        if (msg.colorHex !== undefined) player.colorHex = sanitizeColor(msg.colorHex);
        return;
      }

      if (msg.type === 'voice:state') {
        player.micEnabled = Boolean(msg.micEnabled);
        player.speaking = player.micEnabled && Boolean(msg.speaking);
        return;
      }

      if (msg.type === 'voice:signal') {
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        if (!targetId || targetId === playerId) return;
        const target = room.players.get(targetId);
        if (!target || !msg.signal || typeof msg.signal !== 'object') return;
        sendJson(target.socket, {
          type: 'voice:signal',
          fromId: playerId,
          signal: msg.signal,
        });
        return;
      }

      if (msg.type === 'room:set_mode') {
        if (msg.mode !== 'infection') return;
        room.mode = 'infection';
        startInfectionRound(room, now);
        broadcastToRoom(room, {
          type: 'room:mode',
          mode: room.mode,
          roundStatus: room.roundStatus,
          roundTimeLeft: Math.max(0, (room.roundEndsAt - now) / 1000),
        });
      }
    });

    socket.on('close', () => {
      leaveCurrentRoom(socketRef);
    });

    socket.on('error', () => {
      leaveCurrentRoom(socketRef);
    });
  });

  // Authoritative 20Hz Multiplayer Sync & Infection Tag Loop
  const tagDistSq = 1.42 * 1.42;
  setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      // Remove stale connections (>30s without message)
      for (const [pid, player] of room.players.entries()) {
        if (now - player.lastHeartbeat > 30_000 || player.socket.readyState !== WebSocket.OPEN) {
          room.players.delete(pid);
          broadcastToRoom(room, { type: 'player:left', id: pid });
        }
      }
      if (room.players.size === 0) {
        rooms.delete(room.id);
        continue;
      }

      const players = Array.from(room.players.values());

      // Server-authoritative Infection Tagging when 2+ real players are in room
      if (room.mode === 'infection' && players.length >= 2) {
        if (room.roundStatus === 'active') {
          let lavaCount = players.filter((p) => p.isLava).length;
          if (lavaCount === 0) {
            const chosen = players[Math.floor(Math.random() * players.length)];
            chosen.isLava = true;
            lavaCount = 1;
          }

          for (let i = 0; i < players.length; i++) {
            const attacker = players[i];
            if (!attacker.isLava || now < attacker.tagCooldownUntil) continue;
            for (let j = 0; j < players.length; j++) {
              if (i === j) continue;
              const target = players[j];
              if (target.isLava || now < target.tagCooldownUntil) continue;

              const hit =
                distSq(attacker.pos, target.pos) < tagDistSq ||
                distSq(attacker.leftHand, target.pos) < tagDistSq ||
                distSq(attacker.rightHand, target.pos) < tagDistSq ||
                distSq(attacker.pos, target.leftHand) < tagDistSq ||
                distSq(attacker.pos, target.rightHand) < tagDistSq;

              if (hit) {
                target.isLava = true;
                target.tagCooldownUntil = now + 1000;
                attacker.tagsCount += 1;
                broadcastToRoom(room, {
                  type: 'player:tagged',
                  attackerId: attacker.id,
                  attackerName: attacker.name,
                  targetId: target.id,
                  targetName: target.name,
                });
              }
            }
          }

          const survivors = players.filter((p) => !p.isLava).length;
          if (survivors === 0) {
            room.roundStatus = 'lava_win';
            room.roundResetAt = now + ROUND_RESET_DELAY_MS;
          } else if (now >= room.roundEndsAt) {
            room.roundStatus = 'survivors_win';
            room.roundResetAt = now + ROUND_RESET_DELAY_MS;
          }
        } else if (now >= room.roundResetAt) {
          startInfectionRound(room, now);
          broadcastToRoom(room, {
            type: 'room:round_reset',
            mode: room.mode,
            roundStatus: room.roundStatus,
            roundTimeLeft: ROUND_DURATION_MS / 1000,
          });
        }
      }

      broadcastToRoom(room, {
        type: 'room:state',
        mode: room.mode,
        roundStatus: room.roundStatus,
        roundTimeLeft: Math.max(0, (room.roundEndsAt - now) / 1000),
        players: players.map(serializePlayer),
      });
    }
  }, TICK_MS);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`StarBraker server listening on port ${PORT}`);
  });
}

void main();
