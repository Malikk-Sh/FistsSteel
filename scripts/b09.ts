import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { CORE_SEGS } from '../src/sim/body/skeleton';
await initPhysics();
function trial(heroPos: Vector3, heroYaw: number, label: string, height: 0 | 1 | 2) {
  const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
  sim.combat.graceUntil = 0.9;
  const hero = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword' } }, heroPos, heroYaw, 0, true);
  const sb = sim.addFighter({ id: 's', behavior: 'shieldbearer', resilience: 1, dominantHand: 'right', equipment: { left: 'round_shield' } }, new Vector3(0, 0, 0), 0, 1);
  sb.invulnerable = true;
  hero.intent.height = height;
  for (let i = 0; i < 60; i++) sim.tick();
  const ev: string[] = [];
  const toSb = new Vector3().subVectors(sb.pelvisPos(), hero.pelvisPos()).setY(0).normalize();
  for (let i = 0; i < 60; i++) {
    if (i < 24) { hero.intent.active = true; hero.intent.mag = 0.25; hero.intent.dir.copy(toSb); } else { hero.intent.active = false; hero.intent.mag = 0; }
    sim.tick();
    for (const e of sim.events) {
      if (e.type === 'clash') ev.push(`clash:${e.material}`);
      if (e.type === 'hit' && e.fighter === sb.id) ev.push(`hit:${e.seg}${CORE_SEGS.includes(e.seg) ? '(core)' : ''}`);
    }
  }
  console.log(label, ev.join(' ') || '(no contact)');
  sim.dispose();
}
// щитовик смотрит на +Z (yaw 0); щит в левой руке (левый бок = +X)
for (const h of [1, 2] as const) {
  trial(new Vector3(0.25, 0, 2.3), Math.PI, `front h${h}:`, h);
}
trial(new Vector3(-2.3, 0, 0.3), Math.PI / 2, 'open right side:', 1);
trial(new Vector3(2.3, 0, 0.3), -Math.PI / 2, 'shield side:', 1);
