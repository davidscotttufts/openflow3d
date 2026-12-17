import { runScenario, buildScenario } from '../dist/scenario/index.js';
const spec={version:1,duration:1200,nodes:[
 {type:'sink',id:'A'},{type:'sink',id:'B'},
 {type:'station',id:'checkA',position:[9,0,0],processTime:1,output:'A'},{type:'station',id:'checkB',position:[9,0,5],processTime:1,output:'B'},
 {type:'fleet',id:'f',vehicles:1,waypoints:{h:[0,0,5],p:[0,0,0],a:[5,0,0],b:[5,0,5]},lanes:[['h','p'],['p','a'],['a','b'],['b','h']],pickups:[{id:'p1',at:'p'}],dropoffs:[{id:'da',at:'a',output:'checkA'},{id:'db',at:'b',output:'checkB'}]},
 {type:'source',id:'s',output:'p1',interval:30,limit:10,load:{dest:'B'}}],
 failures:[{target:'checkB',at:60,duration:120}]};
const sim=new (await import('../dist/core/index.js')).Simulation({seed:1});buildScenario(sim,spec);sim.run(1200);
console.log('A',sim.metrics.count('A.consumed'),'B',sim.metrics.count('B.consumed'),'warnings',sim.warnings);
