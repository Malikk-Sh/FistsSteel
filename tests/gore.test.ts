import { it, expect } from 'vitest';
import { Group, Vector3 } from 'three';
import { dropAspect } from '../src/render/Effects';
import { Runoff } from '../src/render/Runoff';

it('капля округляется, а вытяжение ограничено даже при высокой скорости', () => {
  expect(dropAspect(0)).toBe(1);
  expect(dropAspect(1)).toBeLessThan(dropAspect(2));
  expect(dropAspect(20)).toBeCloseTo(2.24);
});

it('потёк растёт по мировой вертикали, переходит на отделённый фрагмент и освобождается', () => {
  const root = new Group(), arm = new Group(), end = new Group(), runs = new Runoff();
  root.add(arm, end);
  arm.rotation.z = Math.PI / 2;
  runs.start(arm, new Vector3(0,-0.01,0), new Vector3(0,0,1), 0.5, 1, (p,n,out,on) => {
    out.copy(p); on.copy(n); return true;
  });
  const step = () => { runs.update(0.1, 4, false, () => new Vector3()); runs.flush(); };
  step();
  const pos = runs.mesh.geometry.attributes.position;
  expect(pos.getY(2)).toBeLessThan(pos.getY(0));
  end.position.x = 2;
  runs.split(arm,end,0,new Vector3());
  step();
  expect(pos.getX(2)).toBeGreaterThan(1.8);
  runs.forget(1); step();
  expect(runs.mesh.visible).toBe(false);
  runs.dispose();
});

import { Tissue } from '../src/render/tissue';
import { WoundMotion } from '../src/render/wounds';
import { Quaternion } from 'three';
it('края раны пружинят, целая поверхность остаётся неподвижной', () => {
  const tissue = new Tissue(), p = new Vector3(), q = new Quaternion();
  tissue.tri(p,p,p,0xff8844);
  tissue.motion(0,0,1,new Vector3(1,0,0));
  const g=tissue.build(), motion=new WoundMotion(g);
  motion.update(0.05,p,q);
  const x = g.attributes.position.getX(2);
  expect(x).toBeGreaterThan(0.01);
  expect(g.attributes.position.getX(0)).toEqual(0);
  for (let i=0; i<60; i++) motion.update(1/60,p,q);
  expect(Math.abs(g.attributes.position.getX(2))).toBeLessThan(0.0001);
  g.dispose();
});

import { heroSpec, newSim, ready } from './helpers';
import { mouthContact } from '../src/render/head';
it('область зубов ограничена передней нижней частью лица', () => {
  expect(mouthContact(new Vector3(0,-0.045,0.11))).toBe(true);
  for (const p of [new Vector3(0,0.035,0.1),new Vector3(0,-0.045,-0.11)]) expect(mouthContact(p)).toBe(false);
});

it('частичное отделение требует явного согласия, сохраняет сустав и отпускает его к подъёму', async () => {
  await ready();
  const sim=newSim(), f=sim.addFighter(heroSpec(),new Vector3(),0,0,true);
  const partial = () => { sim.queueBench(f,{kind:'partial',seg:'foreArmL',anatomy:true}); sim.tick(); };
  partial();
  expect(f.partial).toBeNull();
  sim.partialCuts=true; partial();
  expect(f.partial?.seg).toBe('foreArmL');
  for(let i=0;i<60;i++) sim.tick();
  expect(f.partial).toBeNull();
  expect(f.rag.seg.foreArmL.attached).toBe(true);
  expect(f.rag.seg.foreArmL.cache.pos.length()).toBeLessThan(4);
  partial(); f.motor.setMode('fallen'); sim.tick();
  expect(f.partial).toBeNull();
  sim.dispose();
});

import { FighterView } from '../src/render/FighterView';
import { Texture } from 'three';
it('косметическая реакция не меняет позу модели в симуляции и замирает на паузе',async () => {
  await ready();
  const sim=newSim(), f=sim.addFighter(heroSpec(),new Vector3(),0,0,true);
  sim.tick();
  const view=new FighterView(f,new Texture()), before=f.rag.seg.chest.cache.rot.clone();
  view.flash('chest',1); view.sync(1,0.1);
  const posed=view.segs.get('chest')!.group.quaternion.clone();
  expect(posed.equals(before)).toBe(false);
  view.sync(1,0);
  expect(view.segs.get('chest')!.group.quaternion.equals(posed)).toBe(true);
  expect(f.rag.seg.chest.cache.rot.equals(before)).toBe(true);
  view.dispose(); sim.dispose();
});

import { vi } from 'vitest';
import { Moment } from '../src/app/Moment';
import type { Impact } from '../src/app/Impact';
it('кольцо повтора сохраняет последнюю сцену, не перезаписывает её и освобождает холсты',()=>{
  let made=0, shown=-1;
  const make = () => {
    const canvas = { width:432, height:200, value:-1, getContext:()=>({canvas,drawImage:(src:{value:number})=>{shown=canvas.value=src.value;}}) };
    return canvas;
  };
  vi.stubGlobal('document',{createElement:()=>{made++; return make();}});
  try {
    const m=new Moment(), source=make();
    for(let i=0;i<200;i++){
      source.value=i;
      if (i===30 || i===90) m.mark({fatal:true,contact:{seg:'head',type:'sever'}} as Impact);
      m.capture(source as unknown as HTMLCanvasElement,1/12,false);
    }
    expect(made).toBeLessThanOrEqual(Moment.capacity);
    m.play(make() as unknown as HTMLCanvasElement);
    expect(shown).toBeGreaterThan(76);
    expect(shown).toBeLessThan(90);
    for(let i=0;i<20;i++) m.advance(0.1);
    expect(shown).toBeGreaterThan(90);
    expect(shown).toBeLessThan(108);
    m.clear();
    expect(m.playing || m.available).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

import { validateSave } from '../src/save/Save';
it('настройки v1 сохраняют отключение следов, опыты и запись по умолчанию выключены',()=>{
  const read=(settings:object)=>validateSave({version:1,settings}).settings;
  expect(read({hitMarks:false}).gore).toBe(0);
  expect(read({gore:0}).hitMarks).toBe(false);
  expect(read({})).toMatchObject({gore:2,partialCuts:false,momentReplay:false});
  expect(read({gore:9,screenBlood:false,organs:false})).toMatchObject({gore:3,screenBlood:false,organs:false});
});
