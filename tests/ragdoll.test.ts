import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3, Quaternion, Texture } from 'three';
import { ready, newSim, heroSpec, spec, setMove, release, run } from './helpers';
import { BattleClock } from '../src/app/Impact';
import { FighterView } from '../src/render/FighterView';
import { Encounter } from '../src/sim/encounter/Encounter';
import { JOINTS, JointAngles, limitTarget } from '../src/sim/body/JointLimits';
import { SEG_IDS } from '../src/sim/body/skeleton';
import { BendHistory, makeTwoBoneResult, solveTwoBone } from '../src/sim/body/ik';
import { frameToIntent, intentToFrame, makeIntent } from '../src/sim/fighter/Intent';
import { DT } from '../src/sim/constants';
import type { Simulation, SimEvent } from '../src/sim/Simulation';
import type { Fighter } from '../src/sim/fighter/Fighter';

beforeAll(ready);
const make = (opponents = 1, waves = 1, passive = true) => {
  const sim = newSim(7);
  const enc = new Encounter(sim, {
    hero: heroSpec(), waves: Array.from({length: waves}, () => ({
      enemies: Array.from({length: opponents}, () => spec('swordsman', 0, { right: 'long_sword' })),
    })),
    maxAttackers: 2, seed: 7, passiveEnemies: passive, practice: !opponents,
  });
  enc.start();
  enc.hero.followNearest = enc.hero.intent.swordStick = true;
  return enc;
};

function excess(f: Fighter) {
  let max = 0;
  const reading = new JointAngles();
  for (const id of SEG_IDS) {
    const s = f.rag.seg[id];
    if (id === 'pelvis' || !s.joint || !s.def.parent) continue;
    const parent = s.pieceParent ?? f.rag.seg[s.def.parent].cache;
    max = Math.max(max, reading.measure(JOINTS[id], parent.rot, s.cache.rot).excess);
  }
  return max;
}

describe('Stage 7 · local constraints and IK', () => {
  it('projects both hemispheres into each joint envelope, mirrors the two sides', () => {
    const read = new JointAngles();
    for (const p of Object.values(JOINTS)) {
      for (let i=0; i<36; i++) {
        const axis = new Vector3(Math.sin(i), Math.cos(i * 2), 0.6).normalize();
        const q = new Quaternion().setFromAxisAngle(axis, i * Math.PI / 18);
        const neg = new Quaternion(-q.x,-q.y,-q.z,-q.w);
        limitTarget(p,q); limitTarget(p,neg);
        expect(read.read(p,q).excess).toBeLessThan(1e-6);
        expect(q.angleTo(neg)).toBeLessThan(1e-6);
      }
    }
    const x = new Quaternion(1,0,0,0), opposite = new Quaternion(-1,0,0,0);
    limitTarget(JOINTS.head,x);
    limitTarget(JOINTS.head,opposite);
    expect(x.angleTo(opposite)).toBeLessThan(1e-6);
    expect(JOINTS.thighL.z[1]).toBe(-JOINTS.thighR.z[0]);
    expect(JOINTS.handR.twist[0]).toBe(-JOINTS.handL.twist[1]);
  });

  it('transports the elbow and knee planes across a singular pole and handles unreachable targets', () => {
    for (const sign of [-1,1]) {
      const out = makeTwoBoneResult(), history = new BendHistory(), origin = new Vector3();
      const last = new Quaternion();
      for (let n=-20; n<=20; n++) {
        solveTwoBone(origin,new Vector3(n * 0.0001,0,1.3),0.4,0.36,new Vector3(0,0,1),sign,out,history);
        if (n > -20) expect(last.angleTo(out.upper)).toBeLessThan(0.56);
        expect(out.reached).toBe(false);
        expect(out.end.length()).toBeLessThan(0.76);
        last.copy(out.upper);
      }
      solveTwoBone(origin,origin,0.4,0.36,origin,sign,out,history);
      expect(out.reached).toBe(false);
      expect(out.mid.distanceTo(out.end)).toBeCloseTo(0.36);
    }
  });

  it('keeps the distal hinge attached to a separated piece and leaves the broken link free', () => {
    const enc = make(0), f = enc.hero;
    const chain = f.rag.seg;
    f.rag.severMid('thighL',0.5);
    expect(chain.shinL.pieceParent).toBe(f.rag.pieces[0].cache);
    expect(chain.shinL.joint?.isValid()).toBe(true);
    f.rag.sever('upperArmR');
    expect(chain.upperArmR.joint).toBeNull();
    expect(chain.foreArmR.joint?.isValid()).toBe(true);
    chain.footL.cache.body.applyTorqueImpulse({x:0.1,y:0.18,z:0.1},true);
    run(enc.sim,2);
    expect(chain.shinL.cache.pos.distanceTo(f.rag.pieces[0].cache.pos)).toBeLessThan(0.48);
    enc.sim.dispose();
  });
});

describe.each([30,60,120])('Stage 7 · dynamic support at %i Hz', hz => {
  function advance(scene: Simulation | Encounter, seconds: number, each?: (events: SimEvent[])=>void) {
    const clock = new BattleClock();
    const enc = scene instanceof Encounter ? scene : null;
    const sim = scene instanceof Encounter ? scene.sim : scene;
    const start = sim.tickCount;
    for (let i=0; i<Math.round(hz*seconds); i++) {
      clock.advance(1/hz, () => {
        enc?.preTick(DT);
        sim.tick();
        enc?.postTick(DT);
        each?.(sim.events);
      });
    }
    expect(sim.tickCount - start).toBe(Math.round(seconds/DT));
  }

  for (const n of [0,1]) it('60 seconds with ' + n + ' passive opponents', () => {
    const enc = make(n);
    advance(enc,2);
    const start = enc.sim.fighters.map(f=>f.pelvisPos().clone());
    const last = start.map(p=>p.clone()), path = start.map(()=>0);
    let steps = 0, max = 0;
    advance(enc,60,events=>{
      steps += events.filter(e=>e.type === 'step').length;
      enc.sim.fighters.forEach((f,i)=>{
        const p = f.pelvisPos();
        max = Math.max(max,Math.hypot(p.x - start[i].x,p.z - start[i].z));
        path[i] += Math.hypot(p.x - last[i].x,p.z - last[i].z);
        last[i].copy(p);
      });
    });
    expect(steps).toBe(0);
    expect(max).toBeLessThan(0.02);
    expect(Math.max(...path)).toBeLessThan(0.4);
    for (const f of enc.sim.fighters) {
      expect(f.motor.idle.active).toBe(true);
      expect(f.motor.pelvis.body.isDynamic()).toBe(true);
      expect(f.motor.pelvis.body.isSleeping()).toBe(false);
    }
    enc.sim.dispose();
  }, 20000);

  it('stop, turn and external shove', () => {
    const enc = make(0), f = enc.hero;
    advance(enc,2);
    expect(f.motor.idle.active).toBe(true);
    const start = f.pelvisPos().clone();
    setMove(f,1,0);
    advance(enc,1);
    expect(f.pelvisPos().distanceTo(start)).toBeGreaterThan(1);
    setMove(f,-1,0);
    advance(enc,0.5);
    expect(f.motor.fallCount).toBe(0);
    release(f);
    advance(enc,4);
    expect(enc.sim.tickCount).toBe(450);
    expect(f.motor.idle.active).toBe(true);
    f.rag.seg.chest.cache.body.applyImpulse({x:0,y:0,z:100},true);
    advance(enc,1/30);
    expect(f.motor.idle.active).toBe(false);
    enc.sim.dispose();
  });

  it.each([[42,0],[-42,0],[0,42],[0,-42]])('fall with impulse (%i,%i) settles inside stops', (x,z)=>{
    const enc = make(0), f = enc.hero;
    advance(enc,2);
    f.motor.noGetup = true;
    f.motor.setMode('fallen');
    f.rag.seg.chest.cache.body.applyImpulse({x,y:0,z},true);
    let peak = 0, lastSecond = 0, frameJump = 0, ticks = 0;
    advance(enc,5,()=>{
      if (++ticks > 240) lastSecond = Math.max(lastSecond,excess(f));
      for (const id of ['head','chest','footL','footR','handL','handR'] as const) {
        const s = f.rag.seg[id];
        frameJump = Math.max(frameJump,s.cache.rot.angleTo(s.cache.prevRot));
        peak = Math.max(peak,s.cache.rot.angleTo(f.rag.seg[s.def.parent!].cache.rot));
      }
    });
    expect(peak).toBeLessThan(2.8);
    expect(frameJump).toBeLessThan(Math.PI/3);
    expect(lastSecond).toBeLessThan(Math.PI/180);
    expect(excess(f)).toBeLessThan(0.035);
    enc.sim.dispose();
  });

  it('partial release, real cut, wall fall and recovery', ()=>{
    const sim = newSim(2);
    const f = sim.addFighter(heroSpec(),new Vector3(5.2,0,0),-Math.PI/2,0,true);
    f.intent.swordStick = sim.partialCuts = true;
    advance(sim,2);
    sim.queueBench(f,{kind:'partial',seg:'foreArmL',anatomy:true});
    sim.tick();
    expect(f.partial?.seg).toBe('foreArmL');
    sim.combat.forceSever(f,'foreArmL');
    sim.tick();
    expect(f.motor.idle.active).toBe(false);
    f.motor.setMode('fallen');
    f.rag.seg.chest.cache.body.applyImpulse({x:42,y:0,z:0},true);
    advance(sim,10);
    expect(f.motor.modeLog.some(row=>row.to==='getup')).toBe(true);
    expect(f.motor.mode).toBe('stand');
    expect(f.pelvisPos().x).toBeLessThan(sim.arena.radius);
    sim.dispose();
  });

  it('no AI or new commands under results, defeated bodies sleep, winner remains dynamic', ()=>{
    const enc = make(), f = enc.hero, foe = enc.enemies[0];
    advance(enc,2);
    enc.sim.queueBench(foe,{kind:'sever',seg:'head',anatomy:true});
    advance(enc,2);
    expect(enc.outcomeReady).toBe(true);
    const start = f.pelvisPos().clone();
    let steps = 0;
    advance(enc,30,events=>{
      steps += events.filter(e=>e.type==='step' || e.type==='hit' || e.type==='arc').length;
      setMove(f,1,0);
      f.intent.attack = 'high';
    });
    expect(enc.sim.phase).toBe('PostCombat');
    expect(f.focus).toBeNull();
    expect(steps).toBe(0);
    expect(f.pelvisPos().distanceTo(start)).toBeLessThan(0.02);
    expect(SEG_IDS.every(id=>foe.rag.seg[id].muscleScale===0)).toBe(true);
    expect(foe.motor.pelvis.body.isSleeping()).toBe(true);
    expect(excess(foe)).toBeLessThan(0.035);
    expect(f.motor.pelvis.body.isDynamic()).toBe(true);
    enc.sim.dispose();
  },12000);

  it('new wave keeps combat and AI live with multiple enemies', ()=>{
    const enc = make(3,2,false);
    advance(enc,0.5);
    for (const f of enc.enemies) enc.sim.queueBench(f,{kind:'sever',seg:'head',anatomy:true});
    advance(enc,1.6);
    expect(enc.waveIndex).toBe(1);
    expect(enc.sim.phase).toBe('Combat');
    expect(enc.brains.size).toBe(3);
    const positions = enc.enemies.map(f=>f.pelvisPos().clone());
    advance(enc,3);
    expect(enc.enemies.some((f,i)=>f.pelvisPos().distanceTo(positions[i])>0.5)).toBe(true);
    enc.sim.dispose();
  });

  it.each(['left','right'] as const)('breathing only changes visual frames, %s dominant', side=>{
    const sim = newSim();
    const f = sim.addFighter(heroSpec('long_sword',side),new Vector3(),0,0,true);
    f.intent.swordStick = true;
    advance(sim,3);
    const tex = new Texture(), view = new FighterView(f,tex);
    const chest = view.segs.get('chest')!.group;
    const q = f.rag.seg.head.rot.clone();
    view.sync(1,0.4);
    const a = chest.scale.z;
    view.sync(1,0);
    expect(chest.scale.z).toBe(a);
    view.sync(1,0.4);
    expect(chest.scale.z).not.toBe(a);
    expect(f.rag.seg.head.rot.equals(q)).toBe(true);
    view.dispose(); tex.dispose(); sim.dispose();
  });
});

describe('Stage 7 · hands and input', () => {
  it('preserves both sticks across serialization, still normalizes older frames', () => {
    const i = makeIntent();
    i.active = i.aimActive = i.swordStick = true;
    i.dir.set(77, 0, -14).normalize();
    i.mag = 0.991657;
    i.aimX = 0.9313197180256554;
    i.aimY = 0.26609134800733014;
    i.aimDX = 0.03191489;
    i.aimSpan = DT;
    i.aimSpeed = i.aimDX / DT;
    const back = frameToIntent(JSON.parse(JSON.stringify(intentToFrame(i))), makeIntent());
    expect(back).toEqual(i);
    expect(frameToIntent({x:0.71,z:0.71,m:1},back).dir.length()).toBeCloseTo(1,12);
  });

  it.each(['left','right'] as const)('bounded visual palm correction and roll in a reversal, %s dominant', side => {
    const sim = newSim(7);
    const f = sim.addFighter(heroSpec('long_sword',side),new Vector3(),0,0,true);
    const input = f.intent;
    input.swordStick = true;
    run(sim,0.8);
    input.aimActive = true;
    input.aimSeq++;
    run(sim,0.5);
    const tex = new Texture(), view = new FighterView(f,tex);
    view.sync(1,0.2);
    const ids = ['handL','handR'] as const;
    const last = ids.map(id=>view.segs.get(id)!.group.quaternion.clone());
    let turn = 0, gap = 0, mainGap = 0;
    for (const [x,y,t] of [[0,1,0.6],[1,0,0.45],[-1,0,0.45],[1,0,0.45],[0,0,1]]) {
      input.aimX = x;
      input.aimY = y;
      run(sim,t,()=>{
        view.sync(1,DT);
        ids.forEach((id,index)=>{
          const g = view.segs.get(id)!.group;
          const d = g.position.distanceTo(f.rag.seg[id].cache.pos);
          if (id.endsWith(f.dominant)) mainGap = Math.max(mainGap,d);
          gap = Math.max(gap,d);
          turn = Math.max(turn,last[index].angleTo(g.quaternion));
          last[index].copy(g.quaternion);
        });
      });
    }
    expect(mainGap).toBeLessThan(0.01);
    expect(gap).toBeLessThan(0.136);
    expect(turn).toBeLessThan(Math.PI/4);
    view.dispose(); tex.dispose(); sim.dispose();
  });
});
