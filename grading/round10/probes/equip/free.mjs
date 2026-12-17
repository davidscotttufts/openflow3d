import { Simulation, StorageAisle, Sink } from '../dist/core/index.js';
const sim=new Simulation({seed:1});const s=new Sink(sim,{id:'out'});
const a=new StorageAisle(sim,{id:'a',position:{x:0,y:0,z:0},levels:1,bays:2,depth:2,output:s});
a.fill(7);
const deep=a.available().find(l=>a.slotAddress(a.locate(l).slot).deep===1&&a.slots[a.slotIndex({...a.slotAddress(a.locate(l).slot),deep:0})]);
a.retrieve(deep);a.accept(sim.createLoad({},'x'));
let last;for(let t=0;t<60;t+=.5){sim.run(.5);const empty=a.slots.filter(x=>!x).length;const k=`free ${a.freePlaces} empty slots ${empty}`;if(k!==last)console.log(sim.time.toFixed(1),k,'shuttle',JSON.stringify(sim.metrics.count('a.relocations')));last=k;}
