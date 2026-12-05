import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

type GameMode = 'tag' | 'shadow_hunt';
type RoundStatus = 'active' | 'lava_win' | 'survivors_win';
type StarShirt = 'beta_tester' | null;
type StarBadge = 'admin' | null;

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
  rightHandDir: Vec3;
  flashlightOn: boolean;
  isLava: boolean;
  tagsCount: number;
  micEnabled: boolean;
  speaking: boolean;
  loudness: number;
  shirt: StarShirt;
  badge: StarBadge;
  isAdmin: boolean;
  tagCooldownUntil: number;
  lastHeartbeat: number;
  lastPoseTime: number;
  speed: number;
  socket: WebSocket;
}

interface ServerBot {
  id: string;
  name: string;
  colorHex: number;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  isLava: boolean;
  perchIndex: number;
  hopTimer: number;
  tagCooldownUntil: number;
}

interface ServerMonster {
  pos: Vec3;
  yaw: number;
  alerted: boolean;
  targetId: string | null;
  targetName: string | null;
  alertTimerMs: number;
  attackCooldownUntil: number;
  patrolNode: number;
}

interface GameRoom {
  id: string;
  mode: GameMode;
  roundStatus: RoundStatus;
  roundEndsAt: number;
  roundResetAt: number;
  roundWinners: string[];
  players: Map<string, ServerPlayer>;
  bots: ServerBot[];
  monster: ServerMonster;
}

interface StoredAdminHash {
  salt: string;
  hash: string;
}

const PORT = Number(process.env.PORT || 3000);
const ROUND_DURATION_MS = 120_000; // 2 minutes for Tag
const ROUND_RESET_DELAY_MS = 5_000;
const TICK_MS = 50; // 20 Hz server tick
const MAX_TAG_PLAYERS = 10;
const MAX_SHADOW_HUNT_PLAYERS = 10;
const TARGET_TAG_TOTAL = 10; // 1 human + 9 AI = 10 max -> each joining human replaces 1 AI until 10 humans!
const ADMIN_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const ADMIN_HASH_FILE = path.resolve('.starbraker-admin.json');

function getMaxPlayersForRoom(room: GameRoom): number {
  return room.mode === 'tag' ? MAX_TAG_PLAYERS : MAX_SHADOW_HUNT_PLAYERS;
}

function getTotalPlayersOnline(): number {
  let total = 0;
  for (const r of rooms.values()) {
    total += r.players.size;
  }
  return total;
}

const BOT_SEED = [
  { id: 'bramble', name: 'Bramble', colorHex: 0x3b6e4c, spawn: { x: -18.0, y: 2.2, z: -18.0 } },
  { id: 'kodiak', name: 'Kodiak', colorHex: 0x2c5c8f, spawn: { x: 22.0, y: 2.2, z: -16.0 } },
  { id: 'zephyr', name: 'Zephyr', colorHex: 0x6b3f6e, spawn: { x: -22.0, y: 2.2, z: 15.0 } },
  { id: 'ember', name: 'Ember', colorHex: 0x9b542b, spawn: { x: 24.0, y: 2.2, z: 22.0 } },
  { id: 'willow', name: 'Willow', colorHex: 0xd9799b, spawn: { x: -32.0, y: 3.0, z: -4.0 } },
  { id: 'cipher', name: 'Cipher', colorHex: 0x4b7bec, spawn: { x: 10.0, y: 3.0, z: -34.0 } },
  { id: 'nova', name: 'Nova', colorHex: 0xa55eea, spawn: { x: -12.0, y: 3.0, z: -38.0 } },
  { id: 'pebble', name: 'Pebble', colorHex: 0x778ca3, spawn: { x: 34.0, y: 3.0, z: 4.0 } },
  { id: 'sprout', name: 'Sprout', colorHex: 0x20bf6b, spawn: { x: -30.0, y: 3.0, z: 28.0 } },
];

const TAG_PERCHES: Vec3[] = [
  { x: -4.0, y: 0.8, z: 18.0 },
  { x: 19.5, y: 4.2, z: -13.5 },
  { x: 26.0, y: 6.2, z: -25.0 },
  { x: 10.0, y: 6.4, z: -19.5 },
  { x: -6.0, y: 7.6, z: -7.0 },
  { x: 2.0, y: 9.8, z: -42.0 },
  { x: -34.0, y: 8.0, z: -28.0 },
  { x: 27.0, y: 2.5, z: 21.0 },
  { x: 0.0, y: 4.0, z: 38.0 },
];

// Large 176m x 176m Shadow Hunt corridor + 6 doorway + 6 hiding-room navigation graph
// Matches world.ts haunted labyrinth layout!
const HALLWAY_GRID_X = [-60, -30, 0, 30, 60];
const HALLWAY_GRID_Z = [-60, -20, 20, 60];

const HIDING_ROOMS = [
  { cx: -45, cz: 40, doors: [{ x: -60, z: 40 }, { x: -45, z: 60 }] },
  { cx: 15, cz: 40, doors: [{ x: 0, z: 40 }, { x: 15, z: 60 }] },
  { cx: -15, cz: 0, doors: [{ x: 0, z: 0 }, { x: -15, z: -20 }] },
  { cx: 45, cz: 0, doors: [{ x: 30, z: 0 }, { x: 45, z: -20 }] },
  { cx: -45, cz: -40, doors: [{ x: -30, z: -40 }, { x: -45, z: -20 }] },
  { cx: 15, cz: -40, doors: [{ x: 0, z: -40 }, { x: 15, z: -20 }] },
];

const HALLWAY_NODES: Vec3[] = [];
const HALLWAY_EDGES: number[][] = [];

function addGraphNode(x: number, z: number): number {
  const existing = HALLWAY_NODES.findIndex((n) => Math.abs(n.x - x) < 0.2 && Math.abs(n.z - z) < 0.2);
  if (existing !== -1) return existing;
  HALLWAY_NODES.push({ x, y: 1.5, z });
  HALLWAY_EDGES.push([]);
  return HALLWAY_NODES.length - 1;
}

function linkGraphNodes(a: number, b: number) {
  if (a === b) return;
  if (!HALLWAY_EDGES[a].includes(b)) HALLWAY_EDGES[a].push(b);
  if (!HALLWAY_EDGES[b].includes(a)) HALLWAY_EDGES[b].push(a);
}

(() => {
  for (let r = 0; r < HALLWAY_GRID_Z.length; r++) {
    for (let c = 0; c < HALLWAY_GRID_X.length; c++) {
      const idx = addGraphNode(HALLWAY_GRID_X[c], HALLWAY_GRID_Z[r]);
      if (c > 0) linkGraphNodes(idx, addGraphNode(HALLWAY_GRID_X[c - 1], HALLWAY_GRID_Z[r]));
      if (r > 0) linkGraphNodes(idx, addGraphNode(HALLWAY_GRID_X[c], HALLWAY_GRID_Z[r - 1]));
    }
  }
  for (const room of HIDING_ROOMS) {
    const roomIdx = addGraphNode(room.cx, room.cz);
    for (const d of room.doors) {
      const doorIdx = addGraphNode(d.x, d.z);
      linkGraphNodes(roomIdx, doorIdx);
      // Link doorway node to its enclosing corridor endpoints on the same axis
      for (let i = 0; i < 20; i++) {
        const g = HALLWAY_NODES[i];
        const sameX = Math.abs(g.x - d.x) < 0.2 && Math.abs(g.z - d.z) <= 21;
        const sameZ = Math.abs(g.z - d.z) < 0.2 && Math.abs(g.x - d.x) <= 16;
        if (sameX || sameZ) {
          linkGraphNodes(doorIdx, i);
        }
      }
    }
  }
})();

function isInHidingRoom(pos: Vec3): boolean {
  for (const r of HIDING_ROOMS) {
    if (Math.abs(pos.x - r.cx) < 11.4 && Math.abs(pos.z - r.cz) < 16.4) {
      return true;
    }
  }
  return false;
}

const rooms = new Map<string, GameRoom>();
const adminSessions = new Map<string, number>();

let persistedAdminHash: StoredAdminHash | null = null;
try {
  if (fs.existsSync(ADMIN_HASH_FILE)) {
    const raw = JSON.parse(fs.readFileSync(ADMIN_HASH_FILE, 'utf8')) as Partial<StoredAdminHash>;
    if (typeof raw.salt === 'string' && typeof raw.hash === 'string') {
      persistedAdminHash = { salt: raw.salt, hash: raw.hash };
    }
  }
} catch {
  persistedAdminHash = null;
}

function sakuraGroundHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const streamCenterX = -4.2 + Math.sin(z * 0.045) * 6.2;
  const distToStream = Math.abs(x - streamCenterX);
  const streamDip =
    r < 60 && distToStream < 4.2 ? -0.42 * Math.cos((distToStream / 4.2) * (Math.PI * 0.5)) : 0;
  const hillDist = Math.hypot(x - 26.0, z + 25.0);
  const pagodaHill =
    hillDist < 16.0 ? 2.6 * Math.pow(Math.cos((hillDist / 16.0) * (Math.PI * 0.5)), 1.4) : 0;
  const startDist = Math.hypot(x, z - 56.5);
  const startHill =
    startDist < 14.0 ? 4.4 * Math.pow(Math.cos((startDist / 14.0) * (Math.PI * 0.5)), 1.3) : 0;
  const undulation =
    Math.sin(x * 0.05) * Math.cos(z * 0.05) * 0.52 +
    Math.sin(x * 0.12 + 1.1) * Math.sin(z * 0.11) * 0.2;
  let rim = 0;
  if (r > 60.0) {
    const t = Math.min(1, (r - 60.0) / 28);
    const smooth = t * t * (3 - 2 * t);
    rim = smooth * 18.0 + Math.sin(Math.atan2(z, x) * 6) * smooth * 2.2;
  }
  const centerFade = Math.min(1, Math.max(0, (r - 8) / 14));
  return undulation * centerFade + streamDip + pagodaHill + startHill + rim;
}

function nextHallwayStep(fromPos: Vec3, goalPos: Vec3): Vec3 {
  let startNode = 0;
  let goalNode = 0;
  let minS = Infinity;
  let minG = Infinity;
  for (let i = 0; i < HALLWAY_NODES.length; i++) {
    const ds = distSq(fromPos, HALLWAY_NODES[i]);
    if (ds < minS) {
      minS = ds;
      startNode = i;
    }
    const dg = distSq(goalPos, HALLWAY_NODES[i]);
    if (dg < minG) {
      minG = dg;
      goalNode = i;
    }
  }
  if (startNode === goalNode) return goalPos;

  // BFS shortest hallway corridor hop
  const visited = new Array<boolean>(HALLWAY_NODES.length).fill(false);
  const parent = new Array<number>(HALLWAY_NODES.length).fill(-1);
  const queue: number[] = [startNode];
  visited[startNode] = true;

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === goalNode) break;
    for (const next of HALLWAY_EDGES[cur]) {
      if (!visited[next]) {
        visited[next] = true;
        parent[next] = cur;
        queue.push(next);
      }
    }
  }

  let step = goalNode;
  while (parent[step] !== -1 && parent[step] !== startNode) {
    step = parent[step];
  }
  return HALLWAY_NODES[step];
}

function hashPasscode(passcode: string, saltHex?: string): StoredAdminHash {
  const salt = saltHex ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  const aBuf = Buffer.from(aHex, 'hex');
  const bBuf = Buffer.from(bHex, 'hex');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function isAdminConfigured(): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  return Boolean((envPass && envPass.length >= 4) || persistedAdminHash);
}

function verifyAdminPasscode(passcode: string): boolean {
  const clean = passcode.trim();
  if (clean.length < 4) return false;
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass && envPass.length >= 4) {
    const a = crypto.createHash('sha256').update(clean).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (persistedAdminHash) {
    const candidate = hashPasscode(clean, persistedAdminHash.salt);
    return timingSafeHexEqual(candidate.hash, persistedAdminHash.hash);
  }
  return false;
}

function createAdminToken(): string {
  const token = crypto.randomBytes(32).toString('hex');
  adminSessions.set(token, Date.now() + ADMIN_TOKEN_TTL_MS);
  return token;
}

function verifyAdminToken(token: unknown): boolean {
  if (typeof token !== 'string' || token.length < 16) return false;
  const exp = adminSessions.get(token);
  if (!exp) return false;
  if (Date.now() > exp) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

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

function sanitizeShirt(raw: unknown): StarShirt {
  return raw === 'beta_tester' ? 'beta_tester' : null;
}

function clampVec3(raw: unknown, fallback: Vec3, maxRadius = 108.0): Vec3 {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const v = raw as Record<string, unknown>;
  const x = typeof v.x === 'number' && Number.isFinite(v.x) ? v.x : fallback.x;
  const y = typeof v.y === 'number' && Number.isFinite(v.y) ? v.y : fallback.y;
  const z = typeof v.z === 'number' && Number.isFinite(v.z) ? v.z : fallback.z;

  const r = Math.hypot(x, z);
  let cx = x;
  let cz = z;
  if (r > maxRadius) {
    const s = maxRadius / r;
    cx *= s;
    cz *= s;
  }
  const cy = Math.max(-2.0, Math.min(64.0, y));
  return { x: cx, y: cy, z: cz };
}

function clampUnitVec3(raw: unknown, fallback: Vec3): Vec3 {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const v = raw as Record<string, unknown>;
  const x = typeof v.x === 'number' && Number.isFinite(v.x) ? v.x : fallback.x;
  const y = typeof v.y === 'number' && Number.isFinite(v.y) ? v.y : fallback.y;
  const z = typeof v.z === 'number' && Number.isFinite(v.z) ? v.z : fallback.z;
  const len = Math.hypot(x, y, z);
  if (len < 0.001) return { ...fallback };
  return { x: x / len, y: y / len, z: z / len };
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

function createInitialBots(): ServerBot[] {
  return BOT_SEED.map((b, idx) => ({
    id: b.id,
    name: b.name,
    colorHex: b.colorHex,
    pos: { ...b.spawn },
    vel: { x: 0, y: 0, z: 0 },
    yaw: idx * 1.4,
    isLava: idx === 0,
    perchIndex: idx % TAG_PERCHES.length,
    hopTimer: 0.2 * idx,
    tagCooldownUntil: 0,
  }));
}

function createInitialMonster(): ServerMonster {
  return {
    pos: { x: 0, y: 1.5, z: -20 },
    yaw: 0,
    alerted: false,
    targetId: null,
    targetName: null,
    alertTimerMs: 0,
    attackCooldownUntil: 0,
    patrolNode: 2,
  };
}

function getOrCreateRoom(roomId: string): GameRoom {
  let room = rooms.get(roomId);
  if (!room) {
    room = {
      id: roomId,
      mode: 'tag',
      roundStatus: 'active',
      roundEndsAt: Date.now() + ROUND_DURATION_MS,
      roundResetAt: 0,
      roundWinners: [],
      players: new Map(),
      bots: createInitialBots(),
      monster: createInitialMonster(),
    };
    rooms.set(roomId, room);
  }
  return room;
}

function getActiveBots(room: GameRoom): ServerBot[] {
  if (room.mode !== 'tag') return [];
  const needed = Math.max(0, Math.min(room.bots.length, TARGET_TAG_TOTAL - room.players.size));
  return room.bots.slice(0, needed);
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
    rightHandDir: p.rightHandDir,
    flashlightOn: p.flashlightOn,
    isLava: p.isLava,
    tagsCount: p.tagsCount,
    micEnabled: p.micEnabled,
    speaking: p.speaking,
    loudness: p.loudness,
    shirt: p.shirt,
    badge: p.badge,
    isAdmin: p.isAdmin,
  };
}

function serializeBot(b: ServerBot) {
  return {
    id: b.id,
    name: b.name,
    colorHex: b.colorHex,
    pos: b.pos,
    yaw: b.yaw,
    isLava: b.isLava,
  };
}

function serializeMonster(room: GameRoom) {
  return {
    active: room.mode === 'shadow_hunt',
    pos: room.monster.pos,
    yaw: room.monster.yaw,
    alerted: room.monster.alerted,
    targetName: room.monster.targetName,
  };
}

function distSq(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function startModeRound(room: GameRoom, mode: GameMode, now: number) {
  room.mode = mode;
  room.roundStatus = 'active';
  room.roundEndsAt = mode === 'tag' ? now + ROUND_DURATION_MS : 0;
  room.roundResetAt = 0;
  room.roundWinners = [];
  room.monster = createInitialMonster();
  room.bots = createInitialBots();

  const list = Array.from(room.players.values());
  list.forEach((p) => {
    p.isLava = false;
    p.tagsCount = 0;
    p.tagCooldownUntil = now + 1000;
    p.flashlightOn = false;
  });

  if (mode === 'tag') {
    const activeBots = getActiveBots(room);
    activeBots.forEach((b) => {
      b.isLava = false;
      b.tagCooldownUntil = now + 1000;
    });
    if (activeBots.length > 0 && list.length <= 1) {
      // Solo human starts as runner, 1st AI starts as Lava
      activeBots[0].isLava = true;
    } else if (list.length >= 2) {
      const starter = list[Math.floor(Math.random() * list.length)];
      starter.isLava = true;
    }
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
        maxPlayers: getMaxPlayersForRoom(r),
        mode: r.mode,
      }));
    res.json({ rooms: activeRooms, totalOnlinePlayers: getTotalPlayersOnline() });
  });

  app.get('/api/admin/status', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    res.json({
      configured: isAdminConfigured(),
      authenticated: verifyAdminToken(token),
      envLocked: Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length >= 4),
    });
  });

  app.post('/api/admin/claim', (req, res) => {
    if (isAdminConfigured()) {
      res.status(409).json({ error: 'Admin passcode already claimed. Sign in instead.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 4 || passcode.length > 64) {
      res.status(400).json({ error: 'Passcode must be 4–64 characters.' });
      return;
    }
    persistedAdminHash = hashPasscode(passcode);
    try {
      fs.writeFileSync(ADMIN_HASH_FILE, JSON.stringify(persistedAdminHash), { mode: 0o600 });
    } catch {
      // Ephemeral filesystem fallback keeps hash in memory
    }
    const token = createAdminToken();
    res.json({ ok: true, token });
  });

  app.post('/api/admin/login', (req, res) => {
    if (!isAdminConfigured()) {
      res.status(400).json({ error: 'Admin passcode not set yet. Claim it first.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!verifyAdminPasscode(passcode)) {
      res.status(401).json({ error: 'Invalid Admin passcode.' });
      return;
    }
    const token = createAdminToken();
    res.json({ ok: true, token });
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
        const isAdmin = verifyAdminToken(msg.adminToken);
        const shirt = sanitizeShirt(msg.shirt);
        const badge: StarBadge = isAdmin && msg.badge === 'admin' ? 'admin' : null;

        const room = getOrCreateRoom(roomId);
        const roomMax = getMaxPlayersForRoom(room);
        if (!room.players.has(playerId) && room.players.size >= roomMax) {
          sendJson(socket, {
            type: 'room:error',
            message: `Room ${room.id} is full (${roomMax}/${roomMax} Stars max)`,
          });
          return;
        }

        if (socketRef.room && socketRef.room.id !== roomId) {
          leaveCurrentRoom(socketRef);
        }

        let player = room.players.get(playerId);
        if (!player) {
          const spawnPos =
            room.mode === 'shadow_hunt'
              ? { x: 0, y: 1.4, z: 83.0 }
              : { x: 0, y: 10.4, z: 56.5 };
          player = {
            id: playerId,
            name,
            colorHex,
            pos: spawnPos,
            yaw: 0,
            leftHand: { x: spawnPos.x - 0.36, y: spawnPos.y - 0.26, z: spawnPos.z - 0.48 },
            rightHand: { x: spawnPos.x + 0.36, y: spawnPos.y - 0.26, z: spawnPos.z - 0.48 },
            rightHandDir: { x: 0, y: 0, z: -1 },
            flashlightOn: false,
            isLava: false,
            tagsCount: 0,
            micEnabled: false,
            speaking: false,
            loudness: 0,
            shirt,
            badge,
            isAdmin,
            tagCooldownUntil: now + 1000,
            lastHeartbeat: now,
            lastPoseTime: now,
            speed: 0,
            socket,
          };
          room.players.set(playerId, player);
          socketRef.room = room;

          if (room.mode === 'tag') {
            const activeBots = getActiveBots(room);
            const anyLava =
              Array.from(room.players.values()).some((p) => p.isLava) ||
              activeBots.some((b) => b.isLava);
            if (!anyLava) {
              if (activeBots.length > 0 && room.players.size === 1) {
                activeBots[0].isLava = true;
              } else {
                player.isLava = true;
              }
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
          player.shirt = shirt;
          player.isAdmin = isAdmin || player.isAdmin;
          player.badge = player.isAdmin && msg.badge === 'admin' ? 'admin' : player.badge;
          player.lastHeartbeat = now;
        }

        sendJson(socket, {
          type: 'room:welcome',
          playerId,
          roomId: room.id,
          maxPlayers: roomMax,
          totalOnlinePlayers: getTotalPlayersOnline(),
          mode: room.mode,
          roundStatus: room.roundStatus,
          roundTimeLeft: room.mode === 'tag' ? Math.max(0, (room.roundEndsAt - now) / 1000) : 0,
          roundWinners: room.roundWinners,
          players: Array.from(room.players.values()).map(serializePlayer),
          bots: getActiveBots(room).map(serializeBot),
          monster: serializeMonster(room),
        });
        return;
      }

      const room = socketRef.room;
      if (!room) return;
      const player = room.players.get(playerId);
      if (!player) return;
      player.lastHeartbeat = now;

      if (msg.type === 'admin:auth') {
        if (verifyAdminToken(msg.token)) {
          player.isAdmin = true;
          sendJson(socket, { type: 'admin:verified', isAdmin: true });
        } else {
          sendJson(socket, { type: 'room:error', message: 'Admin token expired or invalid' });
        }
        return;
      }

      if (msg.type === 'pose') {
        const maxRad = room.mode === 'shadow_hunt' ? 108.0 : 70.0;
        const nextPos = clampVec3(msg.pos, player.pos, maxRad);
        const dtPose = Math.max(0.02, (now - player.lastPoseTime) / 1000);
        const instSpeed = Math.min(14.5, Math.hypot(nextPos.x - player.pos.x, nextPos.z - player.pos.z) / dtPose);
        player.speed = player.speed * 0.72 + instSpeed * 0.28;
        player.lastPoseTime = now;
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
        if (msg.rightHandDir !== undefined) {
          player.rightHandDir = clampUnitVec3(msg.rightHandDir, player.rightHandDir);
        }
        if (msg.flashlightOn !== undefined) {
          player.flashlightOn = Boolean(msg.flashlightOn);
        }
        return;
      }

      if (msg.type === 'player:meta') {
        if (msg.name !== undefined) player.name = sanitizeName(msg.name);
        if (msg.colorHex !== undefined) player.colorHex = sanitizeColor(msg.colorHex);
        return;
      }

      if (msg.type === 'player:cosmetics') {
        if (msg.shirt !== undefined) {
          player.shirt = sanitizeShirt(msg.shirt);
        }
        if (msg.badge !== undefined) {
          if (msg.badge === 'admin') {
            if (!player.isAdmin) {
              sendJson(socket, {
                type: 'room:error',
                message: 'AdMiN badge requires Admin unlock first.',
              });
              return;
            }
            player.badge = 'admin';
          } else {
            player.badge = null;
          }
        }
        return;
      }

      if (msg.type === 'voice:state') {
        player.micEnabled = Boolean(msg.micEnabled);
        player.speaking = player.micEnabled && Boolean(msg.speaking);
        if (typeof msg.loudness === 'number' && Number.isFinite(msg.loudness)) {
          player.loudness = Math.max(0, Math.min(1, msg.loudness));
        } else {
          player.loudness = player.speaking ? 0.5 : 0;
        }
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
        const nextMode = msg.mode === 'infection' ? 'tag' : msg.mode;
        if (nextMode !== 'tag' && nextMode !== 'shadow_hunt') return;
        startModeRound(room, nextMode, now);
        broadcastToRoom(room, {
          type: 'room:mode',
          mode: room.mode,
          totalOnlinePlayers: getTotalPlayersOnline(),
          roundStatus: room.roundStatus,
          roundTimeLeft: room.mode === 'tag' ? ROUND_DURATION_MS / 1000 : 0,
          bots: getActiveBots(room).map(serializeBot),
          monster: serializeMonster(room),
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

  // Authoritative 20Hz Loop: Infection (humans + dynamic AI replacement) & Shadow Hunt (real humans only!)
  const tagDistSq = 1.42 * 1.42;
  const monsterCatchDistSq = 1.68 * 1.68;
  setInterval(() => {
    const now = Date.now();
    const dt = TICK_MS / 1000;

    for (const room of rooms.values()) {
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
      const activeBots = getActiveBots(room);

      if (room.mode === 'tag') {
        if (room.roundStatus === 'active') {
          // Ensure at least 1 Lava Star exists across humans + active bots
          const lavaTotal =
            players.filter((p) => p.isLava).length + activeBots.filter((b) => b.isLava).length;
          if (lavaTotal === 0) {
            if (activeBots.length > 0) {
              activeBots[0].isLava = true;
            } else {
              players[0].isLava = true;
            }
          }

          // AI runs at 1.25x (+0.25x faster than) player speed!
          let playerMaxSpeed = 6.8;
          for (const p of players) {
            if (p.speed > playerMaxSpeed) playerMaxSpeed = p.speed;
          }
          const playerRefSpeed = Math.max(6.8, Math.min(11.5, playerMaxSpeed));
          const aiTagSpeed = playerRefSpeed * 1.25;

          for (let i = 0; i < activeBots.length; i++) {
            const bot = activeBots[i];
            let goalPos: Vec3 | null = null;
            let flee = false;

            if (bot.isLava) {
              let bestD = Infinity;
              for (const p of players) {
                if (p.isLava) continue;
                const d = distSq(bot.pos, p.pos);
                if (d < bestD) {
                  bestD = d;
                  goalPos = p.pos;
                }
              }
              for (let j = 0; j < activeBots.length; j++) {
                if (i === j || activeBots[j].isLava) continue;
                const d = distSq(bot.pos, activeBots[j].pos);
                if (d < bestD) {
                  bestD = d;
                  goalPos = activeBots[j].pos;
                }
              }
            } else {
              let threat: Vec3 | null = null;
              let bestD = Infinity;
              for (const p of players) {
                if (!p.isLava) continue;
                const d = distSq(bot.pos, p.pos);
                if (d < bestD) {
                  bestD = d;
                  threat = p.pos;
                }
              }
              for (let j = 0; j < activeBots.length; j++) {
                if (i === j || !activeBots[j].isLava) continue;
                const d = distSq(bot.pos, activeBots[j].pos);
                if (d < bestD) {
                  bestD = d;
                  threat = activeBots[j].pos;
                }
              }
              if (threat && bestD < 256) {
                flee = true;
                goalPos = {
                  x: bot.pos.x + (bot.pos.x - threat.x),
                  y: bot.pos.y,
                  z: bot.pos.z + (bot.pos.z - threat.z),
                };
              } else {
                const perch = TAG_PERCHES[bot.perchIndex % TAG_PERCHES.length];
                if (distSq(bot.pos, perch) < 9.0) {
                  bot.perchIndex = (bot.perchIndex + 1 + i) % TAG_PERCHES.length;
                }
                goalPos = TAG_PERCHES[bot.perchIndex % TAG_PERCHES.length];
              }
            }

            if (goalPos) {
              let dx = goalPos.x - bot.pos.x;
              let dz = goalPos.z - bot.pos.z;
              if (Math.hypot(bot.pos.x, bot.pos.z) > 54) {
                dx -= bot.pos.x * 0.25;
                dz -= bot.pos.z * 0.25;
              }
              const len = Math.hypot(dx, dz);
              if (len > 0.1) {
                bot.yaw = Math.atan2(-dx, -dz);
                const spd = bot.isLava ? aiTagSpeed : flee ? aiTagSpeed * 0.96 : aiTagSpeed * 0.86;
                bot.vel.x = (dx / len) * spd;
                bot.vel.z = (dz / len) * spd;
              }
            }

            bot.vel.y -= 15.2 * dt;
            bot.hopTimer -= dt;
            const gh = sakuraGroundHeight(bot.pos.x, bot.pos.z) + 0.42;
            if (bot.pos.y <= gh + 0.12 && bot.hopTimer <= 0) {
              bot.vel.y = 4.9 + (i % 2) * 0.6;
              bot.hopTimer = 0.36;
            }
            bot.pos.x += bot.vel.x * dt;
            bot.pos.y += bot.vel.y * dt;
            bot.pos.z += bot.vel.z * dt;
            if (bot.pos.y < gh) {
              bot.pos.y = gh;
              bot.vel.y = 0;
            }
            const r = Math.hypot(bot.pos.x, bot.pos.z);
            if (r > 60) {
              bot.pos.x *= 60 / r;
              bot.pos.z *= 60 / r;
            }
          }

          // Human -> Human & Human <-> Bot & Bot -> Bot Tagging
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

            for (const targetBot of activeBots) {
              if (targetBot.isLava || now < targetBot.tagCooldownUntil) continue;
              const hit =
                distSq(attacker.pos, targetBot.pos) < tagDistSq ||
                distSq(attacker.leftHand, targetBot.pos) < tagDistSq ||
                distSq(attacker.rightHand, targetBot.pos) < tagDistSq;
              if (hit) {
                targetBot.isLava = true;
                targetBot.tagCooldownUntil = now + 1000;
                attacker.tagsCount += 1;
                broadcastToRoom(room, {
                  type: 'player:tagged',
                  attackerId: attacker.id,
                  attackerName: attacker.name,
                  targetId: targetBot.id,
                  targetName: targetBot.name,
                });
              }
            }
          }

          for (let i = 0; i < activeBots.length; i++) {
            const botAttacker = activeBots[i];
            if (!botAttacker.isLava || now < botAttacker.tagCooldownUntil) continue;
            for (const target of players) {
              if (target.isLava || now < target.tagCooldownUntil) continue;
              if (distSq(botAttacker.pos, target.pos) < tagDistSq) {
                target.isLava = true;
                target.tagCooldownUntil = now + 1000;
                broadcastToRoom(room, {
                  type: 'player:tagged',
                  attackerId: botAttacker.id,
                  attackerName: botAttacker.name,
                  targetId: target.id,
                  targetName: target.name,
                });
              }
            }
            for (let j = 0; j < activeBots.length; j++) {
              if (i === j) continue;
              const targetBot = activeBots[j];
              if (targetBot.isLava || now < targetBot.tagCooldownUntil) continue;
              if (distSq(botAttacker.pos, targetBot.pos) < tagDistSq) {
                targetBot.isLava = true;
                targetBot.tagCooldownUntil = now + 1000;
              }
            }
          }

          const survivingHumans = players.filter((p) => !p.isLava);
          const survivingBots = activeBots.filter((b) => !b.isLava);
          const survivors = survivingHumans.length + survivingBots.length;
          if (survivors === 0) {
            room.roundStatus = 'lava_win';
            room.roundWinners = [];
            room.roundResetAt = now + ROUND_RESET_DELAY_MS;
          } else if (now >= room.roundEndsAt) {
            room.roundStatus = 'survivors_win';
            room.roundWinners =
              survivingHumans.length > 0
                ? survivingHumans.map((p) => p.name)
                : survivingBots.map((b) => b.name);
            room.roundResetAt = now + ROUND_RESET_DELAY_MS;
          }
        } else if (now >= room.roundResetAt) {
          startModeRound(room, 'tag', now);
          broadcastToRoom(room, {
            type: 'room:round_reset',
            mode: room.mode,
            roundStatus: room.roundStatus,
            roundTimeLeft: ROUND_DURATION_MS / 1000,
          });
        }
      } else if (room.mode === 'shadow_hunt') {
        // Real Humans ONLY (no Star AI bots!), NO timer — endless survival until all caught!
        if (room.roundStatus === 'active') {
          const m = room.monster;
          let loudestPlayer: ServerPlayer | null = null;
          let loudestScore = 0.42;

          for (const p of players) {
            if (p.isLava) continue;
            const inSafeAirlock = Math.abs(p.pos.x) < 7.0 && p.pos.z > 76.0;
            if (inSafeAirlock) continue;

            const hiddenInDarkRoom =
              isInHidingRoom(p.pos) && !p.flashlightOn && p.loudness < 0.34;
            const dSq = distSq(m.pos, p.pos);
            // If hidden quietly inside a room with flashlight OFF, monster won't sense you unless practically touching you!
            const closenessNoise = hiddenInDarkRoom
              ? dSq < 6.5
                ? 0.65
                : 0
              : dSq < 49
                ? 0.65
                : p.flashlightOn && dSq < 196
                  ? 0.55
                  : 0;
            const noise = Math.max(p.loudness, closenessNoise);
            if (noise > loudestScore) {
              loudestScore = noise;
              loudestPlayer = p;
            }
          }

          if (loudestPlayer) {
            m.alerted = true;
            m.targetId = loudestPlayer.id;
            m.targetName = loudestPlayer.name;
            m.alertTimerMs = 5200;
          } else if (m.alertTimerMs > 0) {
            m.alertTimerMs = Math.max(0, m.alertTimerMs - TICK_MS);
            if (m.alertTimerMs <= 0) {
              m.alerted = false;
              m.targetId = null;
              m.targetName = null;
            }
          }

          let goalPos: Vec3;
          let moveSpeed = 4.6;
          const targetPlayer = m.targetId ? room.players.get(m.targetId) : null;
          if (m.alerted && targetPlayer && !targetPlayer.isLava) {
            goalPos = nextHallwayStep(m.pos, targetPlayer.pos);
            moveSpeed = Math.max(9.8, Math.min(13.5, Math.max(7.6, targetPlayer.speed) * 1.25));
          } else {
            const patrolTarget = HALLWAY_NODES[m.patrolNode % HALLWAY_NODES.length];
            if (distSq(m.pos, patrolTarget) < 3.0) {
              const adj = HALLWAY_EDGES[m.patrolNode % HALLWAY_NODES.length];
              m.patrolNode = adj[Math.floor(Math.random() * adj.length)];
            }
            goalPos = HALLWAY_NODES[m.patrolNode % HALLWAY_NODES.length];
          }

          const dx = goalPos.x - m.pos.x;
          const dz = goalPos.z - m.pos.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.2) {
            const step = Math.min(dist, moveSpeed * dt);
            m.pos.x += (dx / dist) * step;
            m.pos.y = 1.5;
            m.pos.z += (dz / dist) * step;
            m.yaw = Math.atan2(-dx, -dz);
          }

          if (now >= m.attackCooldownUntil) {
            for (const p of players) {
              if (p.isLava) continue;
              const inSafeAirlock = Math.abs(p.pos.x) < 7.0 && p.pos.z > 76.0;
              if (inSafeAirlock) continue;
              if (distSq(m.pos, p.pos) < monsterCatchDistSq) {
                p.isLava = true;
                m.attackCooldownUntil = now + 1000;
                broadcastToRoom(room, {
                  type: 'player:tagged',
                  attackerId: 'shadow_hunter',
                  attackerName: 'Shadow Stalker',
                  targetId: p.id,
                  targetName: p.name,
                });
                break;
              }
            }
          }

          const survivors = players.filter((p) => !p.isLava).length;
          if (survivors === 0) {
            room.roundStatus = 'lava_win';
            room.roundWinners = [];
            room.roundResetAt = now + ROUND_RESET_DELAY_MS;
          }
        } else if (now >= room.roundResetAt) {
          startModeRound(room, 'shadow_hunt', now);
          broadcastToRoom(room, {
            type: 'room:round_reset',
            mode: room.mode,
            roundStatus: room.roundStatus,
            roundTimeLeft: 0,
          });
        }
      }

      broadcastToRoom(room, {
        type: 'room:state',
        mode: room.mode,
        maxPlayers: getMaxPlayersForRoom(room),
        totalOnlinePlayers: getTotalPlayersOnline(),
        roundStatus: room.roundStatus,
        roundTimeLeft: room.mode === 'tag' ? Math.max(0, (room.roundEndsAt - now) / 1000) : 0,
        roundWinners: room.roundWinners,
        players: players.map(serializePlayer),
        bots: activeBots.map(serializeBot),
        monster: serializeMonster(room),
      });
    }
  }, TICK_MS);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`StarBraker server listening on port ${PORT}`);
  });
}

void main();
