import * as O from '../dist/operations/index.js';
import { Simulation } from '../dist/core/simulation.js';
import {readFileSync} from 'node:fs';
const J=f=>JSON.parse(readFileSync('examples/operations/'+f+'.json'));
let s=777;const R=()=>(s=(s*1103515245+12345)%2147483648)/2147483648;const I=(a,b)=>a+Math.floor(R()*(b-a+1));const P=p=>R()<p;const pick=a=>a[I(0,a.length-1)];
const T=process.argv[2];const warn=console.warn;console.warn=()=>{};
if(T==='fleet'){let bad=0;for(let i=0;i<25;i++){const sc=J('forklift-crew'),ops=J('forklift-crew-operations');sc.seed=I(1,1e5);sc.dt=pick([0.05,0.1,0.2]);sc.duration=14400;const crew=sc.nodes.find(n=>n.type==='crew'),fl=sc.nodes.find(n=>n.type==='fleet');crew.size=I(1,4);
  const f=ops.fleets.forklifts;if(P(.3))delete f.drivers;f.battery.runtime=I(600,6000);f.battery.chargeTime=I(300,6000);f.battery.start=[R(),R(),R()];const sp=I(1,3);const swap=P(.5);if(swap)f.battery.swap={time:I(30,600),spares:sp};
  f.away=P(.4)?[{vehicle:I(0,2),from:I(0,5000),to:I(5001,14000)}]:undefined;
  const sim=new Simulation({seed:sc.seed,dt:sc.dt});const b=O.buildOperations(sim,sc,ops,{activities:true});const F=b.fleets[0];const C=b.nodes.get('floor');
  let e='';const total=3+sp;let drove=0;
  const loadedSince=[];
  for(let t=0;t<14400/sc.dt;t++){sim.step?sim.step():sim.run(sc.dt);
   if(swap&&F.spares.length+F.extras.filter(x=>x.swapped!==null).length*1!==sp+0*total){e='spares '+F.spares.length}
   for(const v of F.vehicles){const c=F.charge(v.index);if(c<0||c>1)e='charge';if(f.drivers&&v.load&&F.driver(v.index)===null&&v.state!=='idle')e='no driver with load '+v.state}
   const dr=F.vehicles.map(v=>F.driver(v.index)).filter(x=>x!==null);if(new Set(dr).size!==dr.length||dr.length>crew.size)e='dup driver';}
  const rows=b.activities.rows();const by={};for(const r of rows){(by[r.actor]??=[]).push(r)}for(const [a,l] of Object.entries(by)){if(!/person|vehicle/.test(a))continue;for(let k=1;k<l.length;k++)if(l[k].start<(l[k-1].end??Infinity)-1e-6){e='overlap '+a;break}}
  for(const a of f.away??[])for(const r of rows)if(r.actor==='forklifts/vehicle/'+a.vehicle&&r.start>a.from+1&&r.start<a.to)e='moved while away';
  const c=sim.metrics.count.bind(sim.metrics);const inSys=[...sim.loads.values?.()??[]].length;
  if(e){bad++;console.log('FAIL',i,e,JSON.stringify(f))}}console.log('bad',bad)}
if(T==='valid'){// mutate fields, validator must not crash; if it passes, build must work
 const junk=[null,0,-1,1.5,'x','',[],{},true,NaN,1e12,[null],[{}],'door-1','constructor','__proto__',{uniform:[5,1]},{choice:[]}];
 const files=[['truck-yard'],['ship-waves'],['person-to-goods'],['forklift-crew']].map(([n])=>[n,J(n),J(n+'-operations')]);
 const extra={crews:{pickers:{away:[{person:0,from:0,to:100}],hours:[{person:1,shifts:[[0,3600]]}]}}};Object.assign(files[1][2],extra);files[3][2].fleets.forklifts.battery.swap={time:30,spares:2};files[1][2].docks['door-1'].staging.pallets={orders:4};files[1][2].docks['door-1'].closures=[{from:1,to:2}];
 files[2][2].orders.push({id:'l',area:files[2][2].pickAreas[0].id,list:[{id:'a',at:5,skus:['S']}]});
 const paths=(o,p=[])=>o&&typeof o==='object'?Object.keys(o).flatMap(k=>[[...p,k],...(Array.isArray(o)&&Number(k)>1?[]:paths(o[k],[...p,k]))]):[];
 const seen=new Set();let n=0,pass=0;for(const [name,sc,ops] of files)for(const p of paths(ops))for(const j of junk){n++;const o=structuredClone(ops);let x=o;for(const k of p.slice(0,-1))x=x[k];x[p.at(-1)]=j;let v;
  try{v=O.validateOperations(o,sc)}catch(e){const k='CRASH '+p.map(q=>/^\d+$/.test(q)?'#':q).join('.')+' '+e.message;if(!seen.has(k)){seen.add(k);console.log(name,k,JSON.stringify(j))}continue}
  if(v.length)continue;pass++;try{const r=O.runOperations(sc,o,{duration:20})}catch(e){const k='BUILD '+p.map(q=>/^\d+$/.test(q)?'#':q).join('.')+' '+e.message.slice(0,150);if(!seen.has(k)){seen.add(k);console.log(name,k,JSON.stringify(j))}}}
 console.log(n,'mutations',pass,'accepted');}
