import fs from 'node:fs'; import { buildScenario, Timeline, scenarioTimeline } from '../dist/core/index.js'; import * as C from '../dist/core/index.js';
console.log(Object.keys(C).filter(k=>/scenario/i.test(k)).join(' '));
const st=(sim)=>JSON.stringify([sim.time,sim.metrics.snapshot(),[...sim.loads].map(l=>[l.id,l.holder?.id,l.s,l.dest])]);
for (const dir of ['examples/scenarios','docs/cookbook']) for (const f of fs.readdirSync(dir).filter(f=>f.endsWith('.json'))) { const sc=JSON.parse(fs.readFileSync(`${dir}/${f}`)); if(!sc.nodes) continue;
 try { const opts={seed:sc.seed,dt:sc.dt,streams:sc.streams}; for(const k in opts) if(opts[k]===undefined) delete opts[k];
  const tl=new Timeline((sim)=>{sim.on('warning',()=>{});buildScenario(sim,sc)},{...opts,checkpoints:{every:100,keep:4,horizon:400}});
  tl.seek(400); const A=st(tl.sim); tl.warmAll(); tl.seek(250); const B=st(tl.sim); tl.seek(400); const ok1=st(tl.sim)===A; tl.seek(0); tl.seek(250); console.log(f,ok1,st(tl.sim)===B,'restores',tl.restores,'loads',tl.sim.loadsCreated,tl.sim.loadsCreated===tl.sim.loadsRemoved+tl.sim.loadCount); } catch(e){console.log(f,'ERR',e.message.slice(0,150));} }
