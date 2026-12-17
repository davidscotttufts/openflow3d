import * as O from '../dist/operations/index.js';
import { Simulation } from '../dist/core/simulation.js';
import {readFileSync} from 'node:fs';
const J=f=>JSON.parse(readFileSync('examples/operations/'+f+'.json'));
const near=(a,b,e=1e-6)=>Math.abs(a-b)<=e;const ok=(n,c,x='')=>console.log(c?'ok  ':'FAIL',n,x);
const T=process.argv[2];
const sc=J('truck-yard'),ops=J('truck-yard-operations');const W=J('ship-waves'),WO=J('ship-waves-operations');
if(T==='late'){ // identity: sum lost - spare == late
 let n=0;for(const [s,o] of [[sc,ops],[W,WO]])for(let seed=1;seed<=12;seed++){const r=O.whyLate(s,o,{seed,fixes:false});if(!r)continue;n++;
  const direct=O.runOperations(s,o,{seed,streams:'separate'});const bt=r.chain[0];const v=direct.built.doors.flatMap(d=>d.visits).find(x=>x.id===bt.id);
  for(const t of r.chain){const sum=t.steps.reduce((a,x)=>a+x.lost,0);if(t.late!==undefined&&!near(sum-t.spare,t.late,1e-3))console.log('FAIL identity',seed,t.id,sum,t.spare,t.late)}
  if(!near(v.left??28800,bt.left??28800))console.log('FAIL direct',seed,v.left,bt.left);
  const fp=O.findProblems(s,o,{seed});const l=fp.problems.filter(p=>p.kind==='late').sort((a,b)=>b.seconds-a.seconds)[0];if(l?.what!==bt.id&&l)console.log('findproblems',seed,s.name,l?.what,bt.id,'streams',s.streams);
 }console.log('n',n);}
if(T==='fore'){
 for(const now of [0,7200,20000]){const f=O.forecastTrucks(sc,ops,{now,seeds:[1,2,3,4,5]});const d=O.runOperations(sc,ops,{duration:now||0.02});
  const st=O.truckStates(d.built);for(const t of f.trucks){const x=st.find(y=>y.id===t.id);const map={due:'due',overdue:'due',waiting:'waiting','at the door':'at the door',left:'left',missing:'missing'};if(map[x.status]!==t.now)console.log('FAIL now',now,t.id,t.now,x.status);if(t.now==='left'&&t.leaves.middle!==x.left)console.log('FAIL left')}
  const p=O.planAgainstActual(sc,ops,{now,seeds:[1,2,3]});const due=st.filter(x=>x.leaveBy<=now&&x.status!=='missing');const A=ops.yards[0].appointments;const booked=due.reduce((n,x)=>n+A.find(a=>a.id===x.id).loads,0),done=st.reduce((n,x)=>n+x.unloaded+x.loaded,0);
  ok('plan '+now,near(p.behind,booked-done),[p.behind,booked,done,JSON.stringify(p.level)].join(' '));}
 for(const now of [9000,20000]){const p=O.planAgainstActual(W,WO,{now,seeds:[1,2,3]});const d=O.runOperations(W,WO,{duration:now});const r=d.built.shipping[0].records;const done=d.built.doors.flatMap(x=>x.visits).reduce((n,v)=>n+v.loaded,0);ok('ship plan '+now,near(p.behind,r.filter(x=>x.shipBy<=now).length-done),[p.behind,r.filter(x=>x.shipBy<=now).length,done].join(' '))}
}
if(T==='work'){const F=J('forklift-crew'),FO=J('forklift-crew-operations');const w=O.workByHour(F,FO,{seeds:[1,2]});
 for(const t of w.teams){let c=0;for(const h of t.hours){c=Math.max(0,c+h.needed-h.done);if(!near(c,h.carried,1e-9))console.log('FAIL carried');}console.log(t.id,t.hours.map(h=>[h.needed,h.possible,h.done,h.carried].map(x=>x.toFixed(2)).join('/')).join(' '));}
 // hand: 1 person, shift 0-3600 in crew, orders listed
 const s={version:1,seed:1,duration:7200,nodes:[{type:'crew',id:'p',home:[-2,0,0],size:1,speed:1}]};
 const o={operations:1,pickAreas:[{id:'a',position:[0,0,0],aisles:1,bays:10,crew:'p',pickTime:10,setupTime:20,dropTime:20,bayPitch:1,crossAisle:1.5}],orders:[{area:'a',list:[{at:100,skus:['S-1']},{at:100,skus:['S-5','S-9']}]}]};
 const r=O.runOperations(s,o,{activities:true});for(const x of r.built.activities.rows())console.log(x.actor,x.place,x.sku??'',x.asked,x.start,x.end,x.travel.toFixed(2),x.handling.toFixed(2));
 const A=r.built.pickAreas[0];console.log('tourDist',r.sim.metrics.stat('a.tourDistance').mean,'places',['S-1','S-5','S-9'].map(k=>JSON.stringify(A.locate(k))).join());
 console.log(JSON.stringify(O.workByHour(s,o,{seeds:[1]}).teams[0].hours.map(h=>[h.needed*3600,h.possible*3600,h.done*3600])));}
if(T==='hold'){const s={version:1,seed:1,nodes:[{type:'aisle',id:'a',position:[0,0,0],length:10,bays:10,levels:2,fill:0.9}]};
 console.log(JSON.stringify(O.validateOperations({operations:1,stock:{a:{hold:[{reason:'x',share:1,until:100}]}}},s)));}
if(T==='maint'){const r=O.maintenanceCalendar(sc,ops,[{what:'door1',at:0,takes:28800}],{days:1,seeds:[1]});console.log('yard dock out all day: trucks listed',r.days[0].trucks.length,'tooFew',r.days[0].tooFew);
 const one=structuredClone(ops);one.yards[0].appointments[0].doors=['door1'];const q=O.maintenanceCalendar(sc,one,[{what:'door1',at:0,takes:28800}],{days:1,seeds:[1]});console.log('T01 may only go to door1:',q.days[0].trucks.length,q.days[0].tooFew);}
