import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';

// `npm start` passes --production so the built game in /dist is served even if the host forgot to set NODE_ENV
if (process.argv.includes('--production')) {
  process.env.NODE_ENV = 'production';
}

type GameMode = 'tag' | 'comp_tag' | 'shadow_hunt';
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
  nameLocked: boolean;
  colorHex: number;
  pos: Vec3;
  yaw: number;
  headPitch: number;
  headRoll: number;
  leftHand: Vec3;
  rightHand: Vec3;
  rightHandDir: Vec3;
  flashlightOn: boolean;
  isLava: boolean;
  caught: boolean;
  tagsCount: number;
  micEnabled: boolean;
  speaking: boolean;
  loudness: number;
  shirt: StarShirt;
  badge: StarBadge;
  betaBadge: boolean;
  isAdmin: boolean;
  isBetaUnlocked: boolean;
  tagCooldownUntil: number;
  lastHeartbeat: number;
  lastPoseTime: number;
  speed: number;
  vel: Vec3;
  clientId?: string;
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
  lastProgressPos: Vec3;
  stuckTicks: number;
  /** the star an IT bot is currently chasing (kept unless someone clearly closer appears) */
  targetId: string | null;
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
  lastProgressPos: Vec3;
  stuckTicks: number;
}

interface AiMemory {
  perchHeat: number[];
  roomHeat: number[];
  roomSweepCooldownUntil: number[];
  jukeBias: number;
}

interface GameRoom {
  id: string;
  mode: GameMode;
  roundStatus: RoundStatus;
  roundEndsAt: number;
  roundResetAt: number;
  /** seconds that were left when the round ended (the clock freezes there instead of running on) */
  roundFrozenLeftSec: number;
  roundWinners: string[];
  players: Map<string, ServerPlayer>;
  bots: ServerBot[];
  monster: ServerMonster;
  aiMemory: AiMemory;
  reports: Map<string, Set<string>>;
  bannedNames: Set<string>;
}

interface StoredAdminHash {
  salt: string;
  hash: string;
}

const PORT = Number(process.env.PORT || 3000);
const ROUND_DURATION_MS = 150_000; // 2:30 for Tag & Comp Tag
const SHADOW_HUNT_ROUND_DURATION_MS = 180_000; // 3:00 for Shadow Hunt
const ROUND_RESET_DELAY_MS = 5_000;
const ROUND_START_GRACE_MS = 3_000; // head start: nobody can be tagged (or tag) for the first seconds of a round
const TICK_MS = 50; // 20 Hz server tick
const MAX_TAG_PLAYERS = 10;
const MAX_SHADOW_HUNT_PLAYERS = 10;
const TARGET_TAG_TOTAL = 10; // 1 human + 9 AI = 10 max -> each joining human replaces 1 AI until 10 humans!
const MAX_NAME_LEN = 20;
const RESERVED_DEV_NAMES = new Set(['dat1dudeykvr', 'lake', 'indigo', 'xander']);
const ADMIN_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const NAME_UNLOCK_TOKEN_TTL_MS = 10 * 60 * 1000;
const ADMIN_HASH_FILE = path.resolve('.starbraker-admin.json');
const BETA_HASH_FILE = path.resolve('.starbraker-beta.json');

function getRoundDurationMs(mode: GameMode): number {
  return mode === 'shadow_hunt' ? SHADOW_HUNT_ROUND_DURATION_MS : ROUND_DURATION_MS;
}

function getMaxPlayersForRoom(room: GameRoom): number {
  return room.mode === 'shadow_hunt' ? MAX_SHADOW_HUNT_PLAYERS : MAX_TAG_PLAYERS;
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
    // Add corner/quadrant bypass nodes inside each hiding room so Stalker smoothly skirts central partitions!
    const qNW = addGraphNode(room.cx - 8.2, room.cz - 6.0);
    const qNE = addGraphNode(room.cx + 8.2, room.cz - 6.0);
    const qSW = addGraphNode(room.cx - 8.2, room.cz + 6.0);
    const qSE = addGraphNode(room.cx + 8.2, room.cz + 6.0);
    linkGraphNodes(qNW, qNE);
    linkGraphNodes(qSW, qSE);
    linkGraphNodes(qNW, qSW);
    linkGraphNodes(qNE, qSE);
    linkGraphNodes(roomIdx, qNW);
    linkGraphNodes(roomIdx, qSW);

    for (const d of room.doors) {
      const doorIdx = addGraphNode(d.x, d.z);
      linkGraphNodes(roomIdx, doorIdx);
      if (d.x < room.cx) {
        linkGraphNodes(doorIdx, qNW);
        linkGraphNodes(doorIdx, qSW);
      } else if (d.x > room.cx) {
        linkGraphNodes(doorIdx, qNE);
        linkGraphNodes(doorIdx, qSE);
      }
      if (d.z < room.cz) {
        linkGraphNodes(doorIdx, qNW);
        linkGraphNodes(doorIdx, qNE);
      } else if (d.z > room.cz) {
        linkGraphNodes(doorIdx, qSW);
        linkGraphNodes(doorIdx, qSE);
      }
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
const betaSessions = new Map<string, number>();
const nameUnlockSessions = new Map<string, number>();
const socketRefs = new WeakMap<WebSocket, { room: GameRoom | null; playerId: string }>();
const socketAlive = new WeakMap<WebSocket, boolean>();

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

let persistedBetaHash: StoredAdminHash | null = null;
try {
  if (fs.existsSync(BETA_HASH_FILE)) {
    const raw = JSON.parse(fs.readFileSync(BETA_HASH_FILE, 'utf8')) as Partial<StoredAdminHash>;
    if (typeof raw.salt === 'string' && typeof raw.hash === 'string') {
      persistedBetaHash = { salt: raw.salt, hash: raw.hash };
    }
  }
} catch {
  persistedBetaHash = null;
}

interface BoxObstacle {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

interface CylObstacle {
  x: number;
  z: number;
  minY: number;
  maxY: number;
  radiusBottom: number;
  radiusTop: number;
}

interface ShadowAabb {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const SHADOW_WALL_AABBS: ShadowAabb[] = (() => {
  const walls: ShadowAabb[] = [];
  const pushRect = (cx: number, cz: number, w: number, d: number) => {
    walls.push({ minX: cx - w * 0.5, maxX: cx + w * 0.5, minZ: cz - d * 0.5, maxZ: cz + d * 0.5 });
  };

  // Perimeter walls
  pushRect(0, -63.1, 128.0, 1.0);
  pushRect(-63.1, 0, 1.0, 128.0);
  pushRect(63.1, 0, 1.0, 128.0);
  pushRect(-32.85, 63.1, 60.5, 1.0);
  pushRect(32.85, 63.1, 60.5, 1.0);
  pushRect(-3.0, 69.5, 0.8, 13.0);
  pushRect(3.0, 69.5, 0.8, 13.0);

  const colCenters = [-45, -15, 15, 45];
  const rowCenters = [40, 0, -40];
  const blockW = 24.8;
  const blockD = 34.8;
  const wallT = 0.7;
  const doorW = 4.6;
  const hidingCfg = new Map<string, { w: boolean; e: boolean; s: boolean; n: boolean }>([
    ['0,0', { w: true, e: false, s: true, n: false }],
    ['2,0', { w: true, e: false, s: true, n: false }],
    ['1,1', { w: false, e: true, s: false, n: true }],
    ['3,1', { w: true, e: false, s: false, n: true }],
    ['0,2', { w: false, e: true, s: true, n: false }],
    ['2,2', { w: true, e: false, s: true, n: false }],
  ]);

  for (let r = 0; r < rowCenters.length; r++) {
    for (let c = 0; c < colCenters.length; c++) {
      const cx = colCenters[c];
      const cz = rowCenters[r];
      const cfg = hidingCfg.get(`${c},${r}`);
      if (!cfg) {
        pushRect(cx, cz, blockW, blockD);
        continue;
      }
      const hw = blockW * 0.5;
      const hd = blockD * 0.5;
      const segD = (blockD - doorW) * 0.5;
      const segW = (blockW - doorW) * 0.5;

      if (cfg.w) {
        pushRect(cx - hw + wallT * 0.5, cz - (doorW * 0.5 + segD * 0.5), wallT, segD);
        pushRect(cx - hw + wallT * 0.5, cz + (doorW * 0.5 + segD * 0.5), wallT, segD);
      } else {
        pushRect(cx - hw + wallT * 0.5, cz, wallT, blockD);
      }
      if (cfg.e) {
        pushRect(cx + hw - wallT * 0.5, cz - (doorW * 0.5 + segD * 0.5), wallT, segD);
        pushRect(cx + hw - wallT * 0.5, cz + (doorW * 0.5 + segD * 0.5), wallT, segD);
      } else {
        pushRect(cx + hw - wallT * 0.5, cz, wallT, blockD);
      }
      if (cfg.n) {
        pushRect(cx - (doorW * 0.5 + segW * 0.5), cz - hd + wallT * 0.5, segW, wallT);
        pushRect(cx + (doorW * 0.5 + segW * 0.5), cz - hd + wallT * 0.5, segW, wallT);
      } else {
        pushRect(cx, cz - hd + wallT * 0.5, blockW, wallT);
      }
      if (cfg.s) {
        pushRect(cx - (doorW * 0.5 + segW * 0.5), cz + hd - wallT * 0.5, segW, wallT);
        pushRect(cx + (doorW * 0.5 + segW * 0.5), cz + hd - wallT * 0.5, segW, wallT);
      } else {
        pushRect(cx, cz + hd - wallT * 0.5, blockW, wallT);
      }

      // Interior room lockers, crates, partitions & support pillars
      pushRect(cx - 6.5, cz - 10.2, 4.8, 1.4);
      pushRect(cx + 6.5, cz + 10.2, 4.8, 1.4);
      pushRect(cx - 7.5, cz + 8.5, 2.4, 2.4);
      pushRect(cx + 7.2, cz - 8.5, 2.2, 2.2);
      pushRect(cx - 1.5, cz + 3.5, 5.2, 0.8);
      pushRect(cx + 3.5, cz - 1.5, 0.8, 5.2);
      pushRect(cx - 4.2, cz - 2.5, 1.5, 1.5);
      pushRect(cx + 4.2, cz + 2.5, 1.5, 1.5);
    }
  }
  return walls;
})();

const TAG_OBSTACLE_BOXES: BoxObstacle[] = (() => {
  const boxes: BoxObstacle[] = [];
  const pushBox = (cx: number, cy: number, cz: number, w: number, h: number, d: number) => {
    boxes.push({
      minX: cx - w * 0.5,
      maxX: cx + w * 0.5,
      minY: cy - h * 0.5,
      maxY: cy + h * 0.5,
      minZ: cz - d * 0.5,
      maxZ: cz + d * 0.5,
    });
  };
  // Start Hub Stump deck & perimeter walls
  pushBox(0, 9.0, 56.5, 12.0, 0.7, 11.0);
  pushBox(-5.7, 11.3, 56.5, 0.75, 4.6, 11.0);
  pushBox(5.7, 11.3, 56.5, 0.75, 4.6, 11.0);
  pushBox(0, 11.3, 61.8, 12.0, 4.6, 0.75);
  pushBox(-4.4, 11.3, 51.3, 2.6, 4.6, 0.7);
  pushBox(4.4, 11.3, 51.3, 2.6, 4.6, 0.7);
  // Moderation House near Start Hub (-12.5, ground, 44.5)
  pushBox(-12.5, 3.2, 44.5, 6.4, 5.4, 5.6);
  // Pagoda plinth + cores
  pushBox(26.0, 4.9, -25.0, 10.8, 1.0, 10.8);
  pushBox(26.0, 7.5, -25.0, 4.8, 4.0, 4.8);
  // Shinto Tea House core
  pushBox(-22.0, 3.0, -2.0, 6.8, 4.2, 6.2);
  // Widened Pinch Chimney walls (spaced clearly)
  pushBox(-34.2, 6.5, 16.0, 0.8, 13.2, 7.6);
  pushBox(-29.6, 6.5, 16.0, 0.8, 13.2, 7.6);
  // Boulders
  pushBox(-18.0, 1.1, 21.0, 3.2, 2.4, 3.2);
  pushBox(18.0, 1.0, 4.0, 2.8, 2.2, 2.8);
  return boxes;
})();

const TAG_OBSTACLE_CYLS: CylObstacle[] = [
  // Giant Sakura Tree trunk
  { x: -6.0, z: -14.0, minY: -0.5, maxY: 19.0, radiusBottom: 3.0, radiusTop: 1.75 },
  // Start Hub Stump solid trunk
  { x: 0.0, z: 56.5, minY: -1.0, maxY: 9.0, radiusBottom: 6.4, radiusTop: 5.8 },
  // Satellite Sakura Trees
  { x: -34.0, z: -28.0, minY: -0.5, maxY: 15.0, radiusBottom: 1.45, radiusTop: 0.8 },
  { x: 2.0, z: -42.0, minY: -0.5, maxY: 16.0, radiusBottom: 1.45, radiusTop: 0.8 },
  { x: 40.0, z: -32.0, minY: -0.5, maxY: 14.0, radiusBottom: 1.45, radiusTop: 0.8 },
  { x: 24.0, z: 34.0, minY: -0.5, maxY: 13.0, radiusBottom: 1.45, radiusTop: 0.8 },
  { x: -24.0, z: 35.0, minY: -0.5, maxY: 13.0, radiusBottom: 1.45, radiusTop: 0.8 },
  { x: -46.0, z: -4.0, minY: -0.5, maxY: 14.0, radiusBottom: 1.45, radiusTop: 0.8 },
  { x: 44.0, z: 18.0, minY: -0.5, maxY: 13.5, radiusBottom: 1.45, radiusTop: 0.8 },
];

function segmentIntersectsRectXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  rect: ShadowAabb,
  pad: number,
): boolean {
  const minX = rect.minX - pad;
  const maxX = rect.maxX + pad;
  const minZ = rect.minZ - pad;
  const maxZ = rect.maxZ + pad;
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-8) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  if (
    clip(-dx, ax - minX) &&
    clip(dx, maxX - ax) &&
    clip(-dz, az - minZ) &&
    clip(dz, maxZ - az)
  ) {
    return t0 <= t1;
  }
  return false;
}

function segmentBlockedByShadowWall(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  pad = 0.42,
): boolean {
  for (let i = 0; i < SHADOW_WALL_AABBS.length; i++) {
    if (segmentIntersectsRectXZ(ax, az, bx, bz, SHADOW_WALL_AABBS[i], pad)) {
      return true;
    }
  }
  return false;
}

function resolveCircleAgainstShadowWalls(pos: Vec3, radius: number): boolean {
  let hitAny = false;
  const rSq = radius * radius;
  for (let iter = 0; iter < 2; iter++) {
    for (let i = 0; i < SHADOW_WALL_AABBS.length; i++) {
      const b = SHADOW_WALL_AABBS[i];
      const cx = Math.max(b.minX, Math.min(b.maxX, pos.x));
      const cz = Math.max(b.minZ, Math.min(b.maxZ, pos.z));
      const dx = pos.x - cx;
      const dz = pos.z - cz;
      const dSq = dx * dx + dz * dz;
      if (dSq < rSq) {
        hitAny = true;
        if (dSq > 1e-8) {
          const dist = Math.sqrt(dSq);
          const pen = radius - dist;
          pos.x += (dx / dist) * pen;
          pos.z += (dz / dist) * pen;
        } else {
          const dLeft = Math.abs(pos.x - b.minX);
          const dRight = Math.abs(b.maxX - pos.x);
          const dTop = Math.abs(pos.z - b.minZ);
          const dBot = Math.abs(b.maxZ - pos.z);
          const m = Math.min(dLeft, dRight, dTop, dBot);
          if (m === dLeft) pos.x = b.minX - radius;
          else if (m === dRight) pos.x = b.maxX + radius;
          else if (m === dTop) pos.z = b.minZ - radius;
          else pos.z = b.maxZ + radius;
        }
      }
    }
  }
  return hitAny;
}

function resolveBotTagObstacles(
  bot: ServerBot,
  radius: number,
): { hitWall: boolean; nx: number; nz: number; ceiling: BoxObstacle | null } {
  let ceiling: BoxObstacle | null = null;
  let hitWall = false;
  let lastNx = 0;
  let lastNz = 0;
  const rSq = radius * radius;

  for (const b of TAG_OBSTACLE_BOXES) {
    const cx = Math.max(b.minX, Math.min(b.maxX, bot.pos.x));
    const cy = Math.max(b.minY, Math.min(b.maxY, bot.pos.y));
    const cz = Math.max(b.minZ, Math.min(b.maxZ, bot.pos.z));
    const dx = bot.pos.x - cx;
    const dy = bot.pos.y - cy;
    const dz = bot.pos.z - cz;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < rSq) {
      if (dSq > 1e-8) {
        const dist = Math.sqrt(dSq);
        const pen = radius - dist;
        const nx = dx / dist;
        const ny = dy / dist;
        const nz = dz / dist;
        bot.pos.x += nx * pen;
        bot.pos.y += ny * pen;
        bot.pos.z += nz * pen;
        const vn = bot.vel.x * nx + bot.vel.y * ny + bot.vel.z * nz;
        if (vn < 0) {
          bot.vel.x -= nx * vn;
          bot.vel.y -= ny * vn;
          bot.vel.z -= nz * vn;
        }
        if (Math.abs(ny) < 0.55) {
          hitWall = true;
          lastNx = nx;
          lastNz = nz;
        } else if (ny < 0) {
          ceiling = b;
        }
      } else {
        bot.pos.y = b.maxY + radius;
        bot.vel.y = Math.max(0, bot.vel.y);
      }
    }
  }

  for (const c of TAG_OBSTACLE_CYLS) {
    if (bot.pos.y + radius < c.minY || bot.pos.y - radius > c.maxY) continue;
    const clampedY = Math.max(c.minY, Math.min(c.maxY, bot.pos.y));
    const t = c.maxY > c.minY ? (clampedY - c.minY) / (c.maxY - c.minY) : 0;
    const cylR = c.radiusBottom + (c.radiusTop - c.radiusBottom) * t;
    const dx = bot.pos.x - c.x;
    const dz = bot.pos.z - c.z;
    const dist = Math.hypot(dx, dz);
    const minDist = cylR + radius;
    if (dist < minDist) {
      const nx = dist > 1e-5 ? dx / dist : 1;
      const nz = dist > 1e-5 ? dz / dist : 0;
      const pen = minDist - dist;
      bot.pos.x += nx * pen;
      bot.pos.z += nz * pen;
      const vn = bot.vel.x * nx + bot.vel.z * nz;
      if (vn < 0) {
        bot.vel.x -= nx * vn;
        bot.vel.z -= nz * vn;
      }
      hitWall = true;
      lastNx = nx;
      lastNz = nz;
    }
  }

  return { hitWall, nx: lastNx, nz: lastNz, ceiling };
}

/** True if a bot-sized body at (x, z) around height y would be inside a solid. */
function blockedAtXZ(x: number, y: number, z: number, radius: number): boolean {
  for (const b of TAG_OBSTACLE_BOXES) {
    if (y + 1.0 < b.minY || y - 1.0 > b.maxY) continue;
    if (x > b.minX - radius && x < b.maxX + radius && z > b.minZ - radius && z < b.maxZ + radius) {
      return true;
    }
  }
  for (const c of TAG_OBSTACLE_CYLS) {
    if (y + 1.0 < c.minY || y - 1.0 > c.maxY) continue;
    const r = Math.max(c.radiusBottom, c.radiusTop) + radius;
    if ((x - c.x) * (x - c.x) + (z - c.z) * (z - c.z) < r * r) return true;
  }
  return false;
}

/**
 * Where should a runner bot head? Looks in 16 directions and picks the one that gets furthest from every
 * nearby IT star without running into the map rim or a solid. (Before, they ran in a straight line directly
 * away, straight into walls and the edge of the map.)
 */
function pickFleePoint(bot: ServerBot, hunters: Vec3[]): Vec3 {
  const DIRECTIONS = 16;
  const LOOK = 11;
  const speed = Math.hypot(bot.vel.x, bot.vel.z);
  const headX = speed > 1 ? bot.vel.x / speed : 0;
  const headZ = speed > 1 ? bot.vel.z / speed : 0;
  let bestScore = -Infinity;
  let best: Vec3 = { ...bot.pos };

  for (let k = 0; k < DIRECTIONS; k++) {
    const angle = (k / DIRECTIONS) * Math.PI * 2;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    const px = bot.pos.x + dx * LOOK;
    const pz = bot.pos.z + dz * LOOK;

    let nearestAfter = 40;
    let score = 0;
    for (const h of hunters) {
      nearestAfter = Math.min(nearestAfter, Math.hypot(px - h.x, pz - h.z));
      const hx = h.x - bot.pos.x;
      const hz = h.z - bot.pos.z;
      const hd = Math.hypot(hx, hz) || 1;
      const toward = (dx * hx + dz * hz) / hd; // 1 = running straight at this hunter
      if (toward > 0.3) score -= (toward - 0.3) * 4 * Math.min(1, 14 / hd);
    }
    score += nearestAfter * 0.14;

    const rim = Math.hypot(px, pz);
    if (rim > 48) score -= (rim - 48) * 0.35;
    score -= (rim / 60) * 0.6;

    if (blockedAtXZ(bot.pos.x + dx * LOOK * 0.45, bot.pos.y, bot.pos.z + dz * LOOK * 0.45, 0.6)) score -= 4;
    if (blockedAtXZ(px, bot.pos.y, pz, 0.6)) score -= 6;

    score += (dx * headX + dz * headZ) * 0.7; // momentum, so they don't jitter between directions

    if (score > bestScore) {
      bestScore = score;
      best = { x: px, y: bot.pos.y, z: pz };
    }
  }
  return best;
}

// The Start Hub is a 9m-high stump house with a single doorway on its south side
function onStartHub(p: Vec3): boolean {
  return p.y > 9.35 && p.x > -6 && p.x < 6 && p.z > 51 && p.z < 62;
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
  const pitDist = Math.hypot(x / 1.25, z - 66.0);
  const secretPitDip =
    pitDist < 2.2
      ? -2.2
      : pitDist < 5.0
        ? -2.2 * (0.5 + 0.5 * Math.cos(((pitDist - 2.2) / 2.8) * Math.PI))
        : 0;
  const undulation =
    Math.sin(x * 0.05) * Math.cos(z * 0.05) * 0.52 +
    Math.sin(x * 0.12 + 1.1) * Math.sin(z * 0.11) * 0.2;
  const rimEffectiveR = z > 52.0 && Math.abs(x) < 11.0 ? Math.max(0, r - 6.5) : r;
  let rim = 0;
  if (rimEffectiveR > 60.0) {
    const t = Math.min(1, (rimEffectiveR - 60.0) / 28);
    const smooth = t * t * (3 - 2 * t);
    rim = smooth * 18.0 + Math.sin(Math.atan2(z, x) * 6) * smooth * 2.2;
  }
  const centerFade = Math.min(1, Math.max(0, (r - 8) / 14));
  return undulation * centerFade + streamDip + pagodaHill + startHill + secretPitDip + rim;
}

function nextHallwayStep(fromPos: Vec3, goalPos: Vec3): Vec3 {
  // Go straight to target only when there is clear corridor/doorway line of sight with generous wall clearance
  if (!segmentBlockedByShadowWall(fromPos.x, fromPos.z, goalPos.x, goalPos.z, 0.68)) {
    return goalPos;
  }

  let startNode = -1;
  let goalNode = -1;
  let minVisS = Infinity;
  let minVisG = Infinity;
  let fallbackS = 0;
  let fallbackG = 0;
  let minAnyS = Infinity;
  let minAnyG = Infinity;

  for (let i = 0; i < HALLWAY_NODES.length; i++) {
    const node = HALLWAY_NODES[i];
    const ds = distSq(fromPos, node);
    if (ds < minAnyS) {
      minAnyS = ds;
      fallbackS = i;
    }
    if (ds < minVisS && !segmentBlockedByShadowWall(fromPos.x, fromPos.z, node.x, node.z, 0.44)) {
      minVisS = ds;
      startNode = i;
    }

    const dg = distSq(goalPos, node);
    if (dg < minAnyG) {
      minAnyG = dg;
      fallbackG = i;
    }
    if (dg < minVisG && !segmentBlockedByShadowWall(goalPos.x, goalPos.z, node.x, node.z, 0.44)) {
      minVisG = dg;
      goalNode = i;
    }
  }

  if (startNode === -1) startNode = fallbackS;
  if (goalNode === -1) goalNode = fallbackG;
  if (startNode === goalNode) return HALLWAY_NODES[startNode];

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

function isBetaConfigured(): boolean {
  const envPass = process.env.BETA_PASSCODE?.trim();
  return Boolean((envPass && envPass.length >= 4) || persistedBetaHash);
}

function verifyBetaPasscode(passcode: string): boolean {
  const clean = passcode.trim();
  if (clean.length < 4) return false;
  const envPass = process.env.BETA_PASSCODE?.trim();
  if (envPass && envPass.length >= 4) {
    const a = crypto.createHash('sha256').update(clean).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (persistedBetaHash) {
    const candidate = hashPasscode(clean, persistedBetaHash.salt);
    return timingSafeHexEqual(candidate.hash, persistedBetaHash.hash);
  }
  return false;
}

function createBetaToken(): string {
  const token = crypto.randomBytes(32).toString('hex');
  betaSessions.set(token, Date.now() + ADMIN_TOKEN_TTL_MS);
  return token;
}

function verifyBetaToken(token: unknown): boolean {
  if (typeof token !== 'string' || token.length < 16) return false;
  const exp = betaSessions.get(token);
  if (!exp) return false;
  if (Date.now() > exp) {
    betaSessions.delete(token);
    return false;
  }
  return true;
}

function verifyNameUnlockPasscode(passcode: string): boolean {
  const clean = passcode.trim();
  if (clean.length === 0) return false;
  const expected = process.env.NAME_UNLOCK_PASSCODE?.trim() || '7685';
  const a = crypto.createHash('sha256').update(clean).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function createNameUnlockToken(): string {
  const token = crypto.randomBytes(24).toString('hex');
  nameUnlockSessions.set(token, Date.now() + NAME_UNLOCK_TOKEN_TTL_MS);
  return token;
}

function consumeNameUnlockToken(token: unknown): boolean {
  if (typeof token !== 'string' || token.length < 16) return false;
  const exp = nameUnlockSessions.get(token);
  if (!exp) return false;
  nameUnlockSessions.delete(token);
  return Date.now() <= exp;
}

function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return 'SAKURA';
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  return cleaned.length >= 2 ? cleaned : 'SAKURA';
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'QuestStar';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, MAX_NAME_LEN);
  return cleaned.length > 0 ? cleaned : 'QuestStar';
}

function reapDisconnectedPlayers(now: number) {
  for (const room of rooms.values()) {
    for (const [pid, player] of room.players.entries()) {
      if (now - player.lastHeartbeat > 22_000 || player.socket.readyState !== WebSocket.OPEN) {
        room.players.delete(pid);
        room.reports.delete(pid);
        const ref = socketRefs.get(player.socket);
        if (ref) ref.room = null;
        try {
          player.socket.terminate();
        } catch {
          // Ignore terminate error on closed socket
        }
        broadcastToRoom(room, { type: 'player:left', id: pid });
      }
    }
    if (room.players.size === 0) {
      rooms.delete(room.id);
    }
  }
}

function resolveUniquePlayerName(
  raw: unknown,
  room: GameRoom,
  playerId: string,
  isAdmin: boolean,
  autoSuffixIfUnlocked = false,
): { ok: true; name: string } | { ok: false; error: string } {
  let base = sanitizeName(raw);
  const lower = base.toLowerCase();

  // Protect reserved Developer names from non-admin impersonation
  if (!isAdmin && RESERVED_DEV_NAMES.has(lower)) {
    return {
      ok: false,
      error: `Name "${base}" belongs to a StarBraker Developer and cannot be copied.`,
    };
  }

  const isNameTakenOnline = (candidateLower: string) => {
    for (const r of rooms.values()) {
      for (const p of r.players.values()) {
        if (p.id !== playerId && p.name.toLowerCase() === candidateLower) {
          return true;
        }
      }
    }
    return false;
  };

  if (isNameTakenOnline(lower)) {
    if (autoSuffixIfUnlocked || base === 'QuestStar' || /^QuestStar_\d+$/.test(base)) {
      const stem = base.replace(/_\d{3}$/, '').slice(0, 15) || 'QuestStar';
      let candidate = `${stem}_${Math.floor(100 + Math.random() * 900)}`;
      for (let attempt = 0; attempt < 8 && isNameTakenOnline(candidate.toLowerCase()); attempt++) {
        candidate = `${stem}_${Math.floor(100 + Math.random() * 900)}`;
      }
      base = candidate;
    } else {
      return {
        ok: false,
        error: `Username "${base}" is already taken online — choose your own unique name.`,
      };
    }
  }

  if (room.bannedNames.has(base.toLowerCase())) {
    return {
      ok: false,
      error: `You were banned from Room ${room.id}.`,
    };
  }

  return { ok: true, name: base };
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
    lastProgressPos: { ...b.spawn },
    stuckTicks: 0,
    targetId: null,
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
    lastProgressPos: { x: 0, y: 1.5, z: -20 },
    stuckTicks: 0,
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
      roundFrozenLeftSec: 0,
      roundWinners: [],
      players: new Map(),
      bots: createInitialBots(),
      monster: createInitialMonster(),
      aiMemory: {
        perchHeat: new Array<number>(TAG_PERCHES.length).fill(0),
        roomHeat: new Array<number>(HIDING_ROOMS.length).fill(0),
        roomSweepCooldownUntil: new Array<number>(HIDING_ROOMS.length).fill(0),
        jukeBias: 0,
      },
      reports: new Map(),
      bannedNames: new Set(),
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
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // Ignore write error on closing socket
    }
  }
}

function broadcastToRoom(room: GameRoom, payload: unknown, excludeId?: string) {
  const raw = JSON.stringify(payload);
  for (const player of room.players.values()) {
    if (excludeId && player.id === excludeId) continue;
    if (player.socket.readyState === WebSocket.OPEN) {
      try {
        player.socket.send(raw);
      } catch {
        // Ignore write error so one broken client never disrupts the room loop
      }
    }
  }
}

// Positions are rounded to the millimetre: smaller packets (state is sent 20x a second to every player)
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const v3 = (v: Vec3): Vec3 => ({ x: r3(v.x), y: r3(v.y), z: r3(v.z) });

function serializePlayer(p: ServerPlayer) {
  return {
    id: p.id,
    name: p.name,
    colorHex: p.colorHex,
    pos: v3(p.pos),
    yaw: r3(p.yaw),
    headPitch: r3(p.headPitch),
    headRoll: r3(p.headRoll),
    leftHand: v3(p.leftHand),
    rightHand: v3(p.rightHand),
    rightHandDir: v3(p.rightHandDir),
    flashlightOn: p.flashlightOn,
    isLava: p.isLava,
    caught: p.caught,
    tagsCount: p.tagsCount,
    micEnabled: p.micEnabled,
    speaking: p.speaking,
    loudness: r3(p.loudness),
    shirt: p.shirt,
    badge: p.badge,
    betaBadge: p.betaBadge,
    isAdmin: p.isAdmin,
  };
}

function serializeBot(b: ServerBot) {
  return {
    id: b.id,
    name: b.name,
    colorHex: b.colorHex,
    pos: v3(b.pos),
    yaw: r3(b.yaw),
    isLava: b.isLava,
  };
}

function serializeMonster(_room: GameRoom) {
  return {
    active: false,
    pos: { x: 0, y: 1.5, z: -20 },
    yaw: 0,
    alerted: false,
    targetName: null,
  };
}

function isShadowHuntWaiting(room: GameRoom): boolean {
  return room.mode === 'shadow_hunt' && room.players.size < 2;
}

function distSq(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/** Seconds left on the round clock. Frozen at the moment the round ended (it used to keep counting down). */
function roundTimeLeftSec(room: GameRoom, now: number): number {
  return room.roundStatus === 'active'
    ? Math.max(0, (room.roundEndsAt - now) / 1000)
    : room.roundFrozenLeftSec;
}

/** Seconds until the next round starts (0 while a round is running). */
function nextRoundInSec(room: GameRoom, now: number): number {
  return room.roundStatus === 'active' ? 0 : Math.max(0, (room.roundResetAt - now) / 1000);
}

function endRound(
  room: GameRoom,
  status: 'lava_win' | 'survivors_win',
  winners: string[],
  now: number,
) {
  room.roundFrozenLeftSec =
    status === 'survivors_win' ? 0 : Math.max(0, (room.roundEndsAt - now) / 1000);
  room.roundStatus = status;
  room.roundWinners = winners;
  room.roundResetAt = now + ROUND_RESET_DELAY_MS;
}

function startModeRound(room: GameRoom, mode: GameMode, now: number) {
  room.mode = mode;
  room.roundStatus = 'active';
  room.roundEndsAt = now + getRoundDurationMs(mode);
  room.roundResetAt = 0;
  room.roundFrozenLeftSec = 0;
  room.roundWinners = [];
  room.monster = createInitialMonster();
  room.bots = createInitialBots();

  const list = Array.from(room.players.values());
  list.forEach((p) => {
    p.isLava = false;
    p.caught = false;
    p.tagsCount = 0;
    p.tagCooldownUntil = now + ROUND_START_GRACE_MS;
    p.flashlightOn = false;
  });

  if (mode === 'tag') {
    const activeBots = getActiveBots(room);
    activeBots.forEach((b) => {
      b.isLava = false;
      b.tagCooldownUntil = now + ROUND_START_GRACE_MS;
    });
    if (activeBots.length > 0 && list.length <= 1) {
      // Solo human starts as runner, 1st AI starts as Lava
      activeBots[0].isLava = true;
    } else if (list.length >= 2) {
      const starter = list[Math.floor(Math.random() * list.length)];
      starter.isLava = true;
    }
  } else if (mode === 'comp_tag') {
    // Comp Tag has NO AI bots — requires 2+ real players for a live round
    if (list.length >= 2) {
      const starter = list[Math.floor(Math.random() * list.length)];
      starter.isLava = true;
    }
  } else if (mode === 'shadow_hunt') {
    if (list.length >= 2) {
      const monsterPlayer = list[Math.floor(Math.random() * list.length)];
      monsterPlayer.isLava = true;
      monsterPlayer.pos = { x: 0, y: 1.5, z: -20 };
      list.forEach((p) => {
        if (p.id !== monsterPlayer.id) {
          p.pos = { x: 0, y: 1.4, z: 83.0 };
        }
      });
    }
  }
}

function syncShadowHuntPlayerCount(room: GameRoom, now: number) {
  if (room.mode !== 'shadow_hunt') return;
  const list = Array.from(room.players.values());
  if (list.length < 2) {
    room.roundStatus = 'active';
    room.roundEndsAt = now + SHADOW_HUNT_ROUND_DURATION_MS;
    room.roundResetAt = 0;
    room.roundWinners = [];
    for (const p of list) {
      p.isLava = false;
      p.caught = false;
    }
    return;
  }

  const hasMonster = list.some((p) => p.isLava);
  if (!hasMonster) {
    startModeRound(room, 'shadow_hunt', now);
    const monsterPlayer = list.find((p) => p.isLava);
    broadcastToRoom(room, {
      type: 'room:round_reset',
      mode: room.mode,
      roundStatus: room.roundStatus,
      roundTimeLeft: SHADOW_HUNT_ROUND_DURATION_MS / 1000,
      shadowHuntWaiting: false,
    });
    if (monsterPlayer) {
      broadcastToRoom(room, {
        type: 'room:notice',
        message: `${monsterPlayer.name} is the Shadow Monster! 3:00 Timer started!`,
      });
    }
  }
}

function syncCompTagPlayerCount(room: GameRoom, now: number) {
  if (room.mode !== 'comp_tag') return;
  const list = Array.from(room.players.values());
  if (list.length < 2) {
    room.roundStatus = 'active';
    room.roundEndsAt = now + ROUND_DURATION_MS;
    room.roundResetAt = 0;
    room.roundWinners = [];
    for (const p of list) {
      p.isLava = false;
    }
    return;
  }

  if (!list.some((p) => p.isLava)) {
    startModeRound(room, 'comp_tag', now);
    const starter = list.find((p) => p.isLava);
    broadcastToRoom(room, {
      type: 'room:round_reset',
      mode: room.mode,
      roundStatus: room.roundStatus,
      roundTimeLeft: ROUND_DURATION_MS / 1000,
    });
    if (starter) {
      broadcastToRoom(room, {
        type: 'room:notice',
        message: `${starter.name} is IT in Comp Tag! 2:30 Timer started!`,
      });
    }
  }
}

function leaveCurrentRoom(socketRoomRef: { room: GameRoom | null; playerId: string }) {
  const { room, playerId } = socketRoomRef;
  if (!room) return;
  const removed = room.players.get(playerId);
  if (removed) {
    room.players.delete(playerId);
    room.reports.delete(playerId);
    broadcastToRoom(room, { type: 'player:left', id: playerId });
  }
  if (room.players.size === 0) {
    rooms.delete(room.id);
  } else {
    syncShadowHuntPlayerCount(room, Date.now());
    syncCompTagPlayerCount(room, Date.now());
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

  app.get('/api/beta/status', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    res.json({
      configured: isBetaConfigured(),
      authenticated: verifyBetaToken(token),
      envLocked: Boolean(process.env.BETA_PASSCODE && process.env.BETA_PASSCODE.trim().length >= 4),
    });
  });

  app.post('/api/beta/claim', (req, res) => {
    if (isBetaConfigured()) {
      res.status(409).json({ error: 'Beta badge code already configured. Enter the code instead.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 4 || passcode.length > 64) {
      res.status(400).json({ error: 'Beta code must be 4–64 characters.' });
      return;
    }
    persistedBetaHash = hashPasscode(passcode);
    try {
      fs.writeFileSync(BETA_HASH_FILE, JSON.stringify(persistedBetaHash), { mode: 0o600 });
    } catch {
      // Ephemeral filesystem fallback keeps hash in memory
    }
    const token = createBetaToken();
    res.json({ ok: true, token });
  });

  app.post('/api/beta/login', (req, res) => {
    if (!isBetaConfigured()) {
      res.status(400).json({ error: 'Beta badge code not configured yet.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!verifyBetaPasscode(passcode)) {
      res.status(401).json({ error: 'Invalid Beta Tester code.' });
      return;
    }
    const token = createBetaToken();
    res.json({ ok: true, token });
  });

  app.post('/api/name/unlock', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!verifyNameUnlockPasscode(passcode)) {
      res.status(401).json({ error: 'Invalid name unlock passcode.' });
      return;
    }
    const token = createNameUnlockToken();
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

  wss.on('error', () => {
    // Keep server alive on transient WS server errors
  });

  // Server-side WebSocket ping keepalive prevents proxy idle disconnects & evicts dead sockets fast
  const wsPingInterval = setInterval(() => {
    for (const client of wss.clients) {
      if (socketAlive.get(client) === false) {
        const staleRef = socketRefs.get(client);
        if (staleRef) leaveCurrentRoom(staleRef);
        try {
          client.terminate();
        } catch {
          // Ignore terminate failure
        }
        continue;
      }
      socketAlive.set(client, false);
      try {
        client.ping();
      } catch {
        // Ignore ping failure
      }
    }
  }, 10_000);
  wss.on('close', () => clearInterval(wsPingInterval));

  wss.on('connection', (socket) => {
    const playerId = crypto.randomUUID().slice(0, 8);
    const socketRef: { room: GameRoom | null; playerId: string } = {
      room: null,
      playerId,
    };
    socketRefs.set(socket, socketRef);
    socketAlive.set(socket, true);

    socket.on('pong', () => {
      socketAlive.set(socket, true);
      if (socketRef.room) {
        const p = socketRef.room.players.get(playerId);
        if (p) p.lastHeartbeat = Date.now();
      }
    });

    const onClientMessage = (data: RawData) => {
      socketAlive.set(socket, true);
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      const now = Date.now();

      if (msg.type === 'ping') {
        if (socketRef.room) {
          const p = socketRef.room.players.get(playerId);
          if (p) p.lastHeartbeat = now;
        }
        sendJson(socket, { type: 'pong' });
        return;
      }

      if (msg.type === 'room:join') {
        reapDisconnectedPlayers(now);
        const roomId = sanitizeRoomCode(msg.roomId);
        const colorHex = sanitizeColor(msg.colorHex);
        const isAdmin = verifyAdminToken(msg.adminToken);
        const isBetaUnlocked = verifyBetaToken(msg.betaToken);
        const shirt = sanitizeShirt(msg.shirt);
        const badge: StarBadge = isAdmin && msg.badge === 'admin' ? 'admin' : null;
        const betaBadge = isBetaUnlocked && Boolean(msg.betaBadge);

        const roomExisted = rooms.has(roomId);
        const room = getOrCreateRoom(roomId);
        if (!roomExisted || room.players.size === 0) {
          const reqMode = msg.mode === 'infection' ? 'tag' : msg.mode;
          if (reqMode === 'tag' || reqMode === 'comp_tag' || reqMode === 'shadow_hunt') {
            startModeRound(room, reqMode, now);
          }
        }
        const roomMax = getMaxPlayersForRoom(room);
        if (!room.players.has(playerId) && room.players.size >= roomMax) {
          sendJson(socket, {
            type: 'room:error',
            message: `Room ${room.id} is full (${roomMax}/${roomMax} Stars max)`,
          });
          return;
        }

        const clientId =
          typeof msg.clientId === 'string' && msg.clientId.length >= 4 && msg.clientId.length <= 64
            ? msg.clientId
            : undefined;

        // If the same tab/headset reconnects quickly, clean up its previous stale socket first
        if (clientId) {
          for (const r of rooms.values()) {
            for (const [oldPid, oldPlayer] of r.players.entries()) {
              if (oldPid !== playerId && oldPlayer.clientId === clientId) {
                const oldRef = socketRefs.get(oldPlayer.socket);
                if (oldRef) oldRef.room = null;
                r.players.delete(oldPid);
                r.reports.delete(oldPid);
                broadcastToRoom(r, { type: 'player:left', id: oldPid });
                try {
                  oldPlayer.socket.terminate();
                } catch {
                  // Ignore terminate failure
                }
              }
            }
            if (r.players.size === 0 && r.id !== roomId) {
              rooms.delete(r.id);
            }
          }
        }

        const existingPlayer = room.players.get(playerId);
        const nameCheck = existingPlayer?.nameLocked
          ? { ok: true as const, name: existingPlayer.name }
          : resolveUniquePlayerName(msg.name, room, playerId, isAdmin, !msg.nameLocked);
        if (!nameCheck.ok) {
          sendJson(socket, {
            type: 'room:error',
            message: nameCheck.error,
          });
          return;
        }
        const name = nameCheck.name;

        if (socketRef.room && socketRef.room.id !== roomId) {
          leaveCurrentRoom(socketRef);
        }

        let player = room.players.get(playerId);
        if (!player) {
          const spawnPos =
            room.mode === 'shadow_hunt'
              ? { x: 0, y: 1.4, z: 83.0 }
              : { x: 0, y: 10.4, z: 56.5 };
          const shouldLockName = Boolean(msg.nameLocked) && !/^QuestStar_\d+$/.test(name);
          player = {
            id: playerId,
            name,
            nameLocked: shouldLockName,
            colorHex,
            pos: spawnPos,
            yaw: 0,
            headPitch: 0,
            headRoll: 0,
            leftHand: { x: spawnPos.x - 0.36, y: spawnPos.y - 0.26, z: spawnPos.z - 0.48 },
            rightHand: { x: spawnPos.x + 0.36, y: spawnPos.y - 0.26, z: spawnPos.z - 0.48 },
            rightHandDir: { x: 0, y: 0, z: -1 },
            flashlightOn: false,
            isLava: false,
            caught: false,
            tagsCount: 0,
            micEnabled: false,
            speaking: false,
            loudness: 0,
            shirt,
            badge,
            betaBadge,
            isAdmin,
            isBetaUnlocked,
            tagCooldownUntil: now + 1000,
            lastHeartbeat: now,
            lastPoseTime: now,
            speed: 0,
            vel: { x: 0, y: 0, z: 0 },
            clientId,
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
          if (room.mode === 'shadow_hunt') {
            syncShadowHuntPlayerCount(room, now);
          } else if (room.mode === 'comp_tag') {
            syncCompTagPlayerCount(room, now);
          }
        } else {
          if (!player.nameLocked) {
            player.name = name;
            if (msg.nameLocked) player.nameLocked = true;
          }
          player.colorHex = colorHex;
          player.shirt = shirt;
          player.isAdmin = isAdmin || player.isAdmin;
          player.isBetaUnlocked = isBetaUnlocked || player.isBetaUnlocked;
          player.badge = player.isAdmin && msg.badge === 'admin' ? 'admin' : player.badge;
          player.betaBadge = player.isBetaUnlocked ? Boolean(msg.betaBadge) : false;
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
          roundTimeLeft: roundTimeLeftSec(room, now),
          nextRoundIn: nextRoundInSec(room, now),
          roundWinners: room.roundWinners,
          shadowHuntWaiting: isShadowHuntWaiting(room),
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

      if (msg.type === 'beta:auth') {
        if (verifyBetaToken(msg.token)) {
          player.isBetaUnlocked = true;
          sendJson(socket, { type: 'beta:verified', isBetaUnlocked: true });
        } else {
          sendJson(socket, { type: 'room:error', message: 'Beta badge code token expired or invalid' });
        }
        return;
      }

      if (msg.type === 'player:unlock_name') {
        if (consumeNameUnlockToken(msg.token)) {
          player.nameLocked = false;
          sendJson(socket, { type: 'name:unlocked', ok: true });
        } else {
          sendJson(socket, { type: 'room:error', message: 'Name unlock token invalid or expired.' });
        }
        return;
      }

      if (msg.type === 'pose') {
        const maxRad = room.mode === 'shadow_hunt' ? 108.0 : 70.0;
        const nextPos = clampVec3(msg.pos, player.pos, maxRad);
        const dtPose = Math.max(0.02, (now - player.lastPoseTime) / 1000);
        const rawVx = Math.max(-13, Math.min(13, (nextPos.x - player.pos.x) / dtPose));
        const rawVz = Math.max(-13, Math.min(13, (nextPos.z - player.pos.z) / dtPose));
        player.vel.x = player.vel.x * 0.65 + rawVx * 0.35;
        player.vel.z = player.vel.z * 0.65 + rawVz * 0.35;
        const instSpeed = Math.min(14.5, Math.hypot(rawVx, rawVz));
        player.speed = player.speed * 0.72 + instSpeed * 0.28;
        player.lastPoseTime = now;
        player.pos = nextPos;
        if (typeof msg.yaw === 'number' && Number.isFinite(msg.yaw)) {
          player.yaw = msg.yaw;
        }
        if (typeof msg.headPitch === 'number' && Number.isFinite(msg.headPitch)) {
          player.headPitch = Math.max(-1.45, Math.min(1.45, msg.headPitch));
        }
        if (typeof msg.headRoll === 'number' && Number.isFinite(msg.headRoll)) {
          player.headRoll = Math.max(-0.95, Math.min(0.95, msg.headRoll));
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
        if (msg.name !== undefined && !player.nameLocked) {
          const check = resolveUniquePlayerName(msg.name, room, playerId, player.isAdmin, false);
          if (!check.ok) {
            sendJson(socket, { type: 'room:error', message: check.error });
          } else {
            player.name = check.name;
            if (msg.lockName || msg.nameLocked) player.nameLocked = true;
          }
        }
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
        if (msg.betaBadge !== undefined) {
          if (msg.betaBadge === true) {
            if (!player.isBetaUnlocked) {
              sendJson(socket, {
                type: 'room:error',
                message: 'BETA TESTER badge requires Beta code unlock first.',
              });
              return;
            }
            player.betaBadge = true;
          } else {
            player.betaBadge = false;
          }
        }
        return;
      }

      if (msg.type === 'player:report') {
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        if (!targetId || targetId === playerId) return;
        const target = room.players.get(targetId);
        if (!target) return;
        let reporters = room.reports.get(targetId);
        if (!reporters) {
          reporters = new Set();
          room.reports.set(targetId, reporters);
        }
        reporters.add(playerId);
        const threshold = Math.max(2, Math.ceil(room.players.size * 0.5));
        if (!target.isAdmin && reporters.size >= threshold) {
          sendJson(target.socket, {
            type: 'player:kicked',
            reason: 'Removed after player reports',
            banned: false,
          });
          const targetRef = socketRefs.get(target.socket);
          if (targetRef) targetRef.room = null;
          room.players.delete(targetId);
          room.reports.delete(targetId);
          broadcastToRoom(room, { type: 'player:left', id: targetId });
          broadcastToRoom(room, {
            type: 'room:notice',
            message: `${target.name} was removed from Room ${room.id} after reports.`,
          });
          syncShadowHuntPlayerCount(room, now);
          syncCompTagPlayerCount(room, now);
        } else {
          sendJson(socket, {
            type: 'room:notice',
            message: `Reported ${target.name} (${reporters.size}/${threshold})`,
          });
        }
        return;
      }

      if (msg.type === 'admin:action') {
        if (!player.isAdmin) {
          sendJson(socket, { type: 'room:error', message: 'AdMiN permission required.' });
          return;
        }
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        const action = msg.action === 'ban' ? 'ban' : 'kick';
        if (!targetId || targetId === playerId) return;
        const target = room.players.get(targetId);
        if (!target) return;

        if (action === 'ban') {
          room.bannedNames.add(target.name.toLowerCase());
        }
        sendJson(target.socket, {
          type: 'player:kicked',
          reason:
            action === 'ban'
              ? `Banned from Room ${room.id} by AdMiN (${player.name})`
              : `Kicked from Room ${room.id} by AdMiN (${player.name})`,
          banned: action === 'ban',
        });
        const targetRef = socketRefs.get(target.socket);
        if (targetRef) targetRef.room = null;
        room.players.delete(targetId);
        room.reports.delete(targetId);
        broadcastToRoom(room, { type: 'player:left', id: targetId });
        broadcastToRoom(room, {
          type: 'room:notice',
          message: `AdMiN ${player.name} ${action === 'ban' ? 'banned' : 'kicked'} ${target.name}!`,
        });
        syncShadowHuntPlayerCount(room, now);
        syncCompTagPlayerCount(room, now);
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
        if (nextMode !== 'tag' && nextMode !== 'comp_tag' && nextMode !== 'shadow_hunt') return;
        startModeRound(room, nextMode, now);
        broadcastToRoom(room, {
          type: 'room:mode',
          mode: room.mode,
          totalOnlinePlayers: getTotalPlayersOnline(),
          roundStatus: room.roundStatus,
          roundTimeLeft: getRoundDurationMs(room.mode) / 1000,
          shadowHuntWaiting: isShadowHuntWaiting(room),
          bots: getActiveBots(room).map(serializeBot),
          monster: serializeMonster(room),
        });
      }
    };

    socket.on('message', (data) => {
      // One malformed/unexpected message must never be able to take the whole server down
      try {
        onClientMessage(data);
      } catch (err) {
        console.error('[ws] message handler error:', err);
      }
    });

    socket.on('close', () => {
      leaveCurrentRoom(socketRef);
    });

    socket.on('error', () => {
      leaveCurrentRoom(socketRef);
    });
  });

  // Authoritative 20Hz Loop: Tag/Comp Tag & Shadow Hunt Player-vs-Monster (No AI in Shadow Hunt!)
  const tagDistSq = 1.42 * 1.42;
  const monsterCatchDistSq = 1.62 * 1.62;
  setInterval(() => {
    const now = Date.now();
    const dt = TICK_MS / 1000;

    try {
      reapDisconnectedPlayers(now);
    } catch (err) {
      console.error('[tick] reap error:', err);
    }

    for (const room of Array.from(rooms.values())) {
      try {
      if (room.players.size === 0) {
        rooms.delete(room.id);
        continue;
      }

      const players = Array.from(room.players.values());
      const activeBots = getActiveBots(room);

      if (room.mode === 'tag' || room.mode === 'comp_tag') {
        const isComp = room.mode === 'comp_tag';
        if (isComp && players.length < 2) {
          room.roundStatus = 'active';
          room.roundEndsAt = now + ROUND_DURATION_MS;
          room.roundResetAt = 0;
          room.roundWinners = [];
          for (const p of players) {
            p.isLava = false;
          }
        } else if (room.roundStatus === 'active') {
          // Ensure at least 1 Lava Star exists across humans + active bots (tag mode only)
          const lavaTotal =
            players.filter((p) => p.isLava).length + activeBots.filter((b) => b.isLava).length;
          if (lavaTotal === 0) {
            if (activeBots.length > 0) {
              activeBots[0].isLava = true;
            } else {
              players[0].isLava = true;
            }
          }

          // Adaptive AI Learning: record players' favorite escape perches & juke tendencies
          for (let pIdx = 0; pIdx < room.aiMemory.perchHeat.length; pIdx++) {
            room.aiMemory.perchHeat[pIdx] *= 0.9992;
          }
          for (const p of players) {
            if (p.isLava) continue;
            let nearestPerch = -1;
            let nearestPerchD = 110;
            for (let pIdx = 0; pIdx < TAG_PERCHES.length; pIdx++) {
              const d = distSq(p.pos, TAG_PERCHES[pIdx]);
              if (d < nearestPerchD) {
                nearestPerchD = d;
                nearestPerch = pIdx;
              }
            }
            if (nearestPerch !== -1) {
              room.aiMemory.perchHeat[nearestPerch] = Math.min(
                10,
                room.aiMemory.perchHeat[nearestPerch] + 0.045,
              );
            }
            const pSpd = Math.hypot(p.vel.x, p.vel.z);
            if (pSpd > 1.2) {
              for (const b of activeBots) {
                if (!b.isLava) continue;
                const rx = p.pos.x - b.pos.x;
                const rz = p.pos.z - b.pos.z;
                const rDist = Math.hypot(rx, rz);
                if (rDist > 1.0 && rDist < 11.0) {
                  const cross = (rx * p.vel.z - rz * p.vel.x) / (rDist * pSpd);
                  room.aiMemory.jukeBias = Math.max(
                    -1,
                    Math.min(1, room.aiMemory.jukeBias * 0.994 + cross * 0.018),
                  );
                }
              }
            }
          }

          let hottestPerchIdx = 0;
          let hottestPerchScore = -1;
          for (let pIdx = 0; pIdx < room.aiMemory.perchHeat.length; pIdx++) {
            if (room.aiMemory.perchHeat[pIdx] > hottestPerchScore) {
              hottestPerchScore = room.aiMemory.perchHeat[pIdx];
              hottestPerchIdx = pIdx;
            }
          }
          const lavaBotCount = activeBots.filter((b) => b.isLava).length;

          let playerMaxSpeed = isComp ? 7.2 : 6.2;
          for (const p of players) {
            if (p.speed > playerMaxSpeed) playerMaxSpeed = p.speed;
          }
          const aiTagSpeed = Math.max(
            isComp ? 7.2 : 6.2,
            Math.min(isComp ? 10.4 : 9.5, playerMaxSpeed * (isComp ? 1.12 : 1.0)),
          );

          for (let i = 0; i < activeBots.length; i++) {
            const bot = activeBots[i];
            let goalPos: Vec3 | null = null;
            let flee = false;
            // Height of the star an IT bot is hunting: if they're up high, the bot climbs after them
            let chaseY: number | null = null;

            if (bot.isLava) {
              const prey: { id: string; pos: Vec3; vel: Vec3 }[] = [];
              for (const p of players) {
                if (!p.isLava) prey.push({ id: p.id, pos: p.pos, vel: p.vel });
              }
              for (const other of activeBots) {
                if (other !== bot && !other.isLava) {
                  prey.push({ id: other.id, pos: other.pos, vel: other.vel });
                }
              }
              let best: (typeof prey)[number] | null = null;
              let bestD = Infinity;
              for (const candidate of prey) {
                const d = distSq(bot.pos, candidate.pos);
                if (d < bestD) {
                  bestD = d;
                  best = candidate;
                }
              }
              // Stick with the current target unless another is clearly closer (stops zig-zag dithering)
              const kept = prey.find((c) => c.id === bot.targetId);
              if (kept && distSq(bot.pos, kept.pos) < bestD * 1.5) {
                best = kept;
                bestD = distSq(bot.pos, kept.pos);
              }
              bot.targetId = best ? best.id : null;

              if (best) {
                goalPos = best.pos;
                chaseY = best.pos.y;
                const targetVel = best.vel;
                const distVal = Math.sqrt(bestD);
                if (onStartHub(best.pos) && !onStartHub(bot.pos)) {
                  // Route up to the hub: walk round to the foot of the doorway, then climb up and go in
                  const belowDeck = bot.pos.y < 9.3;
                  const atDoorFoot = bot.pos.z < 51.2 && Math.abs(bot.pos.x) < 2.8;
                  if (belowDeck && !atDoorFoot) {
                    goalPos = { x: 0, y: bot.pos.y, z: 47 };
                    chaseY = null;
                  } else {
                    goalPos = { x: Math.max(-1.5, Math.min(1.5, best.pos.x)), y: best.pos.y, z: 53.5 };
                  }
                } else if (
                  lavaBotCount >= 2 &&
                  i % 2 === 1 &&
                  hottestPerchScore > 0.8 &&
                  distVal > 6.5 &&
                  distVal < 36.0
                ) {
                  const hotPerch = TAG_PERCHES[hottestPerchIdx];
                  goalPos = {
                    x: best.pos.x * 0.58 + hotPerch.x * 0.42,
                    y: best.pos.y * 0.58 + hotPerch.y * 0.42,
                    z: best.pos.z * 0.58 + hotPerch.z * 0.42,
                  };
                } else {
                  const leadSec = Math.min(0.65, distVal * 0.055);
                  const rx = best.pos.x - bot.pos.x;
                  const rz = best.pos.z - bot.pos.z;
                  const lenR = Math.max(1, Math.hypot(rx, rz));
                  const latScale =
                    distVal < 11.0 ? room.aiMemory.jukeBias * 1.45 * (1 - distVal / 11.0) : 0;
                  goalPos = {
                    x: best.pos.x + targetVel.x * leadSec + (-rz / lenR) * latScale,
                    y: best.pos.y,
                    z: best.pos.z + targetVel.z * leadSec + (rx / lenR) * latScale,
                  };
                }
              }
            } else {
              bot.targetId = null;
              const hunters: Vec3[] = [];
              let bestD = Infinity;
              const consider = [
                ...players.filter((p) => p.isLava).map((p) => p.pos),
                ...activeBots.filter((o) => o !== bot && o.isLava).map((o) => o.pos),
              ];
              for (const hunter of consider) {
                const d = distSq(bot.pos, hunter);
                if (d < bestD) bestD = d;
                if (d < 400) hunters.push(hunter);
              }
              if (bestD < 256) {
                flee = true;
                goalPos = pickFleePoint(bot, hunters);
              } else {
                const perch = TAG_PERCHES[bot.perchIndex % TAG_PERCHES.length];
                // Horizontal distance: bots stand underneath high perches, so height must not count here
                if (Math.hypot(bot.pos.x - perch.x, bot.pos.z - perch.z) < 4.0) {
                  let nextIdx = (bot.perchIndex + 1 + i) % TAG_PERCHES.length;
                  let bestScore = -Infinity;
                  for (let pIdx = 0; pIdx < TAG_PERCHES.length; pIdx++) {
                    if (pIdx === bot.perchIndex) continue;
                    const s =
                      room.aiMemory.perchHeat[pIdx] * 1.6 +
                      TAG_PERCHES[pIdx].y * 0.35 +
                      Math.random() * 1.8;
                    if (s > bestScore) {
                      bestScore = s;
                      nextIdx = pIdx;
                    }
                  }
                  bot.perchIndex = nextIdx;
                }
                goalPos = TAG_PERCHES[bot.perchIndex % TAG_PERCHES.length];
              }
            }

            if (goalPos) {
              let dx = goalPos.x - bot.pos.x;
              let dz = goalPos.z - bot.pos.z;
              // Runners drift back from the rim so they can't get pinned there. IT bots don't, or they
              // could never reach a star hiding out at the edge.
              const rim = Math.hypot(bot.pos.x, bot.pos.z);
              if (!bot.isLava && rim > 48) {
                const pull = Math.min(1, (rim - 48) / 9) * Math.max(Math.hypot(dx, dz), 4) * 0.8;
                dx -= (bot.pos.x / rim) * pull;
                dz -= (bot.pos.z / rim) * pull;
              }
              const len = Math.hypot(dx, dz);
              if (len > 0.1) {
                let ux = dx / len;
                let uz = dz / len;
                // Personal space so the bot bodies don't pile up inside each other
                for (const other of activeBots) {
                  if (other === bot || Math.abs(bot.pos.y - other.pos.y) > 1.5) continue;
                  const ox = bot.pos.x - other.pos.x;
                  const oz = bot.pos.z - other.pos.z;
                  const d = Math.hypot(ox, oz);
                  if (d > 0.01 && d < 1.5) {
                    const push = ((1.5 - d) / 1.5) * 1.1;
                    ux += (ox / d) * push;
                    uz += (oz / d) * push;
                  }
                }
                const ul = Math.hypot(ux, uz) || 1;
                ux /= ul;
                uz /= ul;
                bot.yaw = Math.atan2(-ux, -uz);
                const spd = bot.isLava ? aiTagSpeed : flee ? aiTagSpeed * 0.96 : aiTagSpeed * 0.86;
                bot.vel.x = ux * spd;
                bot.vel.z = uz * spd;
              }
            }

            const wantsClimb =
              bot.isLava &&
              chaseY !== null &&
              goalPos !== null &&
              chaseY - bot.pos.y > 1.4 &&
              Math.hypot(goalPos.x - bot.pos.x, goalPos.z - bot.pos.z) < 14;
            let climbing = false;

            bot.vel.y -= 15.2 * dt;
            bot.hopTimer -= dt;
            const gh0 = sakuraGroundHeight(bot.pos.x, bot.pos.z) + 0.42;
            if (bot.pos.y <= gh0 + 0.12 && bot.hopTimer <= 0) {
              bot.vel.y = 5.2 + (i % 2) * 0.55;
              bot.hopTimer = 0.36;
            }

            const subSteps = 3;
            const subDt = dt / subSteps;
            for (let s = 0; s < subSteps; s++) {
              bot.pos.x += bot.vel.x * subDt;
              bot.pos.y += bot.vel.y * subDt;
              bot.pos.z += bot.vel.z * subDt;
              const obs = resolveBotTagObstacles(bot, 0.42);
              if (wantsClimb && obs.ceiling && obs.ceiling.maxY - obs.ceiling.minY <= 1.0) {
                // Head under a thin ledge while climbing: pull up over it
                bot.pos.y = obs.ceiling.maxY + 0.42;
                bot.vel.y = 0;
              }
              if (obs.hitWall) {
                if (wantsClimb) {
                  climbing = true; // press against the trunk/wall and go up instead of sliding round
                } else {
                  const side = i % 2 === 0 ? 1 : -1;
                  const tx = -obs.nz * side;
                  const tz = obs.nx * side;
                  bot.vel.x = tx * aiTagSpeed * 0.84 + obs.nx * 1.1;
                  bot.vel.z = tz * aiTagSpeed * 0.84 + obs.nz * 1.1;
                }
              }
              const gh = sakuraGroundHeight(bot.pos.x, bot.pos.z) + 0.42;
              if (bot.pos.y < gh) {
                bot.pos.y = gh;
                bot.vel.y = 0;
              }
            }
            if (climbing) {
              bot.vel.y = Math.max(bot.vel.y, 4.8);
            }

            // Anti-stuck recovery if trapped on geometry/trunks (climbing is progress, not being stuck)
            const movedSq =
              (bot.pos.x - bot.lastProgressPos.x) * (bot.pos.x - bot.lastProgressPos.x) +
              (bot.pos.z - bot.lastProgressPos.z) * (bot.pos.z - bot.lastProgressPos.z);
            if (climbing) {
              bot.stuckTicks = 0;
              bot.lastProgressPos = { ...bot.pos };
            } else if (movedSq < 0.008) {
              bot.stuckTicks += 1;
              if (bot.stuckTicks >= 10) {
                bot.stuckTicks = 0;
                bot.yaw += (i % 2 === 0 ? 1 : -1) * 1.35;
                bot.vel.y = 7.8;
                bot.vel.x = -Math.sin(bot.yaw) * aiTagSpeed;
                bot.vel.z = -Math.cos(bot.yaw) * aiTagSpeed;
                bot.perchIndex = (bot.perchIndex + 1) % TAG_PERCHES.length;
                bot.lastProgressPos = { ...bot.pos };
              }
            } else {
              bot.stuckTicks = 0;
              bot.lastProgressPos = { ...bot.pos };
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
            endRound(room, 'lava_win', [], now);
          } else if (now >= room.roundEndsAt) {
            endRound(
              room,
              'survivors_win',
              survivingHumans.length > 0
                ? survivingHumans.map((p) => p.name)
                : survivingBots.map((b) => b.name),
              now,
            );
          }
        } else if (now >= room.roundResetAt) {
          startModeRound(room, room.mode, now);
          broadcastToRoom(room, {
            type: 'room:round_reset',
            mode: room.mode,
            roundStatus: room.roundStatus,
            roundTimeLeft: ROUND_DURATION_MS / 1000,
          });
        }
      } else if (room.mode === 'shadow_hunt') {
        // Real Humans ONLY (No AI Monster!): Requires 2+ players, 1 Monster vs Survivors, 3:00 timer!
        if (players.length < 2) {
          room.roundStatus = 'active';
          room.roundEndsAt = now + SHADOW_HUNT_ROUND_DURATION_MS;
          room.roundResetAt = 0;
          room.roundWinners = [];
          for (const p of players) {
            p.isLava = false;
            p.caught = false;
          }
        } else if (room.roundStatus === 'active') {
          let monsterPlayer = players.find((p) => p.isLava) ?? null;
          if (!monsterPlayer) {
            syncShadowHuntPlayerCount(room, now);
            monsterPlayer = players.find((p) => p.isLava) ?? null;
          }

          if (monsterPlayer && now >= monsterPlayer.tagCooldownUntil) {
            for (const target of players) {
              if (target.id === monsterPlayer.id || target.isLava || target.caught) continue;
              const inSafeAirlock = Math.abs(target.pos.x) < 7.0 && target.pos.z > 76.0;
              if (inSafeAirlock) continue;

              const hit =
                distSq(monsterPlayer.pos, target.pos) < monsterCatchDistSq ||
                distSq(monsterPlayer.leftHand, target.pos) < monsterCatchDistSq ||
                distSq(monsterPlayer.rightHand, target.pos) < monsterCatchDistSq ||
                distSq(monsterPlayer.pos, target.leftHand) < monsterCatchDistSq ||
                distSq(monsterPlayer.pos, target.rightHand) < monsterCatchDistSq;
              if (hit) {
                target.caught = true;
                monsterPlayer.tagsCount += 1;
                monsterPlayer.tagCooldownUntil = now + 1000;
                broadcastToRoom(room, {
                  type: 'player:tagged',
                  caught: true,
                  attackerId: monsterPlayer.id,
                  attackerName: monsterPlayer.name,
                  targetId: target.id,
                  targetName: target.name,
                });
                break;
              }
            }
          }

          const aliveSurvivors = players.filter((p) => !p.isLava && !p.caught);
          if (aliveSurvivors.length === 0) {
            endRound(room, 'lava_win', monsterPlayer ? [monsterPlayer.name] : [], now);
          } else if (now >= room.roundEndsAt) {
            endRound(room, 'survivors_win', aliveSurvivors.map((p) => p.name), now);
          }
        } else if (now >= room.roundResetAt) {
          startModeRound(room, 'shadow_hunt', now);
          broadcastToRoom(room, {
            type: 'room:round_reset',
            mode: room.mode,
            roundStatus: room.roundStatus,
            roundTimeLeft: SHADOW_HUNT_ROUND_DURATION_MS / 1000,
            shadowHuntWaiting: isShadowHuntWaiting(room),
          });
        }
      }

      broadcastToRoom(room, {
        type: 'room:state',
        mode: room.mode,
        maxPlayers: getMaxPlayersForRoom(room),
        totalOnlinePlayers: getTotalPlayersOnline(),
        roundStatus: room.roundStatus,
        roundTimeLeft: roundTimeLeftSec(room, now),
        nextRoundIn: nextRoundInSec(room, now),
        roundWinners: room.roundWinners,
        shadowHuntWaiting: isShadowHuntWaiting(room),
        players: players.map(serializePlayer),
        bots: activeBots.map(serializeBot),
        monster: serializeMonster(room),
      });
      } catch (err) {
        // A bug in one room must not freeze every other room
        console.error(`[tick] room ${room.id} error:`, err);
      }
    }
  }, TICK_MS);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`StarBraker server listening on port ${PORT}`);
  });
}

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err);
});

void main();
