/**
 * Generic mission state machine. Pure logic over a MissionContext, so it is unit-tested
 * without rendering or physics.
 *
 * idle -> running(stage i) -> completed
 *                          -> failed -> retryFromCheckpoint() -> running(checkpoint stage)
 */
import type { MissionContext, MissionDef, MissionStatus, FailReason, MissionStage } from './MissionTypes';

export interface MissionResult {
  missionId: string;
  status: 'completed' | 'failed';
  reason?: FailReason;
  durationMs: number;
}

export class MissionRunner {
  status: MissionStatus = 'idle';
  stageIndex = -1;
  checkpointIndex = 0;
  elapsed = 0;
  failReason: FailReason | null = null;
  /** time spent satisfying a 'reach' objective with holdSeconds */
  holdTimer = 0;
  /** next checkpoint to pass in a race stage */
  raceIndex = 0;
  /** seconds spent in the current stage (race time limits) */
  stageTime = 0;
  private stageStarted = false;
  private blockedShown = false;
  onFinished: ((r: MissionResult) => void) | null = null;

  constructor(readonly def: MissionDef, private ctx: MissionContext) {}

  get stage(): MissionStage | null {
    return this.stageIndex >= 0 ? this.def.stages[this.stageIndex] ?? null : null;
  }
  get timeLeft(): number {
    return Math.max(0, this.def.timeLimitSeconds - this.elapsed);
  }
  /** Time left on the current stage's own clock (timed checkpoint runs), else null. */
  get stageTimeLeft(): number | null {
    const o = this.stage?.objective;
    return o?.type === 'race' && o.timeLimitSeconds ? Math.max(0, o.timeLimitSeconds - this.stageTime) : null;
  }

  start(): void {
    this.status = 'running';
    this.elapsed = 0;
    this.checkpointIndex = 0;
    this.failReason = null;
    this.enterStage(0);
  }

  /** Restart from the last checkpoint after a failure. The timer restarts too. */
  retryFromCheckpoint(): void {
    const idx = this.checkpointIndex;
    const cp = this.def.stages[idx]?.checkpoint;
    this.status = 'running';
    this.failReason = null;
    this.elapsed = 0;
    if (cp) this.ctx.restoreCheckpoint(cp);
    this.enterStage(idx);
  }

  abandon(): void {
    if (this.status !== 'running') return;
    this.fail('abandoned');
  }

  /** External failure (e.g. the player character was killed). */
  failWith(reason: FailReason): void {
    if (this.status !== 'running') return;
    this.fail(reason);
  }

  update(dt: number): void {
    if (this.status !== 'running') return;
    const stage = this.stage;
    if (!stage) return;
    const isCutscene = stage.objective.type === 'cutscene';
    if (!isCutscene) {
      this.elapsed += dt;
      this.stageTime += dt;
    }

    // Fail conditions (not during cutscenes)
    if (!isCutscene) {
      if (this.def.failOnVehicleDestroyed && this.ctx.vehicleDestroyed()) return this.fail('vehicle_destroyed');
      if (this.def.failOnBusted && this.ctx.busted()) return this.fail('busted');
      if (this.elapsed >= this.def.timeLimitSeconds) return this.fail('time_up');
      const o = stage.objective;
      if (o.type === 'race') {
        if (o.timeLimitSeconds && this.stageTime >= o.timeLimitSeconds) return this.fail('time_up');
        if (o.opponent && this.raceIndex < o.checkpoints.length && this.ctx.opponentFinished()) return this.fail('race_lost');
      }
    }

    if (this.objectiveMet(stage, dt)) {
      for (const a of stage.onComplete ?? []) this.ctx.runAction(a);
      const next = this.stageIndex + 1;
      if (next >= this.def.stages.length) {
        this.status = 'completed';
        this.ctx.setObjective('', null);
        this.onFinished?.({ missionId: this.def.id, status: 'completed', durationMs: Math.round(this.elapsed * 1000) });
      } else {
        this.enterStage(next);
      }
    }
  }

  private enterStage(index: number): void {
    this.stageIndex = index;
    this.holdTimer = 0;
    this.blockedShown = false;
    this.raceIndex = 0;
    this.stageTime = 0;
    const stage = this.def.stages[index];
    if (stage.checkpoint) this.checkpointIndex = index;
    for (const a of stage.onStart ?? []) this.ctx.runAction(a);
    const o = stage.objective;
    switch (o.type) {
      case 'cutscene':
        this.ctx.setObjective('', null);
        this.ctx.playCutscene(o.shot, o.lines);
        break;
      case 'enterVehicle':
        this.ctx.setObjective(o.text, this.ctx.location('cellarCar'));
        break;
      case 'reach':
        this.ctx.setObjective(o.text, this.ctx.location(o.target));
        break;
      case 'loseHeat':
        this.ctx.setObjective(o.text, null);
        break;
      case 'race':
        this.ctx.setObjective(`${o.text} · 1/${o.checkpoints.length}`, o.checkpoints[0]);
        break;
    }
    this.stageStarted = true;
  }

  private objectiveMet(stage: MissionStage, dt: number): boolean {
    if (!this.stageStarted) return false;
    const o = stage.objective;
    switch (o.type) {
      case 'cutscene':
        return this.ctx.cutsceneDone();
      case 'enterVehicle':
        return this.ctx.isInMissionVehicle();
      case 'loseHeat':
        return this.ctx.heatLevel() === 0;
      case 'race': {
        const n = o.checkpoints.length;
        if (this.raceIndex >= n) return true;
        const p = this.ctx.playerPosition();
        const c = o.checkpoints[this.raceIndex];
        if (!this.ctx.isInMissionVehicle() || Math.hypot(p.x - c.x, p.z - c.z) > o.radius) return false;
        this.raceIndex++;
        this.ctx.raceCheckpoint(this.raceIndex - 1, n);
        if (this.raceIndex >= n) return true;
        this.ctx.setObjective(`${o.text} · ${this.raceIndex + 1}/${n}`, o.checkpoints[this.raceIndex]);
        return false;
      }
      case 'reach': {
        const p = this.ctx.playerPosition();
        const t = this.ctx.location(o.target);
        const inside = Math.hypot(p.x - t.x, p.z - t.z) <= o.radius && (!o.inVehicle || this.ctx.isInMissionVehicle());
        if (!inside) {
          this.holdTimer = 0;
          this.blockedShown = false;
          return false;
        }
        if (o.requireNoHeat && this.ctx.heatLevel() > 0) {
          if (!this.blockedShown && o.blockedText) {
            this.ctx.runAction({ type: 'notify', text: o.blockedText });
            this.blockedShown = true;
          }
          return false;
        }
        if (o.holdSeconds) {
          if (this.ctx.vehicleSpeedKmh() > 12 && o.inVehicle) {
            this.holdTimer = 0;
            return false;
          }
          this.holdTimer += dt;
          return this.holdTimer >= o.holdSeconds;
        }
        return true;
      }
    }
  }

  private fail(reason: FailReason): void {
    this.status = 'failed';
    this.failReason = reason;
    this.onFinished?.({ missionId: this.def.id, status: 'failed', reason, durationMs: Math.round(this.elapsed * 1000) });
  }
}
