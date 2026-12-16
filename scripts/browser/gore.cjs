// Проверка сборки. BASE=http://localhost:4173 CHROMIUM=/usr/bin/chromium node scripts/browser/gore.cjs
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.BASE || 'http://localhost:4173';
const out = process.env.SHOTS;
const failures = [];
async function check(canvas) {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined,
    args:canvas ? ['--disable-webgl'] : ['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage({viewport:{width:844,height:390}, isMobile:true,hasTouch:true});
    page.on('pageerror', e=>failures.push(e.message));
    await page.addInitScript(low=>{
      if (!localStorage.getItem('inertsiya-klinka.save.v1')) localStorage.setItem('inertsiya-klinka.save.v1',JSON.stringify({ version:1, unlocked:12,
        settings:{quality:low?'low':'high',gore:3,partialCuts:true,screenBlood:false,sound:false} }));
    },canvas);
    async function load(query) {
      await page.goto(base+'/?'+query+'&capture=1');
      await page.waitForFunction(()=>window.__app?.battle && !document.getElementById('loading'));
      assert.equal(await page.evaluate(()=>{
        window.app=window.__app; window.b=app.battle; window.r=b.renderer; window.fx=r.wounds;
        const rr=r.renderer, draw=rr.render.bind(rr);
        // Обновление поз, физики и эффектов на каждом кадре. Выводим последний кадр серии.
        window.go=(n=1, render=true)=>{
          rr.render=(s,c)=>c.updateMatrixWorld();
          for(let i=0;i<n;i++){ if (render && i===n-1) rr.render=draw; app.stepFrame(1/60); }
          rr.render=draw;
          return b.sim.tickCount;
        };
        window.foe=()=>b.enc.enemies[0];
        window.bench=(kind,seg,f=foe())=>b.sim.queueBench(f,{kind,seg,anatomy:true});
        return !rr.getContext;
      }),canvas);
    }
    const shot=async key=>out && page.screenshot({path:out+'/'+(canvas?'canvas-':'')+key+'.png'});
    const tap=name=>page.getByRole('button',{name,exact:true}).tap({timeout:45000});
    const step=n=>page.evaluate(n=>go(n),n);
    await load('training=anatomy');
    await step(15);
    for(const [rate,ticks] of [['0.1',6],['0.25',15],['0.5',30],['1',60]]) {
      await page.getByLabel('Скорость времени').selectOption(rate);
      assert.equal(await page.evaluate(()=>{const t=b.sim.tickCount; return go(60,false)-t;}),ticks);
    }
    await tap('Стоп');
    const t=await step(3);
    await tap('1 тик');
    assert.equal(await step(4),t+1);
    assert.equal(await step(5),t+1);
    for(const [k,n] of [['partial',12],['bone',30],['run',81],['loop',105],['pool',88],['sever',81],['soak',12],['organs',15]]) {
      await page.getByLabel('Демонстрация').selectOption(k);
      await tap('Показать');
      await step(n);
      const state=await page.evaluate(()=>{
        const f=foe(), v=r.fighterView(f.id);
        return {arm:f.rag.seg.foreArmL.attached, partial:v.bridge?.visible, bone:v.exposed('foreArmL'),
          mode:f.motor.mode, loops:fx.viscera.root.children.length, pool:fx.layer.pools.length,
          ribbons:fx.runoff.mesh.geometry.drawRange.count, drops:fx.mesh.count, stains:v.stains.size, organs:v.organs.size};
      });
      console.log(k,state);
      await shot('demo-'+k);
      if(k==='partial') assert(state.arm && state.partial);
      if(k==='bone') assert(state.arm && state.bone);
      if(k==='run') assert(state.ribbons>0);
      if(k==='loop') assert.equal(state.loops,1);
      if(k==='pool') assert(state.pool && state.mode!=='stand');
      if(k==='sever') assert(!state.arm);
      if(k==='soak') assert(state.stains);
      if(k==='organs') assert(state.organs);
      assert(state.drops<=144);
    }
    await tap('Сброс');
    assert(await page.evaluate(()=>{
      go(3);
      if(fx.layer.pools.length || fx.mesh.count || fx.viscera.root.children.length) return false;
      const s=app.save.data.settings;
      Object.assign(s,{gore:0,hitMarks:false}); app.applySettings();
      bench('deep','lumbar'); bench('sever','foreArmL'); go(30);
      return !fx.mesh.count && !fx.viscera.root.children.length && !fx.layer.plane.visible &&
        !fx.runoff.mesh.visible && !fx.fragments.mesh.count && !foe().rag.seg.foreArmL.attached;
    }));
    await shot('off');
    if(canvas) return;
    await load('mission=10');
    assert(await page.evaluate(()=>{
      go(3); bench('sever','head'); go(10);
      const floor=fx.layer.plane.material.map;
      go(142);
      return b.enc.waveIndex===1 && floor===fx.layer.plane.material.map && fx.layer.plane.visible;
    }));
    await shot('wave');
    await load('training=swordsman&passive=1');
    const before = await page.evaluate(()=>{
      app.save.data.settings.momentReplay=true;
      app.applySettings();
      for (let i=0;i<44;i++) {
        if(i===9) bench('sever','head');
        app.stepFrame(1/12);
      }
      return [b.sim.tickCount,b.enc.outcome,b.enc.outcomeReady,b.moment.available];
    });
    console.log('moment',before);
    assert.deepEqual(before.slice(1),['victory',true,true]);
    await tap('Смотреть повтор');
    await step(62);
    await shot('moment');
    assert(await page.evaluate(()=>{
      const c=document.querySelector('.moment canvas');
      const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      return pixels.some((v,i)=>i%4!==3 && v>65) && b.moment.playing;
    }));
    assert.deepEqual(await page.evaluate(()=>[b.sim.tickCount,b.enc.outcome]),before.slice(0,2));
    await tap('Закрыть повтор');
    await load('mission=6');
    const crowd = await page.evaluate(()=>{
      go(25); for (const f of b.enc.enemies) bench('deep','lumbar',f);
      go(35); return [b.sim.fighters.length,fx.viscera.root.children.length,fx.mesh.count];
    });
    console.log('crowd',crowd);
    assert(crowd[0]===3 && crowd[1]===2 && crowd[2]<=144);
    await shot('crowd');
    await page.evaluate(()=>app.openPause());
    await tap("Настройки");
    await page.getByLabel('Жестокость').selectOption('1');
    await page.getByLabel('Жестокость').evaluate(e=>e.scrollIntoView({block:'start'}));
    await shot('settings');
    assert(await page.evaluate(()=>fx.level===1 && fx.viscera.root.children.length===0));
    await page.getByLabel('Жестокость').selectOption('0');
    await page.reload();
    await page.waitForFunction(()=>window.__app?.battle && !document.getElementById('loading'));
    assert.equal(await page.evaluate(()=>window.__app.renderer.hitMarks),false);
  } finally { await browser.close(); }
}

(async()=>{
  await check(false);
  await check(true);
  assert.deepEqual(failures,[]);
  console.log('OK');
})().catch(err=>{console.error(err,failures);process.exitCode=1;});
