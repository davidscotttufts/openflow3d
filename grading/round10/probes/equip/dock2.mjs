import { Simulation, TruckDock, Source, Track, Buffer } from '../dist/core/index.js';
for(const gap of [5,8,12,20]){const s=new Simulation({seed:1});
const d=new TruckDock(s,{id:'d',position:{x:0,y:0,z:0},mode:'outbound',interval:100000,capacity:26,maxDwell:60,maneuverTime:10});
const b=new Buffer(s,{id:'b',output:d,position:{x:2,y:0,z:0},pitch:1.3});
let dep;new Source(s,{id:'s',output:b,interval:gap,startAt:11,make:()=>({length:1.2,width:.8,height:1.2})});
for(let t=0;t<1000;t++){s.run(1);if(!dep&&s.metrics.count('d.trucks'))dep=s.time}
console.log('a load every',gap,'s; docked at 10, maxDwell 60; left at',dep,'loads',s.metrics.count('d.loads'),'dwell',s.metrics.stat('d.dwell').mean.toFixed(1));}
