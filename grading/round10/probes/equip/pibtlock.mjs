import { Simulation, Fleet, Sink, Source } from '../dist/core/index.js';
const sim=new Simulation({seed:2});sim.on('warning',w=>console.log(sim.time.toFixed(0),w.message));
const waypoints={},lanes=[];const W=4,H=3;
for(let i=0;i<W;i++)for(let j=0;j<H;j++){waypoints[`w${i}${j}`]={x:i*4,y:0,z:j*4};if(i)lanes.push([`w${i-1}${j}`,`w${i}${j}`]);if(j)lanes.push([`w${i}${j-1}`,`w${i}${j}`]);}
waypoints.dockIn={x:-4,y:0,z:4};lanes.push(['dockIn','w01']);waypoints.dockOut={x:16,y:0,z:4};lanes.push(['dockOut','w31']);
const f=new Fleet(sim,{id:'f',waypoints,lanes,vehicles:+process.argv[2]||6,traffic:'pibt'});
const s=new Sink(sim,{id:'s'});f.addDropoff({id:'d',at:'dockOut',output:s});const p=f.addPickup({id:'p',at:'dockIn'});new Source(sim,{id:'src',output:p,interval:(q,g)=>g.exp(20)});
sim.run(4*3600);console.log('delivered in 4 h',sim.metrics.count('s.consumed'),'deadlocks',sim.metrics.count('f.deadlocks'));
for(const v of f.vehicles)console.log(v.index,v.state,f.waypointIds[v.node],v.moving,v.route.map(i=>f.waypointIds[i]).join('>'),!!v.load);
