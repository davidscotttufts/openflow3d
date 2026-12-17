import * as O from '../dist/operations/index.js';
import { Simulation } from '../dist/core/simulation.js';
import {readFileSync} from 'node:fs';
const J=f=>JSON.parse(readFileSync('examples/operations/'+f+'.json'));console.warn=()=>{};
const mk=(staging,interval=30)=>[{version:1,seed:1,duration:9000,nodes:[{type:'dock',id:'d',position:[0,0,0],mode:'inbound',interval:3600,output:'k',maneuverTime:60,handlingTime:10,capacity:10},{type:'sink',id:'k'},{type:'source',id:'s',interval,output:'b'},{type:'track',id:'b',path:{start:[10,0.5,0],heading:180,segments:[{straight:9}]},exits:['d']}]},{operations:1,docks:{d:{mode:'both',...(staging&&{staging:{capacity:20,loadTime:12}}),appointments:[{id:'A',at:1000,loads:5,takes:4,leaveBy:1300},{id:'B',at:3000,loads:8,takes:8,leaveBy:3500}]}}}];
for(const st of [true,false]){const [s,o]=mk(st);const {built,sim}=O.runOperations(s,o);console.log('staging',st,built.doors[0].visits.map(v=>[v.id,'booked to bring',v.planned,'unloaded',v.unloaded,'loaded',v.loaded].join(' ')),'sink',sim.metrics.count('k.consumed'));const p=O.planAgainstActual(s,o,{now:8000,seeds:[1]});console.log(' plan done',p.points.find(x=>x.t===8000).done,'booked',p.points.find(x=>x.t===8000).booked,'(5+4+8+8=25)');}
// short route
let worse=0,n=0;{const sim=new Simulation({seed:1});const {Crew}=await import('../dist/core/equipment/crew.js');const crew=new Crew(sim,{id:'c',home:{x:0,y:0,z:0}});const mkA=(id,route)=>new O.PickArea(sim,{id,position:{x:0,y:0,z:0},aisles:4,bays:8,crew,route,desk:[-2,5]});
 const A=['serpentine','return','short'].map(r=>mkA(r,r));let best=0,gap=0;for(let i=0;i<400;i++){const k=1+i%6;const lines=Array.from({length:k},()=>({sku:'S'+(1+Math.floor(sim.rngFor('z').next()*64))}));const L=A.map(a=>a.length(a.sequence(lines)));n++;if(L[2]>Math.min(L[0],L[1])+1e-9)worse++;
 const perm=l=>l.length<2?[l]:l.flatMap((x,j)=>perm([...l.slice(0,j),...l.slice(j+1)]).map(p=>[x,...p]));const stops=A[2].sequence(lines).map(({end,...q})=>q);const opt=Math.min(...perm(stops).map(p=>A[2].length(p)));if(L[2]>opt+1e-9)gap++;}console.log('short worse',worse,'of',n,'not optimal',gap);}
// watching changes nothing
{const f=(a)=>{const r=O.runOperations(J('ship-waves'),J('ship-waves-operations'),a?{activities:true,floor:true}:{});return JSON.stringify(r.built.doors.map(d=>d.visits))+r.built.kpis.map(k=>k.value(r.sim))};console.log('watch same',f(0)===f(1));}
