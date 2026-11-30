import { Vector3 } from 'three';
import type { Simulation } from '../Simulation';
import type { Fighter } from '../fighter/Fighter';
import type { Item } from '../items/Item';
import { ARM_CHAIN, LimbSide } from '../body/skeleton';
import { Rng, clamp, wrapAngle, yawOf } from '../math';

type AIState = 'approach' | 'hold' | 'attack' | 'open' | 'retreat' | 'pickup' | 'wait' | 'defend';

const REACTION: Record<number, number> = { 0: 0.36, 1: 0.28, 2: 0.22 };

/**
 * ИИ ведёт бойца тем же «виртуальным пальцем», что и игрок.
 * Решения 8–12 раз в секунду; реакция — на видимую позу и движение оружия соперника.
 */
export class AIBrain {
  readonly f: Fighter;
  readonly sim: Simulation;
  readonly rng: Rng;
  state: AIState = 'wait';
  stateT = 0;
  private nextThink = 0;
  private moveDir = new Vector3(0, 0, 1);
  private moveMag = 0;
  private pressed = false;
  private sideTurnAt = -1;
  private sideTurnSign = 1;
  private attackEnd = 0;
  private seenThreatAt = -10;
  private pickupItem: Item | null = null;
  private pickupBestDist = Infinity;
  private pickupProgressAt = 0;
  private unreachable = new Set<number>();
  private strafeSign = 1;
  /** Разрешение атаковать от координатора группы. */
  allowAttack = true;
  /** Начальная задержка (стойка до первого осмысленного движения). */
  startDelay = 0.6;
  attacksDone = 0;

  constructor(f: Fighter, sim: Simulation, seed: number) {
    this.f = f;
    this.sim = sim;
    this.rng = new Rng(seed);
    this.strafeSign = this.rng.chance(0.5) ? 1 : -1;
  }

  private setState(s: AIState): void {
    this.state = s;
    this.stateT = 0;
  }

  private prepTime(): number {
    const base = this.f.spec.prep ?? 1;
    const style = this.f.info.aiStyle;
    const k = style === 'heavy' ? 1.6 : style === 'fists' ? 0.55 : 1;
    // видимая подготовка: игрок успевает прочитать стойку соперника
    return (0.75 + this.rng.next() * 0.4) * base * k;
  }

  private reach(): number {
    const p = this.f.weaponProfile();
    if (p) return p.reach + 0.55;
    if (this.f.caps.kick !== 'none') return 0.95;
    return 0.75;
  }

  /** Вызывается каждый тик до физики. */
  update(dt: number, t: number): void {
    const f = this.f;
    const it = f.intent;
    this.stateT += dt;
    if (f.status !== 'active') {
      it.active = false;
      it.mag = 0;
      return;
    }
    if (t >= this.nextThink) {
      this.think(t);
      this.nextThink = t + 0.08 + this.rng.next() * 0.04;
    }
    // боковой взмах: резкий поворот ввода
    if (this.sideTurnAt > 0 && t >= this.sideTurnAt && this.pressed) {
      const y = yawOf(this.moveDir.x, this.moveDir.z) + this.sideTurnSign * 1.45;
      this.moveDir.set(Math.sin(y), 0, Math.cos(y));
      this.sideTurnAt = -1;
    }
    it.active = this.pressed;
    it.mag = this.pressed ? this.moveMag : 0;
    it.dir.copy(this.moveDir);
    it.cancelled = false;
    // сближение, отход и подбор — без нового удара
    it.calm = this.state === 'approach' || this.state === 'retreat' || this.state === 'pickup' || this.state === 'open';
  }

  private target(): Fighter | null {
    return this.f.focus;
  }

  private press(dir: Vector3, mag: number): void {
    this.pressed = mag > 0;
    this.moveMag = clamp(mag, 0, 1);
    if (dir.lengthSq() > 1e-6) this.moveDir.copy(dir).setY(0).normalize();
  }

  private release(): void {
    this.pressed = false;
    this.moveMag = 0;
    this.sideTurnAt = -1;
  }

  private think(t: number): void {
    const f = this.f;
    const tgt = this.target();
    if (t < this.startDelay) {
      this.release();
      return;
    }
    if (!tgt) {
      this.release();
      this.setState('wait');
      return;
    }
    const p = f.pelvisPos();
    const tp = tgt.pelvisPos();
    const to = new Vector3(tp.x - p.x, 0, tp.z - p.z);
    const dist = to.length();
    const dirTo = to.clone().normalize();
    const style = f.info.aiStyle;
    const canMove = f.caps.move !== 'none';
    const reaction = REACTION[f.spec.resilience] ?? 0.3;

    // 1) восстановить опору — мотор сам; при падении ждём
    if (f.motor.mode === 'fallen' || f.motor.mode === 'getup') {
      // лёжа: толчок ногой, если соперник рядом
      if (f.motor.mode === 'fallen' && f.caps.kick === 'low' && dist < 1.05 && this.allowAttack) {
        if (this.state !== 'attack') this.startAttack(t, dirTo, style);
        else if (t >= this.attackEnd) {
          this.release();
          this.setState('hold');
        }
        return;
      }
      this.release();
      return;
    }

    // 2) подбор оружия в безопасной паузе
    if (!f.caps.weaponHand && f.caps.freeHand && f.spec.resilience >= 1 && style !== 'fists' && canMove) {
      const item = this.pickCandidate();
      // безопасная пауза: соперник далеко или не готовит удар, а рукоять рядом
      const itemNear = item ? Math.hypot(item.cache.pos.x - p.x, item.cache.pos.z - p.z) < 1.6 : false;
      const threatBusy = tgt.arms.isAttacking() || tgt.arms.isPreparing();
      const safe = dist > 2.2 || tgt.status !== 'active' || (itemNear && !threatBusy);
      if (item && safe) {
        if (this.pickupItem !== item) {
          this.pickupItem = item;
          this.pickupBestDist = Infinity;
          this.pickupProgressAt = t;
        }
        this.setState('pickup');
        const ip = item.cache.pos;
        const d = Math.hypot(ip.x - p.x, ip.z - p.z);
        if (d < this.pickupBestDist - 0.05 || f.arms.reachItem) {
          this.pickupBestDist = Math.min(d, this.pickupBestDist);
          this.pickupProgressAt = t;
        } else if (t - this.pickupProgressAt > 0.8) {
          // недостижимый предмет снимается с выбора
          this.unreachable.add(item.id);
          this.pickupItem = null;
          this.release();
          return;
        }
        if (d < 0.5) {
          this.release();
          if (!f.arms.reachItem) f.intent.pickup = true;
        } else {
          this.press(new Vector3(ip.x - p.x, 0, ip.z - p.z), clamp(d * 0.7, 0.3, 0.9));
        }
        return;
      }
    }
    if (f.caps.weaponHand && f.caps.shieldHand && f.spec.resilience >= 2 && false) {
      // место для сброса щита
    }
    // ветеран без свободной кисти сбрасывает щит ради меча
    if (!f.caps.weaponHand && !f.caps.freeHand && f.caps.canDropShield && this.pickCandidate()) {
      f.intent.drop = true;
    }

    // 3) защита при замеченной подготовке соперника
    const threatSwinging = tgt.arms.isAttacking() || tgt.arms.isPreparing();
    const tReach = tgt.weaponProfile() ? tgt.weaponProfile()!.reach + 0.6 : 0.9;
    if (threatSwinging && dist < tReach + 0.6) {
      if (this.seenThreatAt < 0) this.seenThreatAt = t;
    } else this.seenThreatAt = -1;
    const reactNow = this.seenThreatAt > 0 && t - this.seenThreatAt >= reaction;
    if (reactNow && this.state !== 'attack' && f.caps.weaponHand) {
      // отпускание поднимает меч (отбив) или шаг назад
      const parryChance = [0.25, 0.45, 0.65][f.spec.resilience];
      if (this.pressed && this.rng.chance(parryChance)) {
        this.release();
        this.setState('defend');
        return;
      }
      if (canMove && this.rng.chance(0.5)) {
        this.press(dirTo.clone().multiplyScalar(-1), 0.8);
        this.setState('retreat');
        return;
      }
    }

    if (!canMove) {
      // обездвижен: бьём на месте, если соперник рядом
      if (dist < this.reach() + 0.2 && this.allowAttack && this.state !== 'attack') {
        this.startAttack(t, dirTo, style);
      } else if (this.state === 'attack' && t > this.attackEnd) {
        this.release();
        this.setState('hold');
      } else if (this.state !== 'attack') this.release();
      return;
    }

    // Дистанция начала атаки: удар из стойки переносит корпус вперёд, клинок догоняет по дуге.
    const prof = f.weaponProfile();
    const strikeFrom = prof ? prof.reach + 0.85 : f.caps.kick === 'low' ? 0.85 : f.caps.kick !== 'none' ? 1.15 : 1.05;
    const lowKick = !prof && f.caps.kick === 'low';
    const holdFar = strikeFrom + (lowKick ? 0.1 : 0.55);
    const holdNear = strikeFrom - (prof ? 0.8 : 0.45);
    switch (this.state) {
      case 'wait':
      case 'approach': {
        if (dist > holdFar) {
          // сближение (оружие в готовности)
          this.setState('approach');
          const lateral = new Vector3(-dirTo.z, 0, dirTo.x).multiplyScalar(this.strafeSign * 0.25);
          const spd = style === 'fists' || !prof ? 1 : style === 'heavy' ? 0.55 : 0.7;
          this.press(dirTo.clone().add(lateral), dist > holdFar + 1.5 ? spd : spd * 0.7);
        } else {
          this.release();
          this.setState('hold');
        }
        break;
      }
      case 'hold': {
        // видимая подготовка: оружие поднято, стоим на месте
        this.release();
        if (dist > holdFar + 0.6) {
          this.setState('approach');
        } else if (dist < holdNear && this.stateT > 0.25) {
          // слишком близко — разорвать дистанцию
          this.press(dirTo.clone().multiplyScalar(-1), 0.75);
          this.setState('retreat');
        } else if (!this.allowAttack && dist < strikeFrom + 0.5 && this.stateT > 0.3) {
          // в группе ждущий не лезет под удар: держит дистанцию
          this.press(dirTo.clone().multiplyScalar(-1), 0.5);
          this.setState('retreat');
        } else if (this.stateT > this.prepTime() && this.allowAttack && dist <= strikeFrom + (f.caps.kick === 'low' ? 0.05 : 0.35)) {
          this.startAttack(t, dirTo, style);
        } else if (this.stateT > this.prepTime() * 1.8 && dist > strikeFrom + (lowKick ? 0.05 : 0.35)) {
          // подшагнуть
          this.setState('approach');
        }
        break;
      }
      case 'attack': {
        if (t >= this.attackEnd) {
          this.attacksDone++;
          if (style === 'fists' || !prof) {
            this.release();
            if (dist < holdNear) {
              this.setState('retreat');
              this.press(dirTo.clone().multiplyScalar(-1), 0.7);
            } else this.setState('hold');
          } else {
            // после промаха открывается: клинок опущен, медленный отход
            this.setState('open');
            this.press(dirTo.clone().multiplyScalar(-1), 0.22);
          }
        }
        break;
      }
      case 'open': {
        if (this.stateT > (style === 'heavy' ? 1.0 : 0.6)) {
          if (dist < holdNear + 0.3) {
            this.press(dirTo.clone().multiplyScalar(-1), 0.8);
            this.setState('retreat');
          } else {
            this.release();
            this.setState('hold');
          }
        }
        break;
      }
      case 'retreat': {
        if (this.stateT > 0.55 || dist > strikeFrom) {
          this.release();
          this.setState('hold');
        }
        break;
      }
      case 'defend': {
        this.release();
        if (this.stateT > 0.4) this.setState('hold');
        break;
      }
      case 'pickup': {
        this.pickupItem = null;
        this.setState('hold');
        break;
      }
    }
  }

  private startAttack(t: number, dirTo: Vector3, style: string): void {
    const f = this.f;
    this.setState('attack');
    // направленное движение из стойки = удар
    const jitter = (this.rng.next() - 0.5) * 0.3;
    const y = yawOf(dirTo.x, dirTo.z) + jitter;
    const dir = new Vector3(Math.sin(y), 0, Math.cos(y));
    if (style === 'fists' || !f.caps.weaponHand) {
      this.press(dir, 0.7);
      this.attackEnd = t + 0.22;
      return;
    }
    this.press(dir, style === 'heavy' ? 0.8 : 0.9);
    const prof = f.weaponProfile()!;
    this.attackEnd = t + prof.strikeTime + 0.15;
    // выраженный боковой взмах
    const sideChance = style === 'heavy' ? 0.7 : style === 'veteran' ? 0.5 : 0.55;
    if (this.rng.chance(sideChance)) {
      this.sideTurnAt = t + prof.strikeTime * 0.75;
      this.sideTurnSign = this.rng.chance(0.5) ? 1 : -1;
      this.attackEnd = t + prof.strikeTime * 0.75 + prof.sideTime + 0.1;
    }
  }

  /** Ближайший доступный предмет-оружие. */
  private pickCandidate(): Item | null {
    const f = this.f;
    const p = f.pelvisPos();
    let best: Item | null = null;
    let bd = 3.5;
    for (const it of this.sim.items) {
      if (it.held || it.removed || it.profile.category !== 'weapon' || it.unreachable) continue;
      if (this.unreachable.has(it.id)) continue;
      if (this.sim.time - it.droppedAt < 0.6) continue;
      const ip = it.cache.pos;
      const r = Math.hypot(ip.x, ip.z);
      if (r > this.sim.arena.radius + 0.1) continue;
      const d = Math.hypot(ip.x - p.x, ip.z - p.z);
      if (d < bd) {
        bd = d;
        best = it;
      }
    }
    return best;
  }
}

/** Ближайший свободный предмет в досягаемости кисти (для кнопки «Взять» и ИИ). */
export function reachableItem(sim: Simulation, f: Fighter, maxDist = 1.25): { item: Item; hand: LimbSide } | null {
  const hand = f.caps.freeHand;
  if (!hand) return null;
  const hp = f.rag.seg[ARM_CHAIN[hand][2]].cache.pos;
  const pp = f.pelvisPos();
  let best: Item | null = null;
  let bd = maxDist;
  for (const it of sim.items) {
    if (it.held || it.removed || it.unreachable) continue;
    if (sim.time - it.droppedAt < 0.6 && it.lastHolderId === f.id) continue;
    const ip = it.cache.pos;
    if (Math.hypot(ip.x, ip.z) > sim.arena.radius + 0.05) continue;
    const d = Math.min(Math.hypot(ip.x - pp.x, ip.z - pp.z), ip.distanceTo(hp));
    if (d < bd) {
      bd = d;
      best = it;
    }
  }
  return best ? { item: best, hand } : null;
}

export function angleTo(a: Vector3, b: Vector3): number {
  return Math.abs(wrapAngle(yawOf(a.x, a.z) - yawOf(b.x, b.z)));
}
