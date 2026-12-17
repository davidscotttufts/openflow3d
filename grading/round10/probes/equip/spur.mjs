import { Simulation, Fleet, Sink, Source } from '../dist/core/index.js';
for (const traffic of ['reserve','pibt']) for(const n of [5,6,7]) {
 const res=[];
 for(let seed=1;seed<=8;seed++){
  const sim=new Simulation({seed});sim.on('warning',()=>{});
  const waypoints={},lanes=[];const W=4,H=3;
  for(let i=0;i<W;i++)for(let j=0;j<H;j++){waypoints[`w${i}${j}`]={x:i*4,y:0,z:j*4};if(i)lanes.push([`w${i-1}${j}`,`w${i}${j}`]);if(j)lanes.push([`w${i}${j-1}`,`w${i}${j}`]);}
  waypoints.dockIn={x:-4,y:0,z:4};lanes.push(['dockIn','w01']);
  waypoints.dockOut={x:16,y:0,z:4};lanes.push(['dockOut','w31']);
  const f=new Fleet(sim,{id:'f',waypoints,lanes,vehicles:n,traffic});
  const s=new Sink(sim,{id:'s'});f.addDropoff({id:'d',at:'dockOut',output:s});
  const p=f.addPickup({id:'p',at:'dockIn'});new Source(sim,{id:'src',output:p,interval:(q,g)=>g.exp(20)});
  let last=0;s.opts;const c=()=>sim.metrics.count?.('s.consumed')??sim.metrics.total?.('s.consumed');
  let prev=0;for(let t=0;t<3600;t+=10){sim.run(10);const k=sim.metrics.throughput?c():c();if(k>prev){prev=k;last=t+10}}
  res.push(`${prev}@${last}`);
 }
 console.log(traffic,n,res.join(' '));
}
