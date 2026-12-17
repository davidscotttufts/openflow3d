import { Simulation, Fleet, Sink, Source, Buffer, failures, Rng } from '../dist/core/index.js';
const rnd = (s)=>{let x=s*2654435761>>>0;return()=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x/4294967296}};
export function run(seed, opt={}) {
  const r = rnd(seed+1);
  const W=3+Math.floor(r()*4),H=2+Math.floor(r()*4);
  const sim=new Simulation({seed}); sim.on('warning',()=>{});
  const wp={},lanes=[];
  for(let i=0;i<W;i++)for(let j=0;j<H;j++){wp[`w${i}_${j}`]={x:i*4,y:0,z:j*4};}
  for(let i=0;i<W;i++)for(let j=0;j<H;j++){ if(i+1<W&&(j==0||r()>0.15))lanes.push([`w${i}_${j}`,`w${i+1}_${j}`]); if(j+1<H&&(i==0||r()>0.15))lanes.push([`w${i}_${j}`,`w${i}_${j+1}`]);}
  const ids=Object.keys(wp); const n=1+Math.floor(r()*Math.min(10,ids.length/2));
  const f=new Fleet(sim,{id:'f',waypoints:wp,lanes,vehicles:n,traffic:opt.traffic??(r()<.4?'pibt':'reserve'),handlingTime:r()*5,...(opt.ua!==undefined&&{untangleAfter:opt.ua}),kind:r()<.3?'forklift':'amr'});
  const pool=[...ids].sort(()=>r()-.5); const np=1+Math.floor(r()*2),nd=1+Math.floor(r()*2);
  let consumed=new Set(),dup=0;
  for(let k=0;k<nd;k++){const s=new Sink(sim,{id:'s'+k,onConsume:l=>{if(consumed.has(l.id))dup++;consumed.add(l.id)}});f.addDropoff({id:'d'+k,at:pool.pop(),output:s});}
  const src=[];
  for(let k=0;k<np;k++){const p=f.addPickup({id:'p'+k,at:pool.pop()});src.push(new Source(sim,{id:'src'+k,output:p,interval:(s,g)=>g.exp(15),make:(s,i,g)=>({dest:'s'+g.int(0,nd-1)})}));}
  const fl=failures(sim);
  if(opt.fail!==false)for(let v=0;v<n;v++)fl.random(`f/vehicle/${v}`,{mtbf:{exp:200},mttr:{exp:40}});
  if(opt.fail!==false&&r()<.4)fl.random('f',{mtbf:{exp:400},mttr:{exp:20}});
  let overlap=0,last=0,worst=0,lastT=0;
  const T=opt.T??3600;
  let end=[];
  for(let t=1;t<=T;t++){sim.run(1);
    const vs=f.vehicles;
    for(let a=0;a<n;a++)for(let b=a+1;b<n;b++){const d=Math.hypot(vs[a].pos.x-vs[b].pos.x,vs[a].pos.z-vs[b].pos.z);if(d<0.5)overlap++;}
    if(t-lastT===300&&globalThis.DBG){console.log('STALL',seed,f.traffic,t,'warn',sim.warnings.slice(-3));for(const v of f.vehicles)console.log(v.index,v.state,v.down,'node',f.waypointIds[v.node],'mov',v.moving,'route',v.route.map(i=>f.waypointIds[i]).join(),'load',v.load?.dest,'yield',v.yieldTo,'wr',v.waitRepair);console.log('pick',f.pickups.map(p=>[p.id,f.waypointIds[p.waypoint],p.waiting.length,p.claimed].join(':')).join(' '),'drop',f.dropoffs.map(p=>[p.id,f.waypointIds[p.waypoint]].join(':')).join(' '));console.log(lanes.map(l=>l.join('-')).join(' '))} if(consumed.size>last){last=consumed.size;lastT=t}else worst=Math.max(worst,t-lastT);
    if(t===T-600&&opt.repair!==false&&false)0;
  }
  const created=src.reduce((s,x)=>s+x.count,0); const inSys=[...sim.loads.values?.()??sim.loads].length;
  return {seed,n,W,H,tr:f.traffic,created,out:consumed.size,inSys,dup,overlap,worst,dead:sim.metrics.counter?.('f.deadlocks')};
}
