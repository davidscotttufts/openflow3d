import { Simulation, TruckDock, Source, Sink, Track } from '../dist/core/index.js';
for(const gap of [2,5,20]){const s=new Simulation({seed:1});const acts=[];s.on('activity',a=>acts.push(a));
const d=new TruckDock(s,{id:'d',position:{x:0,y:0,z:0},mode:'outbound',interval:100000,capacity:26,maxDwell:60,maneuverTime:10});
let dep;new Source(s,{id:'s',output:d,interval:gap,make:()=>({length:1.2,width:.8,height:1.2})});
for(let t=0;t<1000;t++){s.run(1);if(!dep&&s.metrics.count('d.trucks'))dep=s.time}
console.log('gap',gap,'left at',dep,'docked 10, loads',s.metrics.count('d.loads'),'fill',s.metrics.stat('d.fill').mean,'open acts',acts.filter(a=>a.ended===undefined).length,'/',acts.length);}
