// node --import tsx scripts/body-sweep.ts
// Физическое острие в осях корпуса. Манекен стоит прямо перед бойцом.
import { Vector3 } from 'three';
import { addDummy, heroSpec, newSim, ready, run, setMove } from '../tests/helpers';
import { wrapAngle } from '../src/sim/math';

await ready();
const deg = 180 / Math.PI;
const median = (xs: number[]) => {
  xs.sort((a, b) => a - b);
  return xs.length ? +((xs[(xs.length - 1) >> 1] + xs[xs.length >> 1]) / 2).toFixed(2) : null;
};
for (const walk of [false, true]) for (const release of [false, true]) {
  const trials = [];
  for (let k = 0; k < 8; k++) for (const dir of [1, -1]) for (const hz of [30, 60]) {
    const sim = newSim(7);
    const yaw = Math.PI * k / 4;
    const hero = sim.addFighter(heroSpec(), new Vector3(), yaw, 0, true);
    const a = hero.intent, blade = hero.hands.R!;
    const axis = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const right = new Vector3(-axis.z, 0, axis.x);
    a.swordStick = true;
    run(sim, 1);
    a.aimActive = true;
    a.aimSeq++;
    a.aimX = -0.94 * dir;
    run(sim, 0.5);
    const foe = addDummy(sim, axis.clone().multiplyScalar(1.46), yaw + Math.PI);
    // Курс теперь задаёт левый стик. Шагаем к манекену, чтобы он оставался перед бойцом.
    if (walk) setMove(hero, axis.x, axis.z, 0.42);
    const angle = () => {
      const u = blade.tip.clone().sub(blade.cache.pos);
      return Math.atan2(u.dot(right), u.dot(axis)) * deg * dir;
    };
    const start = angle();
    let contact = -1, after = -Infinity, heldTurn = 0;
    for (let i = 1; i <= 31; i++) {
      if (i === 15 && release) a.aimActive = false;
      if (i <= 14 && i % (60 / hz) === 0) a.aimX = 0.94 * dir * (i / 7 - 1);
      sim.tick();
      if (a.aimActive) heldTurn = Math.max(heldTurn, Math.abs(wrapAngle(hero.motor.heading - yaw)) * deg);
      if (contact < 0 && sim.events.some(e => e.type === 'hit' && e.fighter === foe.id && e.attackKey)) contact = i;
      if (contact > 0 && i > contact) after = Math.max(after, angle());
    }
    const endTurn = Math.abs(wrapAngle(hero.motor.heading - yaw)) * deg;
    trials.push({ start, contact, after, heldTurn, endTurn, arcs: hero.arms.arcsStarted });
    sim.dispose();
  }
  const hits = trials.filter(p => p.contact > 0);
  console.log(JSON.stringify({ walk, release, n: trials.length, starts: trials.filter(p => p.start < -45).length,
    hits: hits.length, past45: hits.filter(p => p.after > 45).length, after: median(hits.map(p => p.after)),
    heldTurn: median(trials.map(p => p.heldTurn)), endTurn: median(trials.map(p => p.endTurn)),
    one: trials.filter(p => p.arcs === 1).length }));
}
