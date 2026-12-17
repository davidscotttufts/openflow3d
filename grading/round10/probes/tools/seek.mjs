import {readFileSync,readdirSync} from 'node:fs';
import {scenarioTimeline,runScenario,replicateScenario,compareScenarios} from '../dist/core/index.js';
import {ScenarioPool,nodeWorker} from '../dist/worker/index.js';
console.warn=()=>{};
const pool=new ScenarioPool(nodeWorker(new URL('../dist/standalone/worker.js',import.meta.url)),1);
for(const f of [...readdirSync('../docs/cookbook').filter(x=>x.endsWith('.json')).map(x=>'../docs/cookbook/'+x),'../examples/scenarios/goods-to-person-failures.json','burst.json']){
 const s=JSON.parse(readFileSync(f));const d=Math.min(s.duration??3600,3000);
 const {sim,built}=runScenario(s,{duration:d});const a=JSON.stringify(built.kpis.map(k=>k.value(sim)));
 const tl=scenarioTimeline(s,{checkpoints:{every:Math.max(60,d/8),keep:8,horizon:d}});tl.seek(d*.7);tl.seek(d*.2);tl.seek(d);
 const b=JSON.stringify((tl.built??tl.value??tl.context).kpis.map(k=>k.value(tl.sim)));
 const seed=s.seed??1;const c=JSON.stringify(replicateScenario(s,{seeds:[seed],duration:d}).values.map(v=>v[0]));
 const p=JSON.stringify((await pool.run(s,{duration:d})).kpis.map(k=>k.value));
 const w=JSON.stringify((await pool.run(s,{duration:d,warmup:600.01,seed})).kpis.map(k=>k.value));
 const w2=JSON.stringify(replicateScenario(s,{seeds:[seed],duration:d,warmup:600.01}).values.map(v=>v[0]));
 console.log(f.split('/').pop(),a===b,a===c,a===p,w===w2);}
pool.close();
// pool whose replacement worker cannot start
let n=0;const fake=()=>{if(n++)throw new Error('no more workers');const l={};return{postMessage(){setTimeout(()=>l.error({message:'crash'}),5)},addEventListener(t,fn){l[t]=fn},terminate(){}}};
const q=new ScenarioPool(fake,1);await q.run({}).catch(e=>console.log('first:',e.message));
const r=await Promise.race([q.run({}).then(()=>'ok',e=>'rejected: '+e.message),new Promise(r=>setTimeout(()=>r('HANGS (2 s)'),2000))]);console.log('next run:',r,'size',q.size);
