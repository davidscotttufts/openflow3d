import { Simulation, StorageAisle, Sink } from '../dist/core/index.js';
const sim=new Simulation({seed:1});let n=0;const a=new StorageAisle(sim,{id:'a',position:{x:0,y:0,z:0},levels:1,bays:3,depth:2,output:new Sink(sim,{id:'o',onConsume:()=>n++})});
a.fill(8);for(let i=0;i<8;i++){const av=a.available();const l=av.find(x=>a.slotAddress(a.locate(x).slot).deep===1)??av[0];if(l)a.retrieve(l);sim.run(120)}
console.log('8 stored, all asked for one by one, deep first: came out',n,'relocations',sim.metrics.count('a.relocations'));
