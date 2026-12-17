import * as O from '../dist/operations/index.js';
import {readFileSync} from 'node:fs';
const J=f=>JSON.parse(readFileSync('examples/operations/'+f+'.json'));console.warn=()=>{};
const Y=J('truck-yard'),YO=J('truck-yard-operations');
const plans=[{name:'a',changes:[{out:'door1',from:3600,to:20000}]},{name:'b',changes:[{truck:'T05',cancel:true}]}];const r=O.tryChanges(Y,YO,plans,{seeds:[1,2,3]});
const val=(s,o)=>[1,2,3].map(seed=>{const x=O.runOperations(s,o,{seed,streams:'separate'});return Object.fromEntries(x.built.kpis.map(k=>[k.name,k.value(x.sim)]))});const A=val(Y,YO);
for(const p of plans){const c=O.applyChanges(Y,YO,p.changes);const B=val(c.scenario,c.operations);for(const d of r.results.find(q=>q.name===p.name).differences){const n=d.name??d.kpi;const m=l=>l.reduce((a,b)=>a+b[n],0)/3;console.log(p.name,n,JSON.stringify(d).slice(0,250),'| direct',m(A),m(B))}}
const base=(dock,more={})=>({version:1,seed:1,duration:9000,nodes:[{type:'dock',id:'d',position:[0,0,0],mode:'inbound',interval:3600,output:'k',maneuverTime:60,handlingTime:10,capacity:10},{type:'sink',id:'k'},{type:'source',id:'s',interval:30,output:'b'},{type:'track',id:'b',path:{start:[10,0.5,0],heading:180,segments:[{straight:9}]},exits:['d']}]});
const ops={operations:1,docks:{d:{mode:'both',staging:{capacity:20,loadTime:12},closures:[{from:100,to:1000}],appointments:[{id:'A',at:100,loads:5,takes:4,leaveBy:1300},{id:'B',at:1000,direction:'outbound',loads:3},{id:'C',at:2000,direction:'inbound',loads:2}]}}};
const v=O.validateOperations(ops,base());if(v.length)console.log(JSON.stringify(v));const {built,sim}=O.runOperations(base(),ops);for(const x of built.doors[0].visits)console.log(JSON.stringify(x));console.log(['loads','loaded','leftLate','trucks','arrivals'].map(k=>k+sim.metrics.count('d.'+k)).join(' '));
// end of run: late truck still there; run ends exactly
const w=O.findProblems(Y,YO,{duration:14400});console.log(w.problems.slice(0,4).map(p=>p.kind+' '+p.what+' '+p.seconds).join('; '));
const p=O.proveSite(Y,YO,{seeds:[1]});console.log('verify',O.verifySiteProof(Y,YO,p).ok,O.verifySiteProof(Y,{...YO,yards:[{...YO.yards[0],serve:'arrival'}]},p).ok);
const c=O.compareSites([{name:'a',scenario:Y,operations:YO},{name:'b',scenario:Y,operations:YO}],{seeds:[1,2]});console.log('same',c.results[0].differences.every(d=>(d.difference?.mean??d.diff?.mean??d.mean)===0));
