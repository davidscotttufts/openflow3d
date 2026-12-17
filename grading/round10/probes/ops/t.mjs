import * as O from '../dist/operations/index.js';
import { Simulation } from '../dist/core/simulation.js';
import {readFileSync} from 'node:fs';
const J=f=>JSON.parse(readFileSync('examples/operations/'+f+'.json'));
const ok=(n,c,x='')=>console.log(c?'ok  ':'FAIL',n,x);const near=(a,b,e=1e-6)=>Math.abs(a-b)<=e;
console.warn=()=>{};
const F=J('forklift-crew'),FO=J('forklift-crew-operations'),W=J('ship-waves'),WO=J('ship-waves-operations'),Y=J('truck-yard'),YO=J('truck-yard-operations');
// tryChanges vs direct
{const plans=[{name:'a',changes:[{out:'door1',from:3600,to:20000}]},{name:'b',changes:[{truck:'T05',cancel:true}]}];const r=O.tryChanges(Y,YO,plans,{seeds:[1,2,3]});
 for(const p of plans){const c=O.applyChanges(Y,YO,p.changes);const val=(s,o)=>[1,2,3].map(seed=>{const x=O.runOperations(s,o,{seed,streams:'separate'});const k=Object.fromEntries(x.built.kpis.map(k=>[k.name,k.value(x.sim)]));return k});
  const A=val(Y,YO),B=val(c.scenario,c.operations);for(const d of r.results.find(q=>q.name===p.name).differences){if(!(d.name in A[0]))continue;const m=l=>l.reduce((a,b)=>a+b[d.name],0)/3;const diff=m(B)-m(A);const got=d.difference?.mean??d.diff?.mean??d.difference??d.mean;ok('try '+p.name+' '+d.name,near(got,diff,1e-9),[JSON.stringify(d).slice(0,160),diff].join(' '))}}}
// sweep vs direct
{const vars=[{name:'people',path:'nodes[id=pickers].size',type:'int',min:2,max:8},{name:'batch',path:'operations.pickAreas[id='+WO.pickAreas[0].id+'].batch',type:'int',min:1,max:6}];
 const r=O.sweepSite({scenario:W,operations:WO},vars,[[3,3],[4,1]],{objective:'Orders shipped',seeds:[1,2]});const w=structuredClone(W),o=structuredClone(WO);w.nodes[0].size=4;o.pickAreas[0].batch=1;
 const d=[1,2].map(seed=>O.runOperations(w,o,{seed}).built.shipping[0].sim.metrics.count('ship.shipped'));console.log('sweep',JSON.stringify(r[1]).slice(0,300),d);}
// handover
{const y=structuredClone(Y),o=structuredClone(YO);y.failures=[{target:'door1',at:6000,duration:6000}];
 // door3's way out blocked: use slow output? make separate test below
 const h=O.handover(y,o,{now:9000,seeds:[1,2]});console.log('tasks',JSON.stringify(h.tasks));}
{const sc={version:1,seed:1,duration:14400,nodes:[{type:'dock',id:'d1',position:[0,0,0],mode:'inbound',interval:3600,output:'k'},{type:'sink',id:'k'},{type:'dock',id:'d2',position:[0,0,10],mode:'inbound',interval:3600,output:'slow'},{type:'station',id:'slow',position:[5,0,10],processTime:3000,capacity:1,output:'k'},{type:'dock',id:'d3',position:[0,0,20],mode:'inbound',interval:3600,output:'k'}],failures:[{target:'d1',at:100,duration:9000}]};
 const ops={operations:1,docks:{d1:{appointments:[{id:'A',at:0,loads:5,leaveBy:8000}]},d2:{appointments:[{id:'B',at:0,loads:10,leaveBy:14000}]}},yards:[{id:'y',doors:['d3'],appointments:[{id:'C',at:0,loads:26,leaveBy:14000},{id:'D',at:10,loads:5,leaveBy:500}]}]};
 const v=O.validateOperations(ops,sc);if(v.length)console.log(JSON.stringify(v));else{const h=O.handover(sc,ops,{now:700,seeds:[1,2]});console.log('tasks2',JSON.stringify(h.tasks));}}
// closures at the boundary, both door
{const sc={version:1,seed:1,duration:9000,nodes:[{type:'dock',id:'d',position:[0,0,0],mode:'inbound',interval:3600,output:'k',maneuverTime:60,handlingTime:10,capacity:10},{type:'sink',id:'k'},{type:'source',id:'s',position:[9,0,0],interval:30,output:'b'},{type:'track',id:'b',path:{start:[10,0.5,0],heading:180,segments:[{straight:9}]},exits:['d']}]};
 const ops={operations:1,docks:{d:{mode:'both',staging:{capacity:20,loadTime:12},closures:[{from:100,to:1000}],appointments:[{id:'A',at:100,loads:5,takes:4,leaveBy:1300},{id:'B',at:1000,direction:'outbound',loads:3},{id:'C',at:2000,direction:'inbound',loads:2}]}}};
 const v=O.validateOperations(ops,sc);if(v.length)console.log(JSON.stringify(v));else{const {built,sim}=O.runOperations(sc,ops);console.log(built.doors[0].visits,['loads','loaded','leftLate','trucks'].map(k=>k+sim.metrics.count('d.'+k)).join(' '));}}
// shifts near midnight
{const s={version:1,seed:1,duration:100000,nodes:[{type:'crew',id:'p',home:[-2,0,0],size:2,speed:1,shifts:[[79200,21600]]}]};
 const o={operations:1,crews:{p:{hours:[{person:1,shifts:[[82800,90000]]}]}},pickAreas:[{id:'a',position:[0,0,0],aisles:1,bays:3,crew:'p'}],orders:[{area:'a',list:[{at:50000,skus:['S1']}]}]};
 console.log('v',JSON.stringify(O.validateOperations(o,s)));o.crews.p.hours[0].shifts=[[82800,3600]];
 const w=O.workByHour(s,o,{seeds:[1]});console.log('possible',w.teams[0].hours.map(h=>h.possible.toFixed(2)).join(' '));console.log(JSON.stringify(O.staffing(s,o,[{shift:'p',by:7200}])));console.log(JSON.stringify(O.staffing(s,o,[{shift:'p',by:-21600}])[0].people[0].shifts));}
