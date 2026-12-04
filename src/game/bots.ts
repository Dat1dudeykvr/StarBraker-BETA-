import * as THREE from 'three';
import {
  createGorillaRig,
  GorillaRig,
  poseGorillaArmToWorldTarget,
  setGorillaAppearance,
} from './gorillaRig';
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
const _scratchOff = new THREE.Vector3();

export class BotManager {
  public bots: GorillaBot[] = [];
  private visible = true;

  constructor(scene: THREE.Scene, furTexture?: THREE.Texture) {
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
        perchIndex: i % 8,
        perchTimer: 2.5 + i * 0.8,
        stuckTimer: 0,
        lastProgressPos: cfg.spawn.clone(),
        progressCheckTimer: 0.35,
        vaultCooldown: 0,
      });
    }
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

  public resetAll(lavaBotIndex: number | null) {
    this.bots.forEach((bot, i) => {
      const spawn = BOT_CONFIGS[i].spawn;
      bot.pos.copy(spawn);
      bot.vel.set(0, 0, 0);
      bot.tagCooldown = 0.8;
      bot.grounded = false;
      bot.stuckTimer = 0;
      bot.vaultCooldown = 0;
      bot.perchIndex = i % 8;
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
    infectionActive: boolean,
  ) {
    if (!this.visible) return;
    const clampedDt = Math.min(dt, 0.045);
    const perches = world.aiPerches;

    for (let i = 0; i < this.bots.length; i++) {
      const bot = this.bots[i];
      bot.tagCooldown = Math.max(0, bot.tagCooldown - clampedDt);
      bot.vaultCooldown = Math.max(0, bot.vaultCooldown - clampedDt);
      bot.perchTimer -= clampedDt;

      // 1. Decide primary goal (hunt / flee / parkour perch)
      let targetPos: THREE.Vector3 | null = null;
      let flee = false;

      if (infectionActive) {
        if (bot.isLava) {
          let bestDist = Infinity;
          if (!playerIsLava) {
            const d = bot.pos.distanceToSquared(playerPos);
            if (d < bestDist) {
              bestDist = d;
              targetPos = playerPos;
            }
          }
          for (let j = 0; j < this.bots.length; j++) {
            if (j === i || this.bots[j].isLava) continue;
            const d = bot.pos.distanceToSquared(this.bots[j].pos);
            if (d < bestDist) {
              bestDist = d;
              targetPos = this.bots[j].pos;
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

      // 2. Smart elevation & perch routing so Stars climb Pagoda, ramps, trees & bridges easily
      let navGoal: THREE.Vector3 | null = targetPos;
      let desiredClimbHeight = 0;

      if (perches.length > 0) {
        if (!infectionActive) {
          // Free roam / Course bots actively hop between scenic perches (Pagoda, Sakura tree, bridges!)
          const curPerch = perches[bot.perchIndex % perches.length];
          if (bot.perchTimer <= 0 || bot.pos.distanceToSquared(curPerch) < 4.8) {
            bot.perchIndex = (bot.perchIndex + 1 + (i % 2)) % perches.length;
            bot.perchTimer = 4.5 + Math.random() * 3.5;
          }
          navGoal = perches[bot.perchIndex % perches.length];
        } else if (flee && targetPos) {
          // Fleeing runners seek high perches away from the chaser!
          if (bot.perchTimer <= 0 || bot.pos.distanceToSquared(perches[bot.perchIndex % perches.length]) < 5.0) {
            let bestScore = -Infinity;
            let bestIdx = bot.perchIndex;
            for (let p = 0; p < perches.length; p++) {
              const perch = perches[p];
              const distFromThreat = perch.distanceTo(targetPos);
              const distFromBot = perch.distanceTo(bot.pos);
              // Prefer elevated spots far from threat but reachable
              const score = distFromThreat * 1.15 + perch.y * 1.35 - distFromBot * 0.45;
              if (score > bestScore) {
                bestScore = score;
                bestIdx = p;
              }
            }
            bot.perchIndex = bestIdx;
            bot.perchTimer = 3.2;
          }
          const escapePerch = perches[bot.perchIndex % perches.length];
          if (bot.pos.distanceTo(targetPos) < 11.5) {
            // Mix direct flee vector with high perch pull
            _toTarget.copy(bot.pos).sub(targetPos);
            _toTarget.y = 0;
            if (_toTarget.lengthSq() > 0.01) _toTarget.normalize();
            _scratchOff.copy(escapePerch).sub(bot.pos);
            _scratchOff.y = 0;
            if (_scratchOff.lengthSq() > 0.01) _scratchOff.normalize();
            _toTarget.multiplyScalar(0.58).addScaledVector(_scratchOff, 0.72);
            desiredClimbHeight = Math.max(0, escapePerch.y - bot.pos.y);
            navGoal = null;
          } else {
            navGoal = escapePerch;
          }
        } else if (targetPos && targetPos.y > bot.pos.y + 1.25) {
          // Chaser needs to climb up to reach an elevated target: route via closest climbable perch/ramp step!
          let bestPerch: THREE.Vector3 | null = null;
          let bestScore = Infinity;
          for (let p = 0; p < perches.length; p++) {
            const perch = perches[p];
            // Only consider perches within climbable step height above the bot
            if (perch.y > bot.pos.y + 4.4) continue;
            const dToTarget = perch.distanceTo(targetPos);
            const dFromBot = perch.distanceTo(bot.pos);
            const score = dToTarget + dFromBot * 0.65;
            if (score < bestScore) {
              bestScore = score;
              bestPerch = perch;
            }
          }
          if (bestPerch && bestPerch.distanceToSquared(bot.pos) > 3.2) {
            navGoal = bestPerch;
          }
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

      // Softly steer inward if near the outer canyon rim
      if (Math.hypot(bot.pos.x, bot.pos.z) > 54) {
        _toTarget.x -= bot.pos.x * 0.14;
        _toTarget.z -= bot.pos.z * 0.14;
      }

      if (_toTarget.lengthSq() > 0.04) {
        const desiredYaw = Math.atan2(-_toTarget.x, -_toTarget.z);
        let diff = desiredYaw - bot.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        bot.yaw += diff * Math.min(1, clampedDt * 8.5);
      }

      _fwd.set(-Math.sin(bot.yaw), 0, -Math.cos(bot.yaw));
      _right.set(Math.cos(bot.yaw), 0, -Math.sin(bot.yaw));

      // 3. Look-ahead obstacle sensor: detect ramps, boulders, Pagoda steps, or tree trunks ahead
      _probeAhead.copy(bot.pos).addScaledVector(_fwd, 1.15);
      _probeAhead.y += 0.25;
      const aheadHit = world.resolveSphere(_probeAhead, 0.36, _probeNormal, _probeContact);
      const stepObstacleAhead = aheadHit.hit && Math.abs(_probeNormal.y) < 0.72;

      // 4. Gravity & Surface-aware Gorilla Hop / Parkour Vault
      bot.vel.y -= 15.2 * clampedDt;
      bot.hopTimer -= clampedDt;

      const gh = world.groundHeightAt(bot.pos.x, bot.pos.z);
      const nearTerrain = bot.pos.y - 0.42 <= gh + 0.18;
      const canPushOff = bot.grounded || nearTerrain;

      const speedMult = bot.isLava ? 1.24 : 1.08;
      if (canPushOff && bot.hopTimer <= 0) {
        const wantsHighVault = stepObstacleAhead || desiredClimbHeight > 0.9;
        const hopSpeed = (wantsHighVault ? 6.6 : 5.6 + Math.random() * 1.4) * speedMult;
        const jumpVy = wantsHighVault
          ? Math.min(9.4, 6.8 + desiredClimbHeight * 0.65)
          : 4.8 + Math.random() * 1.2;

        bot.vel.x = _fwd.x * hopSpeed;
        bot.vel.z = _fwd.z * hopSpeed;
        bot.vel.y = jumpVy;
        bot.hopTimer = wantsHighVault ? 0.28 : 0.32 + Math.random() * 0.12;
      } else if (!canPushOff && _toTarget.lengthSq() > 0.25) {
        // Gentle air steering so bots land cleanly onto ramps, bridges & Pagoda deck!
        const airTargetVx = _fwd.x * 5.8 * speedMult;
        const airTargetVz = _fwd.z * 5.8 * speedMult;
        bot.vel.x = THREE.MathUtils.lerp(bot.vel.x, airTargetVx, clampedDt * 2.8);
        bot.vel.z = THREE.MathUtils.lerp(bot.vel.z, airTargetVz, clampedDt * 2.8);
      }

      bot.pos.addScaledVector(bot.vel, clampedDt);

      // Keep bots inside expanded central clearing (r <= 62m so outer trees stay unreachable)
      const radial = Math.hypot(bot.pos.x, bot.pos.z);
      if (radial > 62.0) {
        const nx = -bot.pos.x / radial;
        const nz = -bot.pos.z / radial;
        bot.pos.x = -nx * 62.0;
        bot.pos.z = -nz * 62.0;
        bot.yaw = Math.atan2(-nx, -nz);
      }

      // 5. Full World Collision & Surface-Grounding (lets bots walk/hop on ANY deck, ramp, or branch!)
      bot.grounded = false;
      const hit = world.resolveSphere(bot.pos, 0.38, _botNormal, _botContact);
      if (hit.hit) {
        if (_botNormal.y > 0.45) {
          bot.grounded = true;
        }
        const vn = bot.vel.dot(_botNormal);
        if (vn < 0) {
          bot.vel.addScaledVector(_botNormal, -vn);
        }
        // Wall / trunk / lip climb vault!
        if (Math.abs(_botNormal.y) < 0.55 && bot.vaultCooldown <= 0) {
          bot.vel.y = Math.max(bot.vel.y, 7.6);
          bot.vel.x = _fwd.x * 5.4 * speedMult + _botNormal.x * 1.4;
          bot.vel.z = _fwd.z * 5.4 * speedMult + _botNormal.z * 1.4;
          bot.vaultCooldown = 0.26;
          bot.hopTimer = 0.22;
        }
      }

      // 6. Progress / Stuck recovery: if blocked in place, leap & steer around obstacle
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
            bot.yaw += (i % 2 === 0 ? 1 : -1) * 0.95;
            _fwd.set(-Math.sin(bot.yaw), 0, -Math.cos(bot.yaw));
            bot.vel.x = _fwd.x * 6.4;
            bot.vel.z = _fwd.z * 6.4;
            bot.stuckTimer = 0;
            // Switch to another perch if stuck too long
            bot.perchTimer = 0;
          }
        } else {
          bot.stuckTimer = 0;
        }
      }

      // Sync speed cap at 20 m/s
      const spd = bot.vel.length();
      if (spd > 20.0) {
        bot.vel.multiplyScalar(20.0 / spd);
      }

      // 7. Sync Composite Star Rig & Swinging Arms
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
