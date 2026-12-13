// Два синтетических пальца против штатного ИИ. Время — секунды симуляции без пауз hitstop.
// LIMIT=30 MISSIONS=1,3,5 node --import tsx scripts/campaign-stick.ts 2 long_sword
// Без MISSIONS — вся кампания. MODE=side повторяет только горизонтальные проводки.
// HOLD=1 удерживает палец на площадке всё время с мечом, в том числе в паузах и на поворотах.
// В этом сценарии свободного пальца для кнопки отбива нет.
// GAP задаёт паузу в тиках после отпускания стика.
// JSONL: по записи на бой и сводка. Движения зависят от хода боя, не от версии игры.
import { TwoThumb } from '../src/input/TwoThumb';
import { CameraRig } from '../src/render/CameraRig';
import { Simulation } from '../src/sim/Simulation';
import { reachableItem } from '../src/sim/ai/AIBrain';
import { DT } from '../src/sim/constants';
import { Encounter } from '../src/sim/encounter/Encounter';
import { MISSIONS } from '../src/sim/encounter/missions';
import type { ItemKind } from '../src/sim/items/profiles';
import { initPhysics } from '../src/sim/physics';

const tries = Number(process.argv[2] ?? 1);
const weapon = (process.argv[3] ?? 'long_sword') as ItemKind;
const limit = Number(process.env.LIMIT ?? 45);
const mode = process.env.MODE ?? 'mixed';
const held = process.env.HOLD === '1';
const gapTicks = Number(process.env.GAP ?? 6);
const ids = process.env.MISSIONS?.split(',').map(Number) ?? MISSIONS.map(m => m.id);
if (!Number.isInteger(gapTicks) || gapTicks < 1 || !Number.isInteger(tries) || tries < 1 || !Number.isFinite(limit) || limit < DT ||
    !['long_sword', 'short_sword', 'hammer'].includes(weapon) || !['mixed', 'side'].includes(mode) ||
    ids.some(id => !MISSIONS.some(m => m.id === id))) throw Error('Проверьте tries, weapon, LIMIT, MODE, GAP и MISSIONS');

// Каждый отрезок — движение пальца по экрану за N тиков, включая паузы в крайних точках.
const horizontal = [[8, 54, 0], [5, 54, 0], [12, -54, 0], [5, -54, 0], [12, 54, 0], [6, 54, 0]];
const vertical = [[11, 0, -54], [7, 0, -54], [11, 0, 54], [6, 0, 54]];
const diagonal = [[11, -39, -39], [5, -39, -39], [12, 39, 39], [6, 39, 39]];
const strokes = mode === 'side' ? [horizontal] : [horizontal, vertical, horizontal, diagonal];

const loop = mode === 'side' ? [[54, 0], [-54, 0]] :
  [[54, 0], [-54, 0], [0, -54], [0, 54], [39, -39], [-39, 39], [-54, 0]];

class Player {
  touches = 0;
  heldTicks = 0;
  private segment = 0;
  private phase = 0;
  pad = new TwoThumb();
  rig = new CameraRig(this.pad.width / this.pad.height);
  start = 0;
  combo = 0;
  nextParry = 0;
  nextPickup = 0;
  windup = 0;
  parryPresses = 0;
  pickupPresses = 0;

  constructor() {
    this.pad.down({ id: 1, x: 110, y: 270, t: 0 });
  }

  release(t: number) {
    const p = this.pad.attackTouch;
    if (p) this.pad.up({ id: 2, x: p.x, y: p.y, t });
  }

  attack(n: number, t: number) {
    const p = this.pad;
    if (n < this.start) return;
    if (!p.attackTouch) {
      p.down({ id: 2, x: p.fixedAimX, y: p.fixedAimY, t });
      this.start = n;
      return;
    }
    if (p.hasAimPad) {
      let x = 0, y = 0, elapsed = n - this.start;
      for (const [ticks, u, v] of strokes[this.combo % strokes.length]) {
        if (elapsed <= ticks) {
          p.move({ id: 2, x: p.fixedAimX + x + (u - x) * elapsed / ticks,
            y: p.fixedAimY + y + (v - y) * elapsed / ticks, t });
          return;
        }
        elapsed -= ticks;
        x = u;
        y = v;
      }
      this.combo++;
    } else if (n - this.start < 5) return; // без оружия — короткий тап
    this.release(t);
    this.start = n + (p.hasAimPad ? gapTicks : 22);
  }

  private holdSword(t: number, close: boolean) {
    const p = this.pad;
    if (!p.attackTouch) {
      this.touches++;
      this.segment = this.phase = 0;
      p.down({ id: 2, t, x: p.fixedAimX - 54, y: p.fixedAimY });
    }
    this.heldTicks++;
    if (!close) return;
    const [x0, y0] = loop[(this.segment + loop.length - 1) % loop.length];
    const [x1, y1] = loop[this.segment];
    const k = Math.min(1, ++this.phase / 14);
    p.move({ id: 2, t, x: p.fixedAimX + x0 + (x1 - x0) * k, y: p.fixedAimY + y0 + (y1 - y0) * k });
    if (this.phase >= 19) {
      this.phase = 0;
      this.segment = (this.segment + 1) % loop.length;
    }
  }

  step(enc: Encounter) {
    const { hero, sim } = enc;
    const hp = hero.pelvisPos(), n = sim.tickCount, t = sim.time * 1000;
    const p = this.pad, w = hero.weaponProfile();
    p.rightMode = !w ? 'gesture' : w.damage === 'cut' ? 'analog' : 'stick';
    const foe = enc.enemies.filter(f => f.status === 'active').sort((a, b) => hero.distTo(a) - hero.distTo(b))[0];
    const range = foe ? hero.distTo(foe) : Infinity;
    const spare = !w && hero.caps.freeHand ? sim.items
      .filter(i => !i.held && !i.unreachable && !i.removed && i.profile.category === 'weapon')
      .sort((a, b) => hp.distanceToSquared(a.cache.pos) - hp.distanceToSquared(b.cache.pos))[0] : null;
    const target = spare?.cache.pos ?? foe?.pelvisPos();
    const gap = !w ? 0.8 : w.kind === 'short_sword' ? 1.12 : 1.4;
    // Ручной разворот, когда соперник сбоку или за спиной. Старая запись
    // рассчитывала на автонаведение. Только события двух стиков, без правок позы.
    const dxFoe = foe ? foe.pelvisPos().x - hp.x : 0, dzFoe = foe ? foe.pelvisPos().z - hp.z : 0;
    const alignment = (dxFoe * Math.sin(hero.motor.heading) + dzFoe * Math.cos(hero.motor.heading)) / Math.max(0.01, range);
    const continuous = held && w?.damage === 'cut';
    const steer = w?.damage === 'cut' && foe && !hero.arms.reachItem && alignment < 0.84 && !hero.arms.isAttacking();
    // Подход, отход, шаг вбок. Фиксированные дистанции для сравнения версий разной длины.
    if (n % 6 === 0 || steer) {
      let x = 0, y = 0;
      if (target && !hero.arms.reachItem) {
        const dx = target.x - hp.x, dz = target.z - hp.z, d = Math.hypot(dx, dz) || 1;
        const forward = spare ? (d > 0.7 ? 0.85 : 0) : d > gap + 0.1 ? Math.min(1, d - gap + 0.35) : d < gap - 0.35 ? -0.53 : 0;
        const side = !spare && d < gap + 0.6 && n % 120 >= 96 ? (n % 240 < 120 ? 0.5 : -0.5) : 0;
        if (continuous) {
          const approach = Math.max(0, forward, alignment < 0.97 ? 0.36 : 0);
          x = approach * dx / d;
          y = approach * dz / d;
        } else {
          x = steer ? 0.35 * dx / d : (forward * dx - side * dz) / d;
          y = steer ? 0.35 * dz / d : (forward * dz + side * dx) / d;
        }
      }
      p.move({ id: 1, x: 110 + x * p.radius, y: 270 + y * p.radius, t });
    }
    // Ждём замах соперника. Более ранняя поза готовности длится разное время.
    this.windup = foe && (foe.arms.wState === 'prep' || foe.arms.fState === 'prep' || foe.arms.kState === 'prep') &&
      range < 2.15 ? this.windup + 1 : 0;
    if (!w && !hero.arms.reachItem && n >= this.nextPickup && reachableItem(sim, hero)?.item.profile.category === 'weapon') {
      this.release(t);
      p.push({ kind: 'pickup', t });
      this.nextPickup = this.start = n + 36;
      this.pickupPresses++;
    } else if (continuous) {
      this.holdSword(t, range <= gap + 0.4);
    } else if (w && n >= this.nextParry && this.windup >= 9) {
      this.release(t);
      p.push({ kind: 'parry', t });
      this.nextParry = n + 56;
      this.start = n + 15;
      this.parryPresses++;
    } else if (steer || hero.arms.reachItem || range > gap + 0.65) this.release(t);
    else this.attack(n, t);

    // Та же нормализация, что в Battle.heroIntent при стандартной чувствительности.
    const i = hero.intent, s = p.stick, a = p.consumeAim(t);
    i.active = s.active;
    i.mag = s.mag;
    if (s.mag > 0) i.dir.set(s.dx, 0, s.dy).normalize();
    i.armed = !p.hasAimPad && p.armed;
    i.swordStick = p.rightMode === 'analog';
    i.aimActive = !!hero.caps.weaponHand && a.active;
    i.aimSpeed = i.aimActive ? a.speed / p.height : 0;
    i.aimX = i.swordStick && a.active ? p.aim.dx * p.aim.mag : 0;
    i.aimY = i.swordStick && a.active ? -p.aim.dy * p.aim.mag : 0;
    i.aimDX = a.dx / p.height;
    i.aimDY = -a.dy / p.height;
    i.aimSpan = a.span;
    i.aimSeq = a.seq;
    this.rig.update(DT, hp, enc.enemies.map(f => f.pelvisPos()), n === 0);
    const cam = this.rig.camera.position;
    i.aimCam = !i.swordStick;
    i.aimCX = cam.x;
    i.aimCY = cam.y;
    i.aimCZ = cam.z;
    for (const c of p.drain()) {
      if (c.kind === 'attack') i.attack = c.dir;
      else if (c.kind === 'parry') i.parry = true;
      else if (c.kind === 'pickup') i.pickup = true;
    }
  }
}

const round = (x: number) => Number(x.toFixed(2));

function fight(m: typeof MISSIONS[number], k: number) {
  const seed = 100 + m.id + k * 17, aiSeed = 100 + m.id + k;
  const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed });
  const enc = Encounter.fromMission(sim, m, { id: 'hero', behavior: 'hero', resilience: 2,
    dominantHand: 'right', equipment: { right: weapon } }, aiSeed);
  enc.start();
  const player = new Player(), hero = enc.hero;
  const counts = { arcs: 0, hitArcs: 0, defendedArcs: 0, misses: 0, weaponHits: 0, heavy: 0, torso: 0, unarmedHits: 0,
    taken: 0, severs: 0, blocks: 0, clashes: 0, parried: 0, parries: 0, disarmed: 0, pickups: 0 };
  let firstContact: number | null = null, firstWeaponHit: number | null = null, firstHitArc: number | null = null;
  let downTicks = 0, enemyParryAttempts = 0, enemySidesteps = 0;
  let snapshot = [...enc.brains.values()];
  let arc: 'miss' | 'defended' | 'hit' | null = null;
  // Одна классификация на активную дугу. Удар по телу имеет приоритет над встречей с защитой.
  function closeArc() {
    if (arc === 'miss') counts.misses++;
    if (arc === 'defended') counts.defendedArcs++;
    if (arc === 'hit') counts.hitArcs++;
    arc = null;
  }
  while (!enc.outcome && sim.tickCount < Math.round(limit / DT)) {
    player.step(enc);
    const hand = hero.caps.weaponHand, item = hand ? hero.hands[hand] : null;
    enc.preTick(DT);
    sim.tick();
    const wave = enc.waveIndex;
    const last = sim.tickCount >= Math.round(limit / DT);
    // В конце волны Encounter заменяет старых противников.
    enc.postTick(DT);
    if (wave !== enc.waveIndex || enc.outcome || last) {
      for (const brain of snapshot) {
        enemyParryAttempts += brain.parriesTried;
        enemySidesteps += brain.sidesteps ?? 0;
      }
      snapshot = [...enc.brains.values()];
    }
    sim.combat.hitstopRequest = 0;
    if (hero.motor.mode === 'fallen' || hero.motor.mode === 'getup') downTicks++;
    // Слабое касание после окончания проводки не записываем на предыдущую дугу.
    if (!item?.activeArc && !sim.events.some(e => e.type === 'disarm' && e.fighter === hero.id)) closeArc();
    for (const e of sim.events) {
      if (e.type === 'arc' && e.fighter === hero.id) {
        closeArc();
        counts.arcs++;
        arc = 'miss';
      }
      if (e.type === 'hit' && e.by === hero.id) {
        firstContact ??= round(sim.time);
        if (e.source === 'weapon') {
          firstWeaponHit ??= round(sim.time);
          counts.weaponHits++;
          if (e.heavy) counts.heavy++;
          if (e.torsoImpact) counts.torso++;
          if (arc) {
            arc = 'hit';
            firstHitArc ??= round(sim.time);
          }
        } else counts.unarmedHits++;
      }
      if (e.type === 'clash' && (e.attacker === hero.id || e.defender === hero.id)) {
        firstContact ??= round(sim.time);
        if (e.kind === 'block') counts.blocks++;
        else if (e.kind === 'clash') counts.clashes++;
        else if (e.defender === hero.id) counts.parries++;
        else counts.parried++;
        if (arc === 'miss') arc = 'defended';
      }
      if (e.type === 'sever' && e.by === hero.id) counts.severs++;
      if ('fighter' in e && e.fighter === hero.id) {
        if (e.type === 'hit') {
          firstContact ??= round(sim.time);
          counts.taken++;
        }
        if (e.type === 'disarm') counts.disarmed++;
        if (e.type === 'pickup') counts.pickups++;
      }
    }
    if (!hero.arms.manualCut) closeArc();
  }
  closeArc();
  sim.dispose();
  return { mission: m.id, seed, aiSeed, weapon, mode, outcome: enc.outcome ?? 'timeout', objective: enc.objectiveDone,
    decision: enc.decisive, touches: player.touches, heldSeconds: round(player.heldTicks * DT),
    enemyParryAttempts, enemySidesteps, wave: enc.waveIndex + 1, duration: round(sim.time), firstContact, firstWeaponHit, firstHitArc, ...counts,
    falls: hero.motor.fallCount, downSeconds: round(downTicks * DT),
    parryPresses: player.parryPresses, pickupPresses: player.pickupPresses };
}

function median(times: (number | null)[]) {
  const a = times.filter((t): t is number => t !== null).sort((x, y) => x - y);
  return a.length ? round((a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2) : null;
}

await initPhysics();
const rows: ReturnType<typeof fight>[] = [];
for (const m of MISSIONS.filter(m => ids.includes(m.id))) {
  for (let k = 0; k < tries; k++) {
    const row = fight(m, k);
    rows.push(row);
    console.log(JSON.stringify(row));
  }
}
const finished = rows.filter(r => r.outcome !== 'timeout');
const sum = (f: (r: typeof rows[number]) => number) => rows.reduce((acc, row) => acc + f(row), 0);
const arcs = sum(r => r.arcs);
console.log(JSON.stringify({ summary: true, weapon, mode, held, tries, limit, gapTicks, fights: rows.length,
  wins: rows.filter(r => r.outcome === 'victory').length, losses: rows.filter(r => r.outcome === 'defeat').length,
  draws: rows.filter(r => r.outcome === 'draw').length, timeouts: rows.length - finished.length,
  medianFinished: median(finished.map(r => r.duration)), medianContact: median(rows.map(r => r.firstContact)),
  medianWeaponHit: median(rows.map(r => r.firstWeaponHit)), withoutWeaponHit: rows.filter(r => r.firstWeaponHit === null).length,
  medianHitArc: median(rows.map(r => r.firstHitArc)), withoutHitArc: rows.filter(r => r.firstHitArc === null).length,
  arcs, hitArcs: sum(r => r.hitArcs), defendedArcs: sum(r => r.defendedArcs), misses: sum(r => r.misses),
  hitsPer10: arcs ? round(10 * sum(r => r.hitArcs) / arcs) : null, blocks: sum(r => r.blocks), clashes: sum(r => r.clashes),
  enemyParryAttempts: sum(r => r.enemyParryAttempts), enemySidesteps: sum(r => r.enemySidesteps),
  parried: sum(r => r.parried), parries: sum(r => r.parries), parryPresses: sum(r => r.parryPresses),
  pickups: sum(r => r.pickups), pickupPresses: sum(r => r.pickupPresses), heavy: sum(r => r.heavy), torso: sum(r => r.torso),
  weaponHits: sum(r => r.weaponHits), severs: sum(r => r.severs), falls: sum(r => r.falls) }));
