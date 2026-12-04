import * as THREE from 'three';
import { soundEngine } from './audio';
import { LocomotionStyle, SurfaceType } from './types';
import { CanopyWorld } from './world';

const VEL_HISTORY_LEN = 6;

export interface HandState {
  planted: boolean;
  held: boolean;
  justPressed: boolean;
  inReach: boolean;
  surface: SurfaceType | null;
  worldPos: THREE.Vector3;
  anchorPoint: THREE.Vector3;
  surfaceNormal: THREE.Vector3;
  restLocalOffset: THREE.Vector3;
  prevVrLocalPos: THREE.Vector3;
  vrVelHistory: THREE.Vector3[];
  vrVelIndex: number;
  vrAvgVelocity: THREE.Vector3;
  slapAnim: number;
  cooldown: number;
}

export interface ImpactEvent {
  position: THREE.Vector3;
  normal: THREE.Vector3;
  surface: SurfaceType;
  intensity: number;
}

export interface DesktopInputState {
  yaw: number;
  pitch: number;
  mouseDeltaX: number;
  mouseDeltaY: number;
  leftDown: boolean;
  rightDown: boolean;
  prevLeftDown: boolean;
  prevRightDown: boolean;
  jumpPressed: boolean;
  keys: Record<string, boolean>;
}

export interface VrControllerSample {
  active: boolean;
  localPos: THREE.Vector3;
  gripping: boolean;
  hapticActuator?: { pulse: (value: number, duration: number) => Promise<boolean> };
}

export interface VrInputFrame {
  headLocalPos: THREE.Vector3;
  headLocalYaw: number;
  left: VrControllerSample;
  right: VrControllerSample;
  moveStickX: number;
  moveStickY: number;
  turnStickX: number;
}

const GRAVITY = 15.2;
const BODY_RADIUS = 0.34;
const HAND_RADIUS = 0.14;
const DESKTOP_REACH = 2.35;
const MAX_SPEED = 20.0;
const MAX_ALTITUDE = 50.0;
const MAX_ARM_TETHER = 1.28;
const VR_JUMP_MULTIPLIER = 1.26;
const VR_MAX_LAUNCH_SPEED = 14.5;

// Pre-allocated scratch math helpers (zero GC in loop)
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _aimDir = new THREE.Vector3();
const _eyeOrigin = new THREE.Vector3();
const _probeOrigin = new THREE.Vector3();
const _probeDir = new THREE.Vector3();
const _hitPoint = new THREE.Vector3();
const _hitNormal = new THREE.Vector3();
const _bodyNormal = new THREE.Vector3();
const _bodyContact = new THREE.Vector3();
const _handNormal = new THREE.Vector3();
const _handContact = new THREE.Vector3();
const _pushDir = new THREE.Vector3();
const _targetRest = new THREE.Vector3();
const _vrWorldHand = new THREE.Vector3();
const _vrLocalDelta = new THREE.Vector3();
const _vrReaction = new THREE.Vector3();
const _vrHeadOffset = new THREE.Vector3();
const _rigQuat = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _wishMove = new THREE.Vector3();

function createHand(side: -1 | 1): HandState {
  const history: THREE.Vector3[] = [];
  for (let i = 0; i < VEL_HISTORY_LEN; i++) {
    history.push(new THREE.Vector3());
  }
  return {
    planted: false,
    held: false,
    justPressed: false,
    inReach: false,
    surface: null,
    worldPos: new THREE.Vector3(side * 0.38, 1.0, -0.45),
    anchorPoint: new THREE.Vector3(),
    surfaceNormal: new THREE.Vector3(0, 1, 0),
    restLocalOffset: new THREE.Vector3(side * 0.36, -0.26, -0.48),
    prevVrLocalPos: new THREE.Vector3(side * 0.3, 1.0, -0.3),
    vrVelHistory: history,
    vrVelIndex: 0,
    vrAvgVelocity: new THREE.Vector3(),
    slapAnim: 0,
    cooldown: 0,
  };
}

export class GorillaLocomotion {
  /** World position of the player's physical torso/body sphere */
  public bodyPos = new THREE.Vector3(0, 10.4, 56.5);
  /** World position of the WebXR local-floor rig origin */
  public rigFloorPos = new THREE.Vector3(0, 9.05, 56.5);
  public velocity = new THREE.Vector3();
  public rigYaw = 0;
  public leftHand: HandState = createHand(-1);
  public rightHand: HandState = createHand(1);
  public grounded = false;
  public speed = 0;
  public altitude = 0;
  public maxAltitude = 0;
  public impactEvents: ImpactEvent[] = [];

  private hasPrevVrSample = { left: false, right: false };
  private snapTurnCooldown = 0;
  private gallopTimer = 0;
  private gallopLeftNext = true;

  public reset(spawnPos = new THREE.Vector3(0, 10.4, 56.5)) {
    this.bodyPos.copy(spawnPos);
    this.rigFloorPos.set(spawnPos.x, Math.max(0, spawnPos.y - 1.35), spawnPos.z);
    this.velocity.set(0, 0, 0);
    this.rigYaw = 0;
    this.leftHand.planted = false;
    this.rightHand.planted = false;
    this.leftHand.slapAnim = 0;
    this.rightHand.slapAnim = 0;
    this.hasPrevVrSample.left = false;
    this.hasPrevVrSample.right = false;
    for (const v of this.leftHand.vrVelHistory) v.set(0, 0, 0);
    for (const v of this.rightHand.vrVelHistory) v.set(0, 0, 0);
    this.leftHand.worldPos.copy(spawnPos).add(new THREE.Vector3(-0.36, -0.26, -0.48));
    this.rightHand.worldPos.copy(spawnPos).add(new THREE.Vector3(0.36, -0.26, -0.48));
  }

  public stepDesktop(
    dt: number,
    world: CanopyWorld,
    input: DesktopInputState,
    locomotionStyle: LocomotionStyle,
    armPowerMultiplier = 1.0,
  ) {
    this.impactEvents.length = 0;
    const clampedDt = Math.min(dt, 0.045);

    this.rigYaw = input.yaw;
    _forward.set(-Math.sin(input.yaw), 0, -Math.cos(input.yaw)).normalize();
    _right.set(Math.cos(input.yaw), 0, -Math.sin(input.yaw)).normalize();

    const cosPitch = Math.cos(input.pitch);
    _aimDir
      .set(
        -Math.sin(input.yaw) * cosPitch,
        Math.sin(input.pitch),
        -Math.cos(input.yaw) * cosPitch,
      )
      .normalize();

    _eyeOrigin.copy(this.bodyPos).add(new THREE.Vector3(0, 0.42, 0));

    const probeHandReach = (side: -1 | 1) => {
      _probeOrigin.copy(_eyeOrigin).addScaledVector(_right, side * 0.24);
      const aimHit = world.raycastAimSurface(_probeOrigin, _aimDir, DESKTOP_REACH, _hitPoint, _hitNormal);
      if (aimHit.hit) {
        return {
          hit: true,
          point: _hitPoint.clone(),
          normal: _hitNormal.clone(),
          surface: aimHit.surface!,
          bounceBoost: aimHit.bounceBoost,
        };
      }

      _probeDir
        .copy(_forward)
        .multiplyScalar(0.55)
        .add(new THREE.Vector3(0, -0.84, 0))
        .normalize();
      const downHit = world.raycastAimSurface(_probeOrigin, _probeDir, 1.95, _hitPoint, _hitNormal);
      if (downHit.hit) {
        return {
          hit: true,
          point: _hitPoint.clone(),
          normal: _hitNormal.clone(),
          surface: downHit.surface!,
          bounceBoost: downHit.bounceBoost,
        };
      }

      return {
        hit: false,
        point: _probeOrigin.clone().addScaledVector(_aimDir, 1.1),
        normal: new THREE.Vector3(0, 1, 0),
        surface: null as SurfaceType | null,
        bounceBoost: 1.0,
      };
    };

    const leftProbe = probeHandReach(-1);
    const rightProbe = probeHandReach(1);
    this.leftHand.inReach = leftProbe.hit;
    this.rightHand.inReach = rightProbe.hit;

    const triggerSlapImpulse = (
      hand: HandState,
      probe: ReturnType<typeof probeHandReach>,
      impulseScale = 1.0,
    ) => {
      if (!probe.hit || !probe.surface) return;
      hand.planted = true;
      hand.anchorPoint.copy(probe.point);
      hand.surfaceNormal.copy(probe.normal);
      hand.surface = probe.surface;
      hand.worldPos.copy(probe.point);
      hand.slapAnim = 1.0;

      const isVerticalWall = Math.abs(probe.normal.y) < 0.48;
      _pushDir.copy(probe.normal).multiplyScalar(isVerticalWall ? 0.76 : 0.72);

      if (isVerticalWall) {
        _pushDir.y += 0.96;
        _pushDir.addScaledVector(_forward, 0.24);
      } else {
        _pushDir.y += 0.58;
        _pushDir.addScaledVector(_forward, 0.94);
        if (_aimDir.y > 0.15) {
          _pushDir.y += _aimDir.y * 0.42;
        }
      }
      _pushDir.normalize();

      const boost = probe.bounceBoost * armPowerMultiplier * impulseScale;
      const impulseMag = (isVerticalWall ? 7.9 : 7.5) * boost;

      if (this.velocity.y < 1.2) {
        this.velocity.y = Math.max(this.velocity.y * 0.25, 0);
      }
      this.velocity.addScaledVector(_pushDir, impulseMag);

      soundEngine.playHandImpact(probe.surface, 0.8 * impulseScale);
      this.impactEvents.push({
        position: probe.point.clone(),
        normal: probe.normal.clone(),
        surface: probe.surface,
        intensity: impulseScale,
      });
    };

    const handleDesktopHand = (
      hand: HandState,
      isDown: boolean,
      wasDown: boolean,
      probe: ReturnType<typeof probeHandReach>,
    ) => {
      hand.cooldown = Math.max(0, hand.cooldown - clampedDt);
      hand.justPressed = isDown && !wasDown;
      hand.held = isDown;

      if (hand.justPressed) {
        hand.slapAnim = 1.0;
        if (probe.hit && probe.surface && hand.cooldown <= 0) {
          hand.cooldown = 0.09;
          triggerSlapImpulse(hand, probe, 1.0);
        }
      }

      if (hand.held && hand.planted) {
        const dist = this.bodyPos.distanceTo(hand.anchorPoint);
        if (dist > MAX_ARM_TETHER + 1.15) {
          hand.planted = false;
        } else {
          hand.worldPos.copy(hand.anchorPoint);

          const dragPullUp = input.mouseDeltaY * 0.022 * armPowerMultiplier;
          const dragPullSide = -input.mouseDeltaX * 0.016 * armPowerMultiplier;
          if (Math.abs(dragPullUp) > 0.001 || Math.abs(dragPullSide) > 0.001) {
            this.velocity.y += THREE.MathUtils.clamp(dragPullUp, -0.45, 0.75);
            this.velocity.addScaledVector(_right, THREE.MathUtils.clamp(dragPullSide, -0.5, 0.5));
          }
        }
      } else {
        hand.planted = false;
        hand.surface = null;
      }
    };

    handleDesktopHand(this.leftHand, input.leftDown, input.prevLeftDown, leftProbe);
    handleDesktopHand(this.rightHand, input.rightDown, input.prevRightDown, rightProbe);

    // Two-handed Power Leap (Spacebar)
    if (input.jumpPressed) {
      const canPush = leftProbe.hit || rightProbe.hit || this.grounded;
      if (canPush) {
        const refProbe = leftProbe.hit ? leftProbe : rightProbe;
        const surface = refProbe.surface ?? 'grass';
        this.leftHand.slapAnim = 1.0;
        this.rightHand.slapAnim = 1.0;
        this.velocity.y = Math.max(this.velocity.y * 0.3, 0) + 8.7 * armPowerMultiplier;
        this.velocity.addScaledVector(_forward, 5.4 * armPowerMultiplier);
        soundEngine.playHandImpact(surface, 1.0);
        this.impactEvents.push({
          position: (refProbe.hit ? refProbe.point : this.bodyPos).clone(),
          normal: refProbe.normal.clone(),
          surface,
          intensity: 1.2,
        });
      }
    }

    // WASD Movement:
    // - In Gorilla Physics mode: triggers rhythmic alternating Left/Right knuckle-gallops when grounded/touching!
    // - In Hybrid + Stick mode: smooth directional walk/run + air control + arm-pushing!
    _wishMove.set(0, 0, 0);
    if (input.keys['KeyW'] || input.keys['ArrowUp']) _wishMove.add(_forward);
    if (input.keys['KeyS'] || input.keys['ArrowDown']) _wishMove.sub(_forward);
    if (input.keys['KeyD'] || input.keys['ArrowRight']) _wishMove.add(_right);
    if (input.keys['KeyA'] || input.keys['ArrowLeft']) _wishMove.sub(_right);

    const anyHandPlanted = this.leftHand.planted || this.rightHand.planted;
    this.gallopTimer = Math.max(0, this.gallopTimer - clampedDt);

    if (_wishMove.lengthSq() > 0.01) {
      _wishMove.normalize();
      if (locomotionStyle === 'hybrid_stick') {
        const accel = this.grounded || anyHandPlanted ? 34.0 : 12.0;
        this.velocity.addScaledVector(_wishMove, accel * armPowerMultiplier * clampedDt);
      } else if (anyHandPlanted || this.grounded) {
        const accel = anyHandPlanted ? 26.0 : 21.0;
        this.velocity.addScaledVector(_wishMove, accel * armPowerMultiplier * clampedDt);

        // Automatic alternating gorilla knuckle-slaps when moving with WASD on surfaces!
        if (this.grounded && this.gallopTimer <= 0 && !input.leftDown && !input.rightDown) {
          this.gallopTimer = 0.24;
          const hand = this.gallopLeftNext ? this.leftHand : this.rightHand;
          const probe = this.gallopLeftNext ? leftProbe : rightProbe;
          this.gallopLeftNext = !this.gallopLeftNext;
          hand.slapAnim = 0.85;
          if (probe.hit && probe.surface) {
            soundEngine.playHandImpact(probe.surface, 0.42);
            this.impactEvents.push({
              position: probe.point.clone(),
              normal: probe.normal.clone(),
              surface: probe.surface,
              intensity: 0.55,
            });
            this.velocity.y = Math.max(this.velocity.y, 1.9 * armPowerMultiplier);
          }
        }
      } else {
        this.velocity.addScaledVector(_wishMove, 2.5 * clampedDt);
      }
    }

    this.integrateBody(clampedDt, world);
    this.rigFloorPos.set(this.bodyPos.x, this.bodyPos.y - 1.35, this.bodyPos.z);

    // Animate unplanted desktop hands smoothly
    const animateDesktopHand = (hand: HandState, side: -1 | 1) => {
      hand.slapAnim = Math.max(0, hand.slapAnim - clampedDt * 5.5);
      if (!hand.planted) {
        _targetRest
          .copy(this.bodyPos)
          .addScaledVector(_right, side * 0.34)
          .addScaledVector(_forward, 0.48 + hand.slapAnim * 0.55)
          .add(
            new THREE.Vector3(
              0,
              -0.22 -
                hand.slapAnim * 0.28 +
                Math.sin(performance.now() * 0.004 + side) * 0.025,
              0,
            ),
          );
        if (hand.slapAnim > 0.1) {
          _targetRest.addScaledVector(_aimDir, hand.slapAnim * 0.5);
        }
        hand.worldPos.lerp(_targetRest, 1 - Math.exp(-18 * clampedDt));
      }
    };
    animateDesktopHand(this.leftHand, -1);
    animateDesktopHand(this.rightHand, 1);

    input.prevLeftDown = input.leftDown;
    input.prevRightDown = input.rightDown;
    input.jumpPressed = false;
  }

  public stepVr(
    dt: number,
    world: CanopyWorld,
    vrInput: VrInputFrame,
    locomotionStyle: LocomotionStyle,
    armPowerMultiplier = 1.0,
  ) {
    this.impactEvents.length = 0;
    const clampedDt = Math.min(dt, 0.045);

    // 1. Meta Quest Right Thumbstick Comfort Snap Turn (45 deg)
    this.snapTurnCooldown = Math.max(0, this.snapTurnCooldown - clampedDt);
    if (Math.abs(vrInput.turnStickX) > 0.62) {
      if (this.snapTurnCooldown <= 0) {
        this.rigYaw -= Math.sign(vrInput.turnStickX) * (Math.PI / 4);
        this.snapTurnCooldown = 0.28;
      }
    } else if (Math.abs(vrInput.turnStickX) < 0.25) {
      this.snapTurnCooldown = 0;
    }

    _rigQuat.setFromAxisAngle(_up, this.rigYaw);

    // Align bodyPos with actual Quest HMD position inside playerRig
    _vrHeadOffset.copy(vrInput.headLocalPos).applyQuaternion(_rigQuat);
    this.bodyPos.set(
      this.rigFloorPos.x + _vrHeadOffset.x,
      this.rigFloorPos.y + Math.max(0.45, vrInput.headLocalPos.y - 0.18),
      this.rigFloorPos.z + _vrHeadOffset.z,
    );

    // 2. Process Left & Right Touch Controllers in Exact World Space
    const processVrHand = (
      hand: HandState,
      sample: VrControllerSample,
      key: 'left' | 'right',
    ) => {
      hand.cooldown = Math.max(0, hand.cooldown - clampedDt);
      if (!sample.active) {
        hand.planted = false;
        hand.inReach = false;
        return;
      }

      // Exact world position matching rendered controller inside playerRig
      _vrWorldHand.copy(sample.localPos).applyQuaternion(_rigQuat).add(this.rigFloorPos);

      // Update 6-frame rolling velocity buffer in rig-local space
      if (this.hasPrevVrSample[key]) {
        _vrLocalDelta.copy(sample.localPos).sub(hand.prevVrLocalPos);
        const slot = hand.vrVelHistory[hand.vrVelIndex];
        slot.copy(_vrLocalDelta).divideScalar(Math.max(0.004, clampedDt));
        hand.vrVelIndex = (hand.vrVelIndex + 1) % VEL_HISTORY_LEN;
      } else {
        this.hasPrevVrSample[key] = true;
      }
      hand.prevVrLocalPos.copy(sample.localPos);

      hand.vrAvgVelocity.set(0, 0, 0);
      for (let i = 0; i < VEL_HISTORY_LEN; i++) {
        hand.vrAvgVelocity.add(hand.vrVelHistory[i]);
      }
      hand.vrAvgVelocity.divideScalar(VEL_HISTORY_LEN);

      // Rotate averaged local controller velocity into world space
      _vrReaction.copy(hand.vrAvgVelocity).applyQuaternion(_rigQuat);

      // Resolve hand sphere against world surfaces
      const probePos = _vrWorldHand.clone();
      const res = world.resolveSphere(probePos, HAND_RADIUS, _handNormal, _handContact);
      hand.inReach = res.hit;

      if (res.hit && res.surface) {
        const wasPlanted = hand.planted;
        hand.planted = true;
        hand.surface = res.surface;
        hand.surfaceNormal.copy(_handNormal);
        hand.worldPos.copy(probePos);

        // Push bodyPos / rigFloorPos out along penetration so hand cannot sink through floor/walls
        const penPushX = probePos.x - _vrWorldHand.x;
        const penPushY = probePos.y - _vrWorldHand.y;
        const penPushZ = probePos.z - _vrWorldHand.z;
        this.bodyPos.x += penPushX * 0.55;
        this.bodyPos.y += penPushY * 0.55;
        this.bodyPos.z += penPushZ * 0.55;

        const swingSpeed = _vrReaction.length();

        if (!wasPlanted && hand.cooldown <= 0) {
          hand.anchorPoint.copy(_handContact);
          hand.cooldown = 0.065;
          soundEngine.playHandImpact(res.surface, Math.min(1, Math.max(0.25, swingSpeed / 4.2)));
          this.impactEvents.push({
            position: _handContact.clone(),
            normal: _handNormal.clone(),
            surface: res.surface,
            intensity: Math.min(1.2, Math.max(0.45, swingSpeed / 4.5)),
          });
          if (sample.hapticActuator) {
            void sample.hapticActuator.pulse(Math.min(0.95, 0.25 + swingSpeed * 0.14), 45);
          }
        }

        // Authentic Gorilla Tag Reaction Launch:
        // Pushing hand down/back against surface transfers inverse velocity to body!
        const gripBonus = sample.gripping ? 1.15 : 1.0;
        const launchScale = VR_JUMP_MULTIPLIER * res.bounceBoost * armPowerMultiplier * gripBonus;

        // Project reaction: push opposite to controller swing
        const desiredVx = -_vrReaction.x * launchScale;
        const desiredVy = -_vrReaction.y * launchScale;
        const desiredVz = -_vrReaction.z * launchScale;

        if (swingSpeed > 0.18) {
          const blend = sample.gripping ? 0.78 : 0.66;
          const nextVx = THREE.MathUtils.lerp(this.velocity.x, desiredVx, blend);
          const nextVy = THREE.MathUtils.lerp(this.velocity.y, desiredVy, blend);
          const nextVz = THREE.MathUtils.lerp(this.velocity.z, desiredVz, blend);

          const mag = Math.hypot(nextVx, nextVy, nextVz);
          if (mag > VR_MAX_LAUNCH_SPEED) {
            const s = VR_MAX_LAUNCH_SPEED / mag;
            this.velocity.set(nextVx * s, nextVy * s, nextVz * s);
          } else {
            this.velocity.set(nextVx, nextVy, nextVz);
          }
        } else if (sample.gripping) {
          // Holding grip while planted on a wall/branch holds you steadily!
          this.velocity.multiplyScalar(0.75);
        }
      } else {
        hand.planted = false;
        hand.surface = null;
        hand.worldPos.copy(_vrWorldHand);
      }
    };

    processVrHand(this.leftHand, vrInput.left, 'left');
    processVrHand(this.rightHand, vrInput.right, 'right');

    // 3. Optional Meta Quest Left Thumbstick Hybrid Locomotion (when Hybrid + Stick is active)
    if (
      locomotionStyle === 'hybrid_stick' &&
      (Math.abs(vrInput.moveStickX) > 0.14 || Math.abs(vrInput.moveStickY) > 0.14)
    ) {
      const totalYaw = this.rigYaw + vrInput.headLocalYaw;
      _forward.set(-Math.sin(totalYaw), 0, -Math.cos(totalYaw)).normalize();
      _right.set(Math.cos(totalYaw), 0, -Math.sin(totalYaw)).normalize();
      _wishMove
        .set(0, 0, 0)
        .addScaledVector(_forward, -vrInput.moveStickY)
        .addScaledVector(_right, vrInput.moveStickX);
      if (_wishMove.lengthSq() > 0.01) {
        _wishMove.normalize();
        const accel = this.grounded ? 30.0 : 12.0;
        this.velocity.addScaledVector(_wishMove, accel * armPowerMultiplier * clampedDt);
      }
    }

    // 4. Integrate body physics and keep rigFloorPos synced beneath Quest HMD
    this.integrateBody(clampedDt, world);
    this.rigFloorPos.set(
      this.bodyPos.x - _vrHeadOffset.x,
      this.bodyPos.y - Math.max(0.45, vrInput.headLocalPos.y - 0.18),
      this.bodyPos.z - _vrHeadOffset.z,
    );
  }

  private integrateBody(dt: number, world: CanopyWorld) {
    const anyPlanted = this.leftHand.planted || this.rightHand.planted;

    const gravScale = anyPlanted && this.velocity.y < 0 ? 0.32 : 1.0;
    this.velocity.y -= GRAVITY * gravScale * dt;

    const drag = this.grounded ? 5.2 : 0.16;
    const damp = Math.max(0, 1 - drag * dt);
    this.velocity.x *= damp;
    this.velocity.z *= damp;

    const spd = this.velocity.length();
    if (spd > MAX_SPEED) {
      this.velocity.multiplyScalar(MAX_SPEED / spd);
    }

    const subSteps = 2;
    const subDt = dt / subSteps;
    this.grounded = false;

    for (let s = 0; s < subSteps; s++) {
      this.bodyPos.addScaledVector(this.velocity, subDt);

      const radial = Math.hypot(this.bodyPos.x, this.bodyPos.z);
      if (radial > 68.5) {
        const nx = -this.bodyPos.x / radial;
        const nz = -this.bodyPos.z / radial;
        this.bodyPos.x = -nx * 68.5;
        this.bodyPos.z = -nz * 68.5;
        const vDot = this.velocity.x * nx + this.velocity.z * nz;
        if (vDot < 0) {
          this.velocity.x -= nx * vDot * 1.1;
          this.velocity.z -= nz * vDot * 1.1;
        }
      }

      const bodyHit = world.resolveSphere(this.bodyPos, BODY_RADIUS, _bodyNormal, _bodyContact);
      if (bodyHit.hit) {
        if (_bodyNormal.y > 0.45) {
          this.grounded = true;
        }
        const vDotN = this.velocity.dot(_bodyNormal);
        if (vDotN < 0) {
          this.velocity.addScaledVector(_bodyNormal, -vDotN * 1.02);
          if (_bodyNormal.y > 0.55) {
            this.velocity.x *= 0.94;
            this.velocity.z *= 0.94;
          }
        }
      }
    }

    const gh = world.groundHeightAt(this.bodyPos.x, this.bodyPos.z);
    const maxBodyY = gh + BODY_RADIUS + MAX_ALTITUDE;
    if (this.bodyPos.y > maxBodyY) {
      this.bodyPos.y = maxBodyY;
      if (this.velocity.y > 0) {
        this.velocity.y = 0;
      }
    }

    this.speed = this.velocity.length();
    const altitude = Math.min(MAX_ALTITUDE, Math.max(0, this.bodyPos.y - gh - BODY_RADIUS));
    this.altitude = altitude;
    if (altitude > this.maxAltitude) {
      this.maxAltitude = altitude;
    }
  }
}
