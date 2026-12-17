import * as O from '../dist/operations/index.js';
import { Simulation } from '../dist/core/simulation.js';
import {readFileSync} from 'node:fs';
const J=f=>JSON.parse(readFileSync('examples/operations/'+f+'.json'));
const T=process.argv[2];
if(T==='hold'){const s={version:1,seed:1,duration:400,nodes:[{type:'aisle',id:'a',position:[0,0,0],bays:10,levels:2,fill:{share:0.9,skus:4}}]};
 for(const hold of [[{reason:'quality check',skus:['SKU-0001']}],[{reason:'recount',share:1,until:100},{reason:'damaged',skus:['SKU-0001']}],[{reason:'damaged',skus:['SKU-0001']},{reason:'recount',share:1,until:100}]]){
 const o={operations:1,stock:{a:{hold}}};const v=O.validateOperations(o,s);if(v.length){console.log(JSON.stringify(v));continue}
 const sim=new Simulation({seed:1});const b=O.buildOperations(sim,s,o);const q=()=>O.stockState(b).items.find(i=>/0*1$/.test(i.sku));
 sim.run(50);const a=JSON.stringify(q());sim.run(100);console.log(JSON.stringify(hold),'t50',a,'t150',JSON.stringify(q()));}}
if(T==='csv'){const sc=J('ship-waves'),ops=J('ship-waves-operations');const ty=J('truck-yard'),to=J('truck-yard-operations');
 const imp=(s,o,x)=>{try{const r=O.importOperations(s,o,x);return {iss:r.issues,tr:r.trucks,or:r.orders,start:r.start,prob:r.problems,ig:r.ignored,d:Object.fromEntries(Object.entries(r.operations.docks??{}).map(([k,v])=>[k,v.appointments])),y:r.operations.yards?.map(y=>y.appointments),l:r.operations.orders?.[0]?.list}}catch(e){return 'THROW '+e.message}};
 const show=(n,r)=>console.log('--',n,JSON.stringify(r).slice(0,900));
 const D={'D1':'door-1','D2':'door-2'};
 show('midnight dates',imp(sc,ops,{trucks:'Truck,Dock Door,ETA,ETD\nA,D1,2026-03-02 23:30,2026-03-03 00:30\nB,D2,2026-03-02 22:00,2026-03-03 01:00',doors:D}));
 show('clock over midnight',imp(sc,ops,{trucks:'Truck,Dock Door,ETA,ETD\nA,D1,23:30,00:30\nB,D2,22:00,23:00',doors:D}));
 show('clock with start 18:00',imp(sc,ops,{trucks:'Truck,Dock Door,ETA,ETD\nA,D1,23:30,23:50\nB,D2,02:00,03:00',doors:D,start:'2026-03-02 18:00'}));
 show('offset',imp(sc,ops,{trucks:'Truck,Dock Door,ETA,ETD\nA,D1,2026-03-02T06:00+02:00,2026-03-02T08:00:30.5Z\nB,D2,2026-02-29 06:00,',doors:D}));
 show('semicolon quoted',imp(sc,ops,{trucks:'﻿Truck;Dock Door;ETA;ETD;Pallets\r\n"A;1";door-1;3600;7200;"12"\r\nB;DOOR-2;3600;7200;1,5\r\nB;door-2;3600;7200;0\r\nC;door-2;-5;7200;2\r\n\r\nD;door-2;7200;7200;2\r\nE;door-2;1;7200;999'}));
 show('orders',imp(sc,ops,{trucks:'Truck,Door,ETA,ETD\nA,door-1,3600,7200\nB,door-2,3600,7200',orders:'Order No,Item,Created,Truck,Qty\n1,X,10,A,5\n1,Y,,A,1\n2,Z,bad,A,1\n2,Z,20,A,1\n3,Q,30,ZZ,1\n4,,40,A,1\n1,W,10,B,1\n5,S,50,,2'}));
 show('yard dock col',imp(ty,to,{trucks:'Truck,Door,ETA,ETD,Pallets\nA,,06:00,07:00,10\nB,door1,06:00,07:00,10\nC,nope,06:00,07:00,10\nD,constructor,06:00,07:00,1\n__proto__,door1,06:00,07:00,10'}));
 show('empty',imp(sc,ops,{trucks:''}));show('head only',imp(sc,ops,{trucks:'Truck,ETA\n'}));
 show('dst/unix',imp(sc,ops,{trucks:'Truck,Door,ETA,ETD\nA,door-1,1772431200,1772434800\nB,door-2,1772431200,1772434800'}));
 const A=x=>{try{return O.importArrivals(to,x.c,x.o)}catch(e){return 'THROW '+e.message}};
 show('arr',A({c:'truck,arrived,status\nT01,700,\nT02,,no-show\nT03,,\nT99,5,\nT04,2026-03-02 06:00,x',o:{start:'2026-03-02 05:00'}}));show('arr nostart',A({c:'truck,arrived\nT04,2026-03-02 06:00',o:{}}));show('arr both',A({c:'truck,arrived,status\nT01,700,cancelled'}));
}
