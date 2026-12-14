// Настоящие события Chromium. Сценарий не выдаёт команды боя через API симуляции.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.BASE || 'http://localhost:4173';
const out = process.env.SHOTS;

async function duel(browser, level) {
  const page = await browser.newPage({viewport:{width:844,height:390}, isMobile:true,hasTouch:true});
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  await page.addInitScript(gore=>{
    localStorage.setItem('inertsiya-klinka.save.v1',JSON.stringify({version:1,settings:{
      gore, sound:false, cinematic:gore!==0, quality:gore?'high':'low',
    }}));
  },level);
  await page.goto(base+'/?training=swordsman&passive=1&capture=1');
  await page.waitForFunction(()=>window.__app?.battle && !document.getElementById('loading'));
  const cdp=await page.context().newCDPSession(page);
  const touch=async(type,pts)=>{
    await cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pts.map(([id,x,y])=>({id,x,y}))});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  };
  const {x,y}=await page.evaluate(()=>{
    const app=window.__app, b=app.battle, rr=app.renderer.renderer;
    const draw=rr.render.bind(rr);
    const rec=b.input.rec;
    window.contacts=[];
    const handle=b.handleEvents.bind(b);
    b.handleEvents=events=>{
      for (const e of events) if (e.type==='hit' || e.type==='sever') {
        contacts.push([b.sim.tickCount,e.type,e.seg,e.cut]);
      }
      handle(events);
    };
    window.go=(n,render=false)=>{
      rr.render=(s,c)=>c.updateMatrixWorld();
      for(let j=0;j<n;j++){
        if(render && j===n-1) rr.render=draw;
        app.stepFrame(1/60);
      }
      rr.render=draw;
      return [rec.stick.active,rec.aim.active];
    };
    go(14);
    return {x:rec.fixedAimX,y:rec.fixedAimY};
  });
  const step=(n,draw=false)=>page.evaluate(([n,draw])=>go(n,draw),[n,draw]);
  const start=[5,106,255], move=[5,183,241], swing=[2,x+56,y-16];
  await touch('touchStart',[start]);
  await step(1);
  await touch('touchMove',[move]);
  await step(5);
  await touch('touchStart',[move,swing]);
  assert.deepEqual(await step(23),[true,true]);
  await touch('touchEnd',[move]);
  assert.deepEqual(await step(39,true),[false,true]);
  if(out) await page.screenshot({path:out+'/stance-'+level+'.png'});
  for(let i=1;i<=9;i++){
    await touch('touchMove',[[2,x+56*(1-2*i/9),y-16]]);
    await step(1);
  }
  await step(19,true);
  if(out) await page.screenshot({path:out+'/strike-'+level+'.png'});
  const drops=await page.evaluate(()=>window.__app.renderer.wounds.mesh.count);
  if(level) assert(drops>0 && drops<=144);
  else assert.equal(drops,0);
  await touch('touchEnd',[]);
  assert.deepEqual(await step(135,true),[false,false]);
  const result=await page.evaluate(()=>{
    const b=window.__app.battle;
    return {outcome:b.enc.outcome,ticks:b.sim.tickCount,contacts};
  });
  assert.equal(result.outcome,'victory');
  assert(result.contacts.some(e=>e[1]==='hit'));
  assert.deepEqual(errors,[]);
  await page.close();
  return result;
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM || undefined,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try {
    const visible=await duel(browser,3);
    const neutral=await duel(browser,0);
    assert.deepEqual(neutral,visible);
    console.log(visible);
  } finally { await browser.close(); }
})().catch(err=>{console.error(err); process.exitCode=1;});
