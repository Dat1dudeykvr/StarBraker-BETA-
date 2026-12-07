import * as THREE from 'three';
import { soundEngine } from './audio';
import {
  createGorillaRig,
  GorillaRig,
  poseGorillaArmToWorldTarget,
  setGorillaAppearance,
} from './gorillaRig';
import { BotSnapshot } from './types';
import { CanopyWorld } from './world';

export interface GorillaBot {
  id: string;
  name: string;
  baseColor: number;
  rig: GorillaRig;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  isLava: boolean;
  hopPhase: number;
  hopTimer: number;
  wanderAngle: number;
  tagCooldown: number;
  grounded: boolean;
  perchIndex: number;
  perchTimer: number;
  stuckTimer: number;
  lastProgressPos: THREE.Vector3;
  progressCheckTimer: number;
  vaultCooldown: number;
}

const BOT_CONFIGS = [
  { id: 'bramble', name: 'Bramble', color: 0x3b6e4c, spawn: new THREE.Vector3(-18.0, 3.0, -18.0) },
  { id: 'kodiak', name: 'Kodiak', color: 0x2c5c8f, spawn: new THREE.Vector3(22.0, 3.0, -16.0) },
  { id: 'zephyr', name: 'Zephyr', color: 0x6b3f6e, spawn: new THREE.Vector3(-22.0, 3.0, 15.0) },
  { id: 'ember', name: 'Ember', color: 0x9b542b, spawn: new THREE.Vector3(24.0, 3.0, 22.0) },
  { id: 'willow', name: 'Willow', color: 0xd9799b, spawn: new THREE.Vector3(-32.0, 3.0, -4.0) },
  { id: 'cipher', name: 'Cipher', color: 0x4b7bec, spawn: new THREE.Vector3(10.0, 3.0, -34.0) },
  { id: 'nova', name: 'Nova', color: 0xa55eea, spawn: new THREE.Vector3(-12.0, 3.0, -38.0) },
  { id: 'pebble', name: 'Pebble', color: 0x778ca3, spawn: new THREE.Vector3(34.0, 3.0, 4.0) },
  { id: 'sprout', name: 'Sprout', color: 0x20bf6b, spawn: new THREE.Vector3(-30.0, 3.0, 28.0) },
];

const _botNormal = new THREE.Vector3();
const _botContact = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _leftTarget = new THREE.Vector3();
const _rightTarget = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _probeAhead = new THREE.Vector3();
const _probeNormal = new THREE.Vector3();
const _probeContact = new THREE.Vector3();
const _whiskerPos = new THREE.Vector3();
const _scratchOff = new THREE.Vector3();
const _predGoal = new THREE.Vector3();
const _hotCenter = new THREE.Vector3();

// Huge 176m x 176m Shadow Hunt corridor + 6 doorway + 6 hiding-room navigation graph
// Matches server.ts & world.ts haunted labyrinth layout!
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

const HALLWAY_NODES: THREE.Vector3[] = [];
const HALLWAY_EDGES: number[][] = [];

function addHallwayNode(x: number, z: number): number {
  const existing = HALLWAY_NODES.findIndex(
    (n) => Math.abs(n.x - x) < 0.2 && Math.abs(n.z - z) < 0.2,
  );
  if (existing !== -1) return existing;
  HALLWAY_NODES.push(new THREE.Vector3(x, 1.5, z));
  HALLWAY_EDGES.push([]);
  return HALLWAY_NODES.length - 1;
}

function linkHallwayNodes(a: number, b: number) {
  if (a === b) return;
  if (!HALLWAY_EDGES[a].includes(b)) HALLWAY_EDGES[a].push(b);
  if (!HALLWAY_EDGES[b].includes(a)) HALLWAY_EDGES[b].push(a);
}

(() => {
  for (let r = 0; r < HALLWAY_GRID_Z.length; r++) {
    for (let c = 0; c < HALLWAY_GRID_X.length; c++) {
      const idx = addHallwayNode(HALLWAY_GRID_X[c], HALLWAY_GRID_Z[r]);
      if (c > 0) linkHallwayNodes(idx, addHallwayNode(HALLWAY_GRID_X[c - 1], HALLWAY_GRID_Z[r]));
      if (r > 0) linkHallwayNodes(idx, addHallwayNode(HALLWAY_GRID_X[c], HALLWAY_GRID_Z[r - 1]));
    }
  }
  for (const room of HIDING_ROOMS) {
    const roomIdx = addHallwayNode(room.cx, room.cz);
    const aisleW = addHallwayNode(room.cx - 9.5, room.cz);
    const aisleE = addHallwayNode(room.cx + 9.5, room.cz);
    const aisleS = addHallwayNode(room.cx, room.cz + 13.5);
    const aisleN = addHallwayNode(room.cx, room.cz - 13.5);
    linkHallwayNodes(aisleW, aisleS);
    linkHallwayNodes(aisleS, aisleE);
    linkHallwayNodes(aisleE, aisleN);
    linkHallwayNodes(aisleN, aisleW);
    linkHallwayNodes(roomIdx, aisleW);
    linkHallwayNodes(roomIdx, aisleE);
    for (const d of room.doors) {
      const doorIdx = addHallwayNode(d.x, d.z);
      linkHallwayNodes(roomIdx, doorIdx);
      if (d.x < room.cx) linkHallwayNodes(aisleW, doorIdx);
      if (d.x > room.cx) linkHallwayNodes(aisleE, doorIdx);
      if (d.z > room.cz) linkHallwayNodes(aisleS, doorIdx);
      if (d.z < room.cz) linkHallwayNodes(aisleN, doorIdx);
      for (let i = 0; i < 20; i++) {
        const g = HALLWAY_NODES[i];
        const sameX = Math.abs(g.x - d.x) < 0.2 && Math.abs(g.z - d.z) <= 21;
        const sameZ = Math.abs(g.z - d.z) < 0.2 && Math.abs(g.x - d.x) <= 16;
        if (sameX || sameZ) {
          linkHallwayNodes(doorIdx, i);
        }
      }
    }
  }
})();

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

function resolveCircleAgainstShadowWalls(pos: THREE.Vector3, radius: number): boolean {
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

function nextHallwayStep(fromPos: THREE.Vector3, goalPos: THREE.Vector3): THREE.Vector3 {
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
    const ds = fromPos.distanceToSquared(node);
    if (ds < minAnyS) {
      minAnyS = ds;
      fallbackS = i;
    }
    if (ds < minVisS && !segmentBlockedByShadowWall(fromPos.x, fromPos.z, node.x, node.z, 0.48)) {
      minVisS = ds;
      startNode = i;
    }

    const dg = goalPos.distanceToSquared(node);
    if (dg < minAnyG) {
      minAnyG = dg;
      fallbackG = i;
    }
    if (dg < minVisG && !segmentBlockedByShadowWall(goalPos.x, goalPos.z, node.x, node.z, 0.48)) {
      minVisG = dg;
      goalNode = i;
    }
  }

  if (startNode === -1) startNode = fallbackS;
  if (goalNode === -1) goalNode = fallbackG;
  if (startNode === goalNode) return HALLWAY_NODES[startNode];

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

function computeNextWaypointOnGraph(
  fromPos: THREE.Vector3,
  goalPos: THREE.Vector3,
  perches: THREE.Vector3[],
): THREE.Vector3 {
  if (perches.length === 0) return goalPos;
  const directDist = fromPos.distanceTo(goalPos);
  if (directDist < 12.0 && Math.abs(goalPos.y - fromPos.y) < 1.8) {
    return goalPos;
  }

  const n = perches.length;
  let startIdx = 0;
  let goalIdx = 0;
  let bestStart = Infinity;
  let bestGoal = Infinity;
  for (let i = 0; i < n; i++) {
    const ds = fromPos.distanceTo(perches[i]) + Math.max(0, perches[i].y - fromPos.y - 3.0) * 4.0;
    if (ds < bestStart) {
      bestStart = ds;
      startIdx = i;
    }
    const dg = goalPos.distanceTo(perches[i]);
    if (dg < bestGoal) {
      bestGoal = dg;
      goalIdx = i;
    }
  }

  if (startIdx === goalIdx) {
    return fromPos.distanceTo(perches[goalIdx]) > 3.5 && goalPos.y - fromPos.y > 2.2
      ? perches[goalIdx]
      : goalPos;
  }

  const dist = new Array<number>(n).fill(Infinity);
  const prev = new Array<number>(n).fill(-1);
  const visited = new Array<boolean>(n).fill(false);
  dist[startIdx] = 0;

  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let minD = Infinity;
    for (let i = 0; i < n; i++) {
      if (!visited[i] && dist[i] < minD) {
        minD = dist[i];
        u = i;
      }
    }
    if (u === -1 || u === goalIdx) break;
    visited[u] = true;

    for (let v = 0; v < n; v++) {
      if (visited[v] || u === v) continue;
      const dy = perches[v].y - perches[u].y;
      const d = perches[u].distanceTo(perches[v]);
      if (d <= 30.0 && dy <= 6.5) {
        const weight = d + Math.max(0, dy) * 1.5;
        if (dist[u] + weight < dist[v]) {
          dist[v] = dist[u] + weight;
          prev[v] = u;
        }
      }
    }
  }

  let step = goalIdx;
  if (prev[step] === -1) return goalPos;
  while (prev[step] !== -1 && prev[step] !== startIdx) {
    step = prev[step];
  }
  const hop = perches[step];
  return fromPos.distanceTo(hop) < 3.4 ? perches[goalIdx] : hop;
}

export class BotManager {
  public bots: GorillaBot[] = [];
  private visible = true;

  // Scary Shadow Hunt Horror AI Monster
  public monsterRig: GorillaRig;
  public monsterPos = new THREE.Vector3(0, 1.5, -20.0);
  public monsterVel = new THREE.Vector3();
  public monsterYaw = 0;
  public monsterAlerted = false;
  public monsterAlertTimer = 0;
  public monsterVisible = false;
  private monsterPatrolIndex = 0;
  private monsterHopPhase = 0;
  private monsterHopTimer = 0;
  private monsterGrounded = false;
  private monsterAttackCooldown = 0;
  private monsterRoarCooldown = 0;
  private monsterWisps: THREE.Mesh[] = [];
  private monsterTwitchTime = 0;
  private monsterStuckCheckTimer = 0;
  private monsterLastPos = new THREE.Vector3();

  // Persistent Adaptive AI Learning across rounds (learns player perches, rooms & juke side!)
  private trackedPlayerVel = new THREE.Vector3();
  private prevTrackedPlayerPos = new THREE.Vector3();
  private hasTrackedPlayerPos = false;
  private perchHeat: number[] = new Array<number>(16).fill(0);
  private roomHeat: number[] = new Array<number>(HIDING_ROOMS.length).fill(0);
  private roomSweepCooldown: number[] = new Array<number>(HIDING_ROOMS.length).fill(0);
  private playerJukeBias = 0;

  constructor(scene: THREE.Scene, furTexture?: THREE.Texture) {
    // Normal AI Stars: strictly NO shirt and NO badge!
    for (let i = 0; i < BOT_CONFIGS.length; i++) {
      const cfg = BOT_CONFIGS[i];
      const rig = createGorillaRig(cfg.color, {
        withPointLight: false,
        furTexture,
      });
      rig.root.position.copy(cfg.spawn);
      scene.add(rig.root);

      this.bots.push({
        id: cfg.id,
        name: cfg.name,
        baseColor: cfg.color,
        rig,
        pos: cfg.spawn.clone(),
        vel: new THREE.Vector3(),
        yaw: Math.random() * Math.PI * 2,
        isLava: false,
        hopPhase: Math.random() * Math.PI * 2,
        hopTimer: 0.15 + Math.random() * 0.3,
        wanderAngle: Math.random() * Math.PI * 2,
        tagCooldown: 0,
        grounded: false,
        perchIndex: i % 10,
        perchTimer: 2.5 + i * 0.8,
        stuckTimer: 0,
        lastProgressPos: cfg.spawn.clone(),
        progressCheckTimer: 0.35,
        vaultCooldown: 0,
      });
    }

    // Build Towering Terrifying Shadow Stalker Horror Entity (no shirts/badges)
    this.monsterRig = createGorillaRig(0x050508, {
      withPointLight: true,
      furTexture,
    });
    this.monsterRig.root.scale.set(1.36, 1.5, 1.36);
    this.monsterRig.torsoMesh.scale.set(0.95, 1.12, 0.72); // Gaunt hunched silhouette
    this.monsterRig.furMat.color.setHex(0x060609);
    this.monsterRig.skinMat.color.setHex(0x030305);
    this.monsterRig.handMat.color.setHex(0x2a0508);
    this.monsterRig.handMat.emissive.setHex(0x991b1b);
    this.monsterRig.handMat.emissiveIntensity = 0.95;

    // Blazing crimson demonic eyes
    this.monsterRig.leftEyeMat.color.setHex(0xff1e1e);
    this.monsterRig.leftEyeMat.emissive.setHex(0xff0000);
    this.monsterRig.leftEyeMat.emissiveIntensity = 3.2;
    this.monsterRig.rightEyeMat.color.setHex(0xff1e1e);
    this.monsterRig.rightEyeMat.emissive.setHex(0xff0000);
    this.monsterRig.rightEyeMat.emissiveIntensity = 3.2;

    if (this.monsterRig.lavaLight) {
      this.monsterRig.lavaLight.color.setHex(0xdc2626);
      this.monsterRig.lavaLight.intensity = 2.8;
      this.monsterRig.lavaLight.distance = 16;
    }

    const boneMat = new THREE.MeshStandardMaterial({
      color: 0xd6d3d1,
      emissive: 0x3f0a0a,
      emissiveIntensity: 0.35,
      roughness: 0.65,
      flatShading: true,
    });
    const crimsonCoreMat = new THREE.MeshStandardMaterial({
      color: 0x7f1d1d,
      emissive: 0xef4444,
      emissiveIntensity: 1.5,
      roughness: 0.4,
    });
    const hornMat = new THREE.MeshStandardMaterial({
      color: 0x050507,
      emissive: 0x450a0a,
      emissiveIntensity: 0.65,
      flatShading: true,
    });

    // Exposed glowing crimson chest heart + pale skeletal ribcage bars
    const coreHeart = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), crimsonCoreMat);
    coreHeart.position.set(0, 0.14, -0.17);
    this.monsterRig.bodyPivot.add(coreHeart);

    const ribGeo = new THREE.BoxGeometry(0.42, 0.036, 0.24);
    for (let r = 0; r < 4; r++) {
      const rib = new THREE.Mesh(ribGeo, boneMat);
      rib.position.set(0, 0.25 - r * 0.105, -0.09);
      rib.scale.set(1 - r * 0.11, 1, 1);
      this.monsterRig.bodyPivot.add(rib);
    }

    // Gaunt skull mask, sunken dark jaw, & razor fangs
    const skullMask = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.21, 0.11), boneMat);
    skullMask.position.set(0, 0.01, -0.175);
    this.monsterRig.headGroup.add(skullMask);

    const gapingMouth = new THREE.Mesh(
      new THREE.BoxGeometry(0.17, 0.12, 0.07),
      new THREE.MeshBasicMaterial({ color: 0x020202 }),
    );
    gapingMouth.position.set(0, -0.085, -0.205);
    this.monsterRig.headGroup.add(gapingMouth);

    const fangGeo = new THREE.ConeGeometry(0.018, 0.065, 4);
    for (let t = -2; t <= 2; t++) {
      const topFang = new THREE.Mesh(fangGeo, boneMat);
      topFang.position.set(t * 0.032, -0.042, -0.232);
      topFang.rotation.x = Math.PI;
      this.monsterRig.headGroup.add(topFang);

      if (Math.abs(t) !== 1) {
        const botFang = new THREE.Mesh(fangGeo, boneMat);
        botFang.position.set(t * 0.032, -0.125, -0.23);
        this.monsterRig.headGroup.add(botFang);
      }
    }

    // Crooked jagged shadow horns on head
    const hornGeo = new THREE.ConeGeometry(0.055, 0.34, 5);
    for (const side of [-1, 1] as const) {
      const horn = new THREE.Mesh(hornGeo, hornMat);
      horn.position.set(side * 0.15, 0.24, -0.02);
      horn.rotation.z = -side * 0.42;
      horn.rotation.x = -0.28;
      this.monsterRig.headGroup.add(horn);
    }

    // Jagged dorsal obsidian spines down the back
    const spineGeo = new THREE.ConeGeometry(0.075, 0.38, 4);
    for (let s = 0; s < 4; s++) {
      const sp = new THREE.Mesh(spineGeo, hornMat);
      sp.position.set(0, 0.32 - s * 0.145, 0.22);
      sp.rotation.x = 1.25;
      this.monsterRig.bodyPivot.add(sp);
    }

    // Long blood-tipped claws on both hands
    const clawGeo = new THREE.ConeGeometry(0.016, 0.19, 4);
    const clawMat = new THREE.MeshStandardMaterial({
      color: 0x1c1917,
      emissive: 0x991b1b,
      emissiveIntensity: 0.8,
      roughness: 0.35,
    });
    for (const elbow of [this.monsterRig.leftElbowPivot, this.monsterRig.rightElbowPivot]) {
      for (let c = -1; c <= 1; c++) {
        const claw = new THREE.Mesh(clawGeo, clawMat);
        claw.position.set(c * 0.046, -0.66, -0.075);
        claw.rotation.x = 2.65;
        elbow.add(claw);
      }
    }

    // Orbiting dark shadow wisps around entity
    const wispGeo = new THREE.OctahedronGeometry(0.11, 0);
    const wispMat = new THREE.MeshBasicMaterial({
      color: 0x180408,
      transparent: true,
      opacity: 0.72,
    });
    for (let w = 0; w < 5; w++) {
      const wisp = new THREE.Mesh(wispGeo, wispMat);
      this.monsterRig.root.add(wisp);
      this.monsterWisps.push(wisp);
    }

    this.monsterRig.root.visible = false;
    scene.add(this.monsterRig.root);
  }

  public setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    for (let i = 0; i < this.bots.length; i++) {
      this.bots[i].rig.root.visible = visible;
    }
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setMonsterVisible(visible: boolean) {
    this.monsterVisible = visible;
    this.monsterRig.root.visible = visible;
  }

  public resetMonster() {
    this.monsterPos.set(0, 1.5, -20.0);
    this.monsterVel.set(0, 0, 0);
    this.monsterYaw = 0;
    this.monsterAlerted = false;
    this.monsterAlertTimer = 0;
    this.monsterPatrolIndex = 0;
    this.monsterAttackCooldown = 1.2;
    this.monsterRoarCooldown = 0;
    this.monsterRig.root.position.copy(this.monsterPos);
  }

  private animateMonsterHorrorEffects(dt: number, alerted: boolean) {
    this.monsterTwitchTime += dt;
    // Unsettling head tilt & twitching when hunting
    const twitch =
      Math.sin(this.monsterTwitchTime * (alerted ? 19.0 : 3.2)) * (alerted ? 0.24 : 0.08) +
      (Math.sin(this.monsterTwitchTime * 37.0) > 0.92 ? (alerted ? 0.32 : 0.12) : 0);
    this.monsterRig.headGroup.rotation.z = twitch;
    this.monsterRig.headGroup.rotation.x = alerted ? -0.18 : 0.05;

    for (let w = 0; w < this.monsterWisps.length; w++) {
      const a = this.monsterTwitchTime * (alerted ? 4.4 : 1.8) + w * 1.25;
      const rad = 0.58 + Math.sin(this.monsterTwitchTime * 3.1 + w) * 0.14;
      this.monsterWisps[w].position.set(
        Math.cos(a) * rad,
        0.1 + ((w * 0.25 + this.monsterTwitchTime * 0.5) % 0.9) - 0.3,
        Math.sin(a) * rad,
      );
      this.monsterWisps[w].rotation.y = a * 2;
    }
  }

  public syncServerBots(serverBots: BotSnapshot[], dt: number) {
    const clampedDt = Math.min(dt, 0.05);
    const alpha = 1 - Math.exp(-15 * clampedDt);
    const byId = new Map<string, BotSnapshot>();
    for (let i = 0; i < serverBots.length; i++) {
      byId.set(serverBots[i].id, serverBots[i]);
    }

    for (let i = 0; i < this.bots.length; i++) {
      const bot = this.bots[i];
      const snap = byId.get(bot.id);
      if (!snap) {
        bot.rig.root.visible = false;
        continue;
      }
      bot.rig.root.visible = true;
      if (bot.isLava !== snap.isLava) {
        this.setLava(bot, snap.isLava);
      }

      bot.pos.x += (snap.pos.x - bot.pos.x) * alpha;
      bot.pos.y += (snap.pos.y - bot.pos.y) * alpha;
      bot.pos.z += (snap.pos.z - bot.pos.z) * alpha;

      let diff = snap.yaw - bot.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      bot.yaw += diff * alpha;

      bot.rig.root.position.copy(bot.pos);
      bot.rig.root.rotation.set(0, bot.yaw, 0);

      bot.hopPhase += clampedDt * (bot.isLava ? 13.8 : 10.6);
      const swingL = Math.sin(bot.hopPhase);
      const swingR = Math.sin(bot.hopPhase + Math.PI);
      _fwd.set(-Math.sin(bot.yaw), 0, -Math.cos(bot.yaw));
      _right.set(Math.cos(bot.yaw), 0, -Math.sin(bot.yaw));

      _scratchOff.set(0, -0.32 + Math.max(0, swingL) * 0.28, 0);
      _leftTarget
        .copy(bot.pos)
        .addScaledVector(_right, -0.36)
        .addScaledVector(_fwd, 0.44 + swingL * 0.36)
        .add(_scratchOff);

      _scratchOff.set(0, -0.32 + Math.max(0, swingR) * 0.28, 0);
      _rightTarget
        .copy(bot.pos)
        .addScaledVector(_right, 0.36)
        .addScaledVector(_fwd, 0.44 + swingR * 0.36)
        .add(_scratchOff);

      poseGorillaArmToWorldTarget(bot.rig, 'left', _leftTarget);
      poseGorillaArmToWorldTarget(bot.rig, 'right', _rightTarget);
    }
  }

  public syncRemoteMonster(pos: { x: number; y: number; z: number }, yaw: number, alerted: boolean, dt: number) {
    if (!this.monsterVisible) return;
    const alpha = 1 - Math.exp(-12 * Math.min(dt, 0.05));
    this.monsterPos.lerp(new THREE.Vector3(pos.x, pos.y, pos.z), alpha);
    let diff = yaw - this.monsterYaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this.monsterYaw += diff * alpha;
    this.monsterAlerted = alerted;

    this.monsterRig.root.position.copy(this.monsterPos);
    this.monsterRig.root.rotation.set(0, this.monsterYaw, 0);
    if (this.monsterRig.lavaLight) {
      this.monsterRig.lavaLight.intensity = alerted ? 4.8 : 2.1;
    }

    this.animateMonsterHorrorEffects(dt, alerted);

    this.monsterHopPhase += dt * (alerted ? 15.0 : 6.4);
    _fwd.set(-Math.sin(this.monsterYaw), 0, -Math.cos(this.monsterYaw));
    _right.set(Math.cos(this.monsterYaw), 0, -Math.sin(this.monsterYaw));
    const swingL = Math.sin(this.monsterHopPhase);
    const swingR = Math.sin(this.monsterHopPhase + Math.PI);
    _leftTarget
      .copy(this.monsterPos)
      .addScaledVector(_right, -0.52)
      .addScaledVector(_fwd, 0.65 + swingL * 0.52)
      .add(new THREE.Vector3(0, -0.38 + Math.max(0, swingL) * 0.38, 0));
    _rightTarget
      .copy(this.monsterPos)
      .addScaledVector(_right, 0.52)
      .addScaledVector(_fwd, 0.65 + swingR * 0.52)
      .add(new THREE.Vector3(0, -0.38 + Math.max(0, swingR) * 0.38, 0));
    poseGorillaArmToWorldTarget(this.monsterRig, 'left', _leftTarget);
    poseGorillaArmToWorldTarget(this.monsterRig, 'right', _rightTarget);
  }

  public updateSoloMonster(
    dt: number,
    world: CanopyWorld,
    playerPos: THREE.Vector3,
    playerLoudness: number,
    playerCaught: boolean,
    playerFlashlightOn = false,
    playerSpeed = 0,
  ): { caughtPlayerNow: boolean } {
    let caughtPlayerNow = false;
    if (!this.monsterVisible) return { caughtPlayerNow };
    const clampedDt = Math.min(dt, 0.045);

    this.monsterAttackCooldown = Math.max(0, this.monsterAttackCooldown - clampedDt);
    this.monsterRoarCooldown = Math.max(0, this.monsterRoarCooldown - clampedDt);
    this.monsterHopTimer -= clampedDt;

    // Smart un-stucking: snap toward nearest unobstructed hallway/aisle node instead of blind jitter
    this.monsterStuckCheckTimer += clampedDt;
    if (this.monsterStuckCheckTimer >= 0.45) {
      this.monsterStuckCheckTimer = 0;
      if (this.monsterPos.distanceToSquared(this.monsterLastPos) < 0.25) {
        let bestIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < HALLWAY_NODES.length; i++) {
          const n = HALLWAY_NODES[i];
          const d = this.monsterPos.distanceToSquared(n);
          if (d < bestD && !segmentBlockedByShadowWall(this.monsterPos.x, this.monsterPos.z, n.x, n.z, 0.3)) {
            bestD = d;
            bestIdx = i;
          }
        }
        const safeNode = HALLWAY_NODES[bestIdx];
        this.monsterPos.x = THREE.MathUtils.lerp(this.monsterPos.x, safeNode.x, 0.45);
        this.monsterPos.z = THREE.MathUtils.lerp(this.monsterPos.z, safeNode.z, 0.45);
        this.monsterPatrolIndex = (bestIdx + 1) % HALLWAY_NODES.length;
        this.monsterVel.set(0, 2.5, 0);
      }
      this.monsterLastPos.copy(this.monsterPos);
    }

    // Safe Airlock at Z > 76 in the 176m Shadow Hunt facility
    const inSafeHub = Math.abs(playerPos.x) < 7.0 && playerPos.z > 76.0;

    // Learn player velocity & which hiding rooms the player frequents across rounds
    if (clampedDt > 0.001) {
      if (!this.hasTrackedPlayerPos) {
        this.prevTrackedPlayerPos.copy(playerPos);
        this.hasTrackedPlayerPos = true;
      } else {
        const vx = THREE.MathUtils.clamp((playerPos.x - this.prevTrackedPlayerPos.x) / clampedDt, -13, 13);
        const vz = THREE.MathUtils.clamp((playerPos.z - this.prevTrackedPlayerPos.z) / clampedDt, -13, 13);
        this.trackedPlayerVel.x = this.trackedPlayerVel.x * 0.68 + vx * 0.32;
        this.trackedPlayerVel.z = this.trackedPlayerVel.z * 0.68 + vz * 0.32;
        this.prevTrackedPlayerPos.copy(playerPos);
      }
    }
    for (let rIdx = 0; rIdx < HIDING_ROOMS.length; rIdx++) {
      this.roomHeat[rIdx] *= Math.max(0.95, 1 - clampedDt * 0.012);
      this.roomSweepCooldown[rIdx] = Math.max(0, this.roomSweepCooldown[rIdx] - clampedDt);
      const hr = HIDING_ROOMS[rIdx];
      if (!playerCaught && Math.abs(playerPos.x - hr.cx) < 11.4 && Math.abs(playerPos.z - hr.cz) < 16.4) {
        this.roomHeat[rIdx] = Math.min(10, this.roomHeat[rIdx] + clampedDt * (playerLoudness >= 0.2 ? 1.8 : 0.75));
      }
    }

    const distToPlayer = this.monsterPos.distanceTo(playerPos);
    const hidingInDarkRoom =
      world.isInHidingRoom(playerPos) && !playerFlashlightOn && playerLoudness < 0.30;

    // Monster is blind past 5m (or 2.5m if quietly hidden inside dark room) and hears loudness >= 0.30 (within 2 bars of yellow, yellow, or red!)
    const canSeePlayer =
      !segmentBlockedByShadowWall(this.monsterPos.x, this.monsterPos.z, playerPos.x, playerPos.z, 0.25) &&
      (hidingInDarkRoom ? distToPlayer <= 2.5 : distToPlayer <= 5.0);

    const heardNoise =
      !playerCaught &&
      !inSafeHub &&
      (playerLoudness >= 0.30 || canSeePlayer);

    if (heardNoise) {
      if (!this.monsterAlerted && this.monsterRoarCooldown <= 0) {
        soundEngine.playMonsterRoar();
        this.monsterRoarCooldown = 3.2;
      }
      this.monsterAlerted = true;
      this.monsterAlertTimer = 5.4;
    } else if (this.monsterAlertTimer > 0) {
      this.monsterAlertTimer = Math.max(0, this.monsterAlertTimer - clampedDt);
      if (this.monsterAlertTimer <= 0) {
        this.monsterAlerted = false;
      }
    }

    let navGoal: THREE.Vector3;
    if (this.monsterAlerted && !playerCaught && !inSafeHub) {
      // Predict corridor exit / movement direction to cut off escaping player
      _predGoal.set(
        playerPos.x + this.trackedPlayerVel.x * 0.55,
        playerPos.y,
        playerPos.z + this.trackedPlayerVel.z * 0.55,
      );
      const goal = !segmentBlockedByShadowWall(
        playerPos.x,
        playerPos.z,
        _predGoal.x,
        _predGoal.z,
        0.42,
      )
        ? _predGoal
        : playerPos;
      navGoal = nextHallwayStep(this.monsterPos, goal);
    } else {
      // Patrol learned hot hiding rooms first before random hallway walks!
      let hotRoomIdx = -1;
      let bestHeat = 0.25;
      for (let rIdx = 0; rIdx < HIDING_ROOMS.length; rIdx++) {
        if (this.roomHeat[rIdx] > bestHeat && this.roomSweepCooldown[rIdx] <= 0) {
          bestHeat = this.roomHeat[rIdx];
          hotRoomIdx = rIdx;
        }
      }
      if (hotRoomIdx !== -1) {
        const hr = HIDING_ROOMS[hotRoomIdx];
        _hotCenter.set(hr.cx, 1.5, hr.cz);
        if (this.monsterPos.distanceToSquared(_hotCenter) < 20.0) {
          this.roomSweepCooldown[hotRoomIdx] = 14.0;
        }
        navGoal = nextHallwayStep(this.monsterPos, _hotCenter);
      } else {
        const p = HALLWAY_NODES[this.monsterPatrolIndex % HALLWAY_NODES.length];
        if (this.monsterPos.distanceTo(p) < 3.0) {
          const adj = HALLWAY_EDGES[this.monsterPatrolIndex % HALLWAY_NODES.length];
          this.monsterPatrolIndex = adj[Math.floor(Math.random() * adj.length)];
        }
        navGoal = HALLWAY_NODES[this.monsterPatrolIndex % HALLWAY_NODES.length];
      }
    }

    _toTarget.copy(navGoal).sub(this.monsterPos);
    _toTarget.y = 0;

    if (_toTarget.lengthSq() > 0.04) {
      const desiredYaw = Math.atan2(-_toTarget.x, -_toTarget.z);
      let diff = desiredYaw - this.monsterYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.monsterYaw += diff * Math.min(1, clampedDt * 9.5);
    }

    _fwd.set(-Math.sin(this.monsterYaw), 0, -Math.cos(this.monsterYaw));
    _right.set(Math.cos(this.monsterYaw), 0, -Math.sin(this.monsterYaw));

    this.monsterVel.y -= 15.2 * clampedDt;
    const gh = world.groundHeightAt(this.monsterPos.x, this.monsterPos.z);
    const canPush = this.monsterGrounded || this.monsterPos.y - 0.56 <= gh + 0.25;

    // Shadow Stalker hunts at player speed + 0.15 (10x AI level simulation)
    const refPlayerSpd = Math.max(6.5, Math.min(10.5, playerSpeed));
    const chaseSpeed = this.monsterAlerted ? refPlayerSpd + 0.15 : 5.25;

    if (canPush && this.monsterHopTimer <= 0) {
      this.monsterVel.x = _fwd.x * chaseSpeed;
      this.monsterVel.z = _fwd.z * chaseSpeed;
      this.monsterVel.y = this.monsterAlerted ? 3.2 : 2.6;
      this.monsterHopTimer = this.monsterAlerted ? 0.26 : 0.42;
    } else if (!canPush) {
      this.monsterVel.x = THREE.MathUtils.lerp(this.monsterVel.x, _fwd.x * chaseSpeed, clampedDt * 5.0);
      this.monsterVel.z = THREE.MathUtils.lerp(this.monsterVel.z, _fwd.z * chaseSpeed, clampedDt * 5.0);
    }

    this.monsterGrounded = false;
    const subSteps = 3;
    const subDt = clampedDt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      this.monsterPos.addScaledVector(this.monsterVel, subDt);
      const mHit = world.resolveSphere(this.monsterPos, 0.56, _botNormal, _botContact);
      if (mHit.hit) {
        if (_botNormal.y > 0.45) this.monsterGrounded = true;
        const vn = this.monsterVel.dot(_botNormal);
        if (vn < 0) this.monsterVel.addScaledVector(_botNormal, -vn);
      }
      resolveCircleAgainstShadowWalls(this.monsterPos, 0.56);
      this.monsterPos.y = Math.max(0.56, Math.min(2.5, this.monsterPos.y));
      this.monsterPos.z = Math.min(62.2, this.monsterPos.z);
    }

    if (!playerCaught && !inSafeHub && this.monsterAttackCooldown <= 0 && this.monsterPos.distanceTo(playerPos) < 1.75) {
      caughtPlayerNow = true;
      this.monsterAttackCooldown = 1.5;
    }

    this.monsterRig.root.position.copy(this.monsterPos);
    this.monsterRig.root.rotation.set(0, this.monsterYaw, 0);
    if (this.monsterRig.lavaLight) {
      this.monsterRig.lavaLight.intensity = this.monsterAlerted ? 4.8 : 2.1;
    }

    this.animateMonsterHorrorEffects(clampedDt, this.monsterAlerted);

    this.monsterHopPhase += clampedDt * (this.monsterAlerted ? 15.0 : 6.4);
    const swingL = Math.sin(this.monsterHopPhase);
    const swingR = Math.sin(this.monsterHopPhase + Math.PI);
    _leftTarget
      .copy(this.monsterPos)
      .addScaledVector(_right, -0.52)
      .addScaledVector(_fwd, 0.65 + swingL * 0.52)
      .add(new THREE.Vector3(0, -0.38 + Math.max(0, swingL) * 0.38, 0));
    _rightTarget
      .copy(this.monsterPos)
      .addScaledVector(_right, 0.52)
      .addScaledVector(_fwd, 0.65 + swingR * 0.52)
      .add(new THREE.Vector3(0, -0.38 + Math.max(0, swingR) * 0.38, 0));
    poseGorillaArmToWorldTarget(this.monsterRig, 'left', _leftTarget);
    poseGorillaArmToWorldTarget(this.monsterRig, 'right', _rightTarget);

    return { caughtPlayerNow };
  }

  public resetAll(lavaBotIndex: number | null) {
    this.bots.forEach((bot, i) => {
      const spawn = BOT_CONFIGS[i].spawn;
      bot.pos.copy(spawn);
      bot.vel.set(0, 0, 0);
      bot.tagCooldown = 0.8;
      bot.grounded = false;
      bot.stuckTimer = 0;
      bot.vaultCooldown = 0;
      bot.perchIndex = i % 10;
      bot.perchTimer = 2.0 + i * 0.9;
      bot.lastProgressPos.copy(spawn);
      this.setLava(bot, lavaBotIndex === i);
    });
  }

  public setLava(bot: GorillaBot, isLava: boolean) {
    bot.isLava = isLava;
    setGorillaAppearance(bot.rig, bot.baseColor, isLava);
  }

  public update(
    dt: number,
    world: CanopyWorld,
    playerPos: THREE.Vector3,
    playerIsLava: boolean,
    tagActive: boolean,
    playerSpeed = 0,
    isCompTag = false,
  ) {
    if (!this.visible) return;
    const clampedDt = Math.min(dt, 0.045);
    const perches = world.aiPerches;
    // AI Stars move at normal 1.0x player speed (1.12x in Comp Tag!)
    const tagAiSpeed = Math.max(6.2, Math.min(9.8, playerSpeed)) * (isCompTag ? 1.12 : 1.0);

    // Adaptive AI Learning: track player velocity, favorite perches & juke tendencies
    if (clampedDt > 0.001) {
      if (!this.hasTrackedPlayerPos) {
        this.prevTrackedPlayerPos.copy(playerPos);
        this.hasTrackedPlayerPos = true;
      } else {
        const vx = THREE.MathUtils.clamp((playerPos.x - this.prevTrackedPlayerPos.x) / clampedDt, -13, 13);
        const vz = THREE.MathUtils.clamp((playerPos.z - this.prevTrackedPlayerPos.z) / clampedDt, -13, 13);
        this.trackedPlayerVel.x = this.trackedPlayerVel.x * 0.68 + vx * 0.32;
        this.trackedPlayerVel.z = this.trackedPlayerVel.z * 0.68 + vz * 0.32;
        this.prevTrackedPlayerPos.copy(playerPos);
      }
    }

    let hottestPerchIdx = 0;
    let hottestPerchScore = -1;
    for (let p = 0; p < perches.length && p < this.perchHeat.length; p++) {
      this.perchHeat[p] *= Math.max(0.95, 1 - clampedDt * 0.015);
      if (tagActive && !playerIsLava && playerPos.distanceToSquared(perches[p]) < 110) {
        this.perchHeat[p] = Math.min(10, this.perchHeat[p] + clampedDt * 0.9);
      }
      if (this.perchHeat[p] > hottestPerchScore) {
        hottestPerchScore = this.perchHeat[p];
        hottestPerchIdx = p;
      }
    }

    const pSpd = Math.hypot(this.trackedPlayerVel.x, this.trackedPlayerVel.z);
    if (tagActive && !playerIsLava && pSpd > 1.2) {
      for (let b = 0; b < this.bots.length; b++) {
        if (!this.bots[b].isLava) continue;
        const rx = playerPos.x - this.bots[b].pos.x;
        const rz = playerPos.z - this.bots[b].pos.z;
        const rDist = Math.hypot(rx, rz);
        if (rDist > 1.0 && rDist < 11.0) {
          const cross = (rx * this.trackedPlayerVel.z - rz * this.trackedPlayerVel.x) / (rDist * pSpd);
          this.playerJukeBias = THREE.MathUtils.clamp(
            this.playerJukeBias * 0.985 + cross * clampedDt * 0.45,
            -1,
            1,
          );
        }
      }
    }
    const lavaBotCount = this.bots.filter((b) => b.isLava).length;

    for (let i = 0; i < this.bots.length; i++) {
      const bot = this.bots[i];
      bot.tagCooldown = Math.max(0, bot.tagCooldown - clampedDt);
      bot.vaultCooldown = Math.max(0, bot.vaultCooldown - clampedDt);
      bot.perchTimer -= clampedDt;

      let targetPos: THREE.Vector3 | null = null;
      let targetingPlayer = false;
      let targetVelRef: THREE.Vector3 | null = null;
      let flee = false;

      if (tagActive) {
        if (bot.isLava) {
          let bestDist = Infinity;
          if (!playerIsLava) {
            const d = bot.pos.distanceToSquared(playerPos);
            if (d < bestDist) {
              bestDist = d;
              targetPos = playerPos;
              targetingPlayer = true;
              targetVelRef = this.trackedPlayerVel;
            }
          }
          for (let j = 0; j < this.bots.length; j++) {
            if (j === i || this.bots[j].isLava) continue;
            const d = bot.pos.distanceToSquared(this.bots[j].pos);
            if (d < bestDist) {
              bestDist = d;
              targetPos = this.bots[j].pos;
              targetingPlayer = false;
              targetVelRef = this.bots[j].vel;
            }
          }
        } else {
          let bestDist = Infinity;
          if (playerIsLava) {
            const d = bot.pos.distanceToSquared(playerPos);
            if (d < bestDist) {
              bestDist = d;
              targetPos = playerPos;
              flee = true;
            }
          }
          for (let j = 0; j < this.bots.length; j++) {
            if (j === i || !this.bots[j].isLava) continue;
            const d = bot.pos.distanceToSquared(this.bots[j].pos);
            if (d < bestDist) {
              bestDist = d;
              targetPos = this.bots[j].pos;
              flee = true;
            }
          }
        }
      }

      // Upgraded Graph Wayfinder + Learned Counter-Intercept + Whisker Obstacle Steering
      let navGoal: THREE.Vector3 | null = targetPos;
      let desiredClimbHeight = 0;

      if (perches.length > 0) {
        if (!tagActive) {
          const curPerch = perches[bot.perchIndex % perches.length];
          if (bot.perchTimer <= 0 || bot.pos.distanceToSquared(curPerch) < 4.8) {
            bot.perchIndex = (bot.perchIndex + 1 + (i % 2)) % perches.length;
            bot.perchTimer = 4.2 + Math.random() * 3.0;
          }
          navGoal = computeNextWaypointOnGraph(bot.pos, perches[bot.perchIndex % perches.length], perches);
        } else if (flee && targetPos) {
          if (bot.perchTimer <= 0 || bot.pos.distanceToSquared(perches[bot.perchIndex % perches.length]) < 5.0) {
            let bestScore = -Infinity;
            let bestIdx = bot.perchIndex;
            for (let p = 0; p < perches.length; p++) {
              const perch = perches[p];
              const distFromThreat = perch.distanceTo(targetPos);
              const distFromBot = perch.distanceTo(bot.pos);
              const learnedBonus = (this.perchHeat[p] ?? 0) * 2.2;
              const score = distFromThreat * 1.2 + perch.y * 1.35 + learnedBonus - distFromBot * 0.4;
              if (score > bestScore) {
                bestScore = score;
                bestIdx = p;
              }
            }
            bot.perchIndex = bestIdx;
            bot.perchTimer = 3.0;
          }
          const escapePerch = perches[bot.perchIndex % perches.length];
          if (bot.pos.distanceTo(targetPos) < 11.5) {
            _toTarget.copy(bot.pos).sub(targetPos);
            _toTarget.y = 0;
            if (_toTarget.lengthSq() > 0.01) _toTarget.normalize();
            const hopPerch = computeNextWaypointOnGraph(bot.pos, escapePerch, perches);
            _scratchOff.copy(hopPerch).sub(bot.pos);
            _scratchOff.y = 0;
            if (_scratchOff.lengthSq() > 0.01) _scratchOff.normalize();
            _toTarget.multiplyScalar(0.55).addScaledVector(_scratchOff, 0.78);
            desiredClimbHeight = Math.max(0, hopPerch.y - bot.pos.y);
            navGoal = null;
          } else {
            navGoal = computeNextWaypointOnGraph(bot.pos, escapePerch, perches);
          }
        } else if (targetPos) {
          const distToTgt = bot.pos.distanceTo(targetPos);
          if (
            targetingPlayer &&
            lavaBotCount >= 2 &&
            i % 2 === 1 &&
            hottestPerchScore > 0.75 &&
            distToTgt > 6.5 &&
            distToTgt < 36.0
          ) {
            // Flanking Lava bot cuts off the player's learned favorite escape perch!
            const hotPerch = perches[hottestPerchIdx % perches.length];
            _predGoal.copy(targetPos).multiplyScalar(0.56).addScaledVector(hotPerch, 0.44);
          } else if (targetVelRef) {
            const leadSec = Math.min(0.65, distToTgt * 0.055);
            const rx = targetPos.x - bot.pos.x;
            const rz = targetPos.z - bot.pos.z;
            const lenR = Math.max(1, Math.hypot(rx, rz));
            const latScale =
              targetingPlayer && distToTgt < 11.0
                ? this.playerJukeBias * 1.45 * (1 - distToTgt / 11.0)
                : 0;
            _predGoal.set(
              targetPos.x + targetVelRef.x * leadSec + (-rz / lenR) * latScale,
              targetPos.y,
              targetPos.z + targetVelRef.z * leadSec + (rx / lenR) * latScale,
            );
          } else {
            _predGoal.copy(targetPos);
          }
          navGoal = computeNextWaypointOnGraph(bot.pos, _predGoal, perches);
        }
      }

      if (navGoal) {
        _toTarget.copy(navGoal).sub(bot.pos);
        desiredClimbHeight = Math.max(desiredClimbHeight, navGoal.y - bot.pos.y);
        _toTarget.y = 0;
      } else if (!flee) {
        bot.wanderAngle += (Math.random() - 0.5) * 2.0 * clampedDt;
        const goalX = Math.cos(bot.wanderAngle) * 18;
        const goalZ = Math.sin(bot.wanderAngle) * 18 - 2;
        _toTarget.set(goalX - bot.pos.x, 0, goalZ - bot.pos.z);
      }

      if (Math.hypot(bot.pos.x, bot.pos.z) > 54) {
        _toTarget.x -= bot.pos.x * 0.14;
        _toTarget.z -= bot.pos.z * 0.14;
      }

      if (_toTarget.lengthSq() > 0.04) {
        let desiredYaw = Math.atan2(-_toTarget.x, -_toTarget.z);

        // Dual Whisker Feeler Probes (±34 deg) to curve smoothly around tree trunks & walls
        const checkFeeler = (yawOffset: number) => {
          const a = desiredYaw + yawOffset;
          _whiskerPos.set(
            bot.pos.x - Math.sin(a) * 1.45,
            bot.pos.y + 0.25,
            bot.pos.z - Math.cos(a) * 1.45,
          );
          const h = world.resolveSphere(_whiskerPos, 0.34, _probeNormal, _probeContact);
          return h.hit && Math.abs(_probeNormal.y) < 0.65;
        };

        const leftBlocked = checkFeeler(-0.58);
        const rightBlocked = checkFeeler(0.58);
        if (leftBlocked && !rightBlocked) {
          desiredYaw += 0.62;
        } else if (rightBlocked && !leftBlocked) {
          desiredYaw -= 0.62;
        }

        let diff = desiredYaw - bot.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        bot.yaw += diff * Math.min(1, clampedDt * 9.5);
      }

      _fwd.set(-Math.sin(bot.yaw), 0, -Math.cos(bot.yaw));
      _right.set(Math.cos(bot.yaw), 0, -Math.sin(bot.yaw));

      _probeAhead.copy(bot.pos).addScaledVector(_fwd, 1.15);
      _probeAhead.y += 0.25;
      const aheadHit = world.resolveSphere(_probeAhead, 0.36, _probeNormal, _probeContact);
      const stepObstacleAhead = aheadHit.hit && Math.abs(_probeNormal.y) < 0.72;

      bot.vel.y -= 15.2 * clampedDt;
      bot.hopTimer -= clampedDt;

      const gh = world.groundHeightAt(bot.pos.x, bot.pos.z);
      const nearTerrain = bot.pos.y - 0.42 <= gh + 0.18;
      const canPushOff = bot.grounded || nearTerrain;

      const activeSpeed = tagActive ? tagAiSpeed : 5.6;
      if (canPushOff && bot.hopTimer <= 0) {
        const wantsHighVault = stepObstacleAhead || desiredClimbHeight > 0.9;
        const hopSpeed = activeSpeed * (wantsHighVault ? 1.05 : 0.95 + Math.random() * 0.1);
        const jumpVy = wantsHighVault
          ? Math.min(9.6, 6.9 + desiredClimbHeight * 0.68)
          : 4.8 + Math.random() * 1.2;

        bot.vel.x = _fwd.x * hopSpeed;
        bot.vel.z = _fwd.z * hopSpeed;
        bot.vel.y = jumpVy;
        bot.hopTimer = wantsHighVault ? 0.24 : 0.28 + Math.random() * 0.1;
      } else if (!canPushOff && _toTarget.lengthSq() > 0.25) {
        const airTargetVx = _fwd.x * activeSpeed;
        const airTargetVz = _fwd.z * activeSpeed;
        bot.vel.x = THREE.MathUtils.lerp(bot.vel.x, airTargetVx, clampedDt * 3.4);
        bot.vel.z = THREE.MathUtils.lerp(bot.vel.z, airTargetVz, clampedDt * 3.4);
      }

      bot.grounded = false;
      const subSteps = 3;
      const subDt = clampedDt / subSteps;
      for (let s = 0; s < subSteps; s++) {
        bot.pos.addScaledVector(bot.vel, subDt);

        const radial = Math.hypot(bot.pos.x, bot.pos.z);
        if (radial > 62.0) {
          const nx = -bot.pos.x / radial;
          const nz = -bot.pos.z / radial;
          bot.pos.x = -nx * 62.0;
          bot.pos.z = -nz * 62.0;
          bot.yaw = Math.atan2(-nx, -nz);
        }

        const hit = world.resolveSphere(bot.pos, 0.42, _botNormal, _botContact);
        if (hit.hit) {
          if (_botNormal.y > 0.45) {
            bot.grounded = true;
          }
          const vn = bot.vel.dot(_botNormal);
          if (vn < 0) {
            bot.vel.addScaledVector(_botNormal, -vn);
          }
          if (Math.abs(_botNormal.y) < 0.55 && bot.vaultCooldown <= 0) {
            // Slide cleanly around solid walls/trees instead of vault-clipping through them
            const side = i % 2 === 0 ? 1 : -1;
            const tx = -_botNormal.z * side;
            const tz = _botNormal.x * side;
            bot.vel.x = tx * activeSpeed * 0.72 + _botNormal.x * 1.1;
            bot.vel.z = tz * activeSpeed * 0.72 + _botNormal.z * 1.1;
            bot.yaw = Math.atan2(-bot.vel.x, -bot.vel.z);
            bot.vaultCooldown = 0.24;
          }
        }
      }

      bot.progressCheckTimer -= clampedDt;
      if (bot.progressCheckTimer <= 0) {
        bot.progressCheckTimer = 0.4;
        const movedSq =
          (bot.pos.x - bot.lastProgressPos.x) * (bot.pos.x - bot.lastProgressPos.x) +
          (bot.pos.z - bot.lastProgressPos.z) * (bot.pos.z - bot.lastProgressPos.z);
        bot.lastProgressPos.copy(bot.pos);

        if (movedSq < 0.2) {
          bot.stuckTimer += 0.4;
          if (bot.stuckTimer >= 0.4) {
            bot.vel.y = 8.4;
            bot.yaw += (i % 2 === 0 ? 1 : -1) * 1.15;
            _fwd.set(-Math.sin(bot.yaw), 0, -Math.cos(bot.yaw));
            bot.vel.x = _fwd.x * 6.8;
            bot.vel.z = _fwd.z * 6.8;
            if (bot.stuckTimer >= 1.2 && perches.length > 0) {
              const escapePerch = perches[(bot.perchIndex + 3) % perches.length];
              bot.pos.set(escapePerch.x, escapePerch.y + 0.6, escapePerch.z);
              bot.vel.set(0, 1.5, 0);
              bot.stuckTimer = 0;
            }
            bot.perchTimer = 0;
          }
        } else {
          bot.stuckTimer = 0;
        }
      }

      const spd = bot.vel.length();
      if (spd > 20.0) {
        bot.vel.multiplyScalar(20.0 / spd);
      }

      bot.rig.root.position.copy(bot.pos);
      bot.rig.root.rotation.set(0, bot.yaw, 0);

      bot.hopPhase += clampedDt * (bot.isLava ? 12.2 : 9.6);
      const swingL = Math.sin(bot.hopPhase);
      const swingR = Math.sin(bot.hopPhase + Math.PI);

      _scratchOff.set(0, -0.32 + Math.max(0, swingL) * 0.28, 0);
      _leftTarget
        .copy(bot.pos)
        .addScaledVector(_right, -0.36)
        .addScaledVector(_fwd, 0.44 + swingL * 0.36)
        .add(_scratchOff);

      _scratchOff.set(0, -0.32 + Math.max(0, swingR) * 0.28, 0);
      _rightTarget
        .copy(bot.pos)
        .addScaledVector(_right, 0.36)
        .addScaledVector(_fwd, 0.44 + swingR * 0.36)
        .add(_scratchOff);

      poseGorillaArmToWorldTarget(bot.rig, 'left', _leftTarget);
      poseGorillaArmToWorldTarget(bot.rig, 'right', _rightTarget);
    }
  }
}
