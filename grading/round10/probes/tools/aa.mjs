import {pairedComparison,replicateScenario,summarize} from '../dist/core/index.js';
const mk=(dummy,rate)=>({version:1,streams:'shared',dt:0.1,nodes:[
 {type:'source',id:'in',output:'belt',interval:{exp:20},load:{dest:['out','out','out','out','out','out','out','out','out','rej']}},
 ...(dummy?[{type:'source',id:'d',output:'dt',interval:{exp:50}},{type:'sink',id:'dt'}]:[]),
 {type:'track',id:'belt',path:{start:[0,.8,0],segments:[{straight:10}]},exits:['out','rej']},{type:'sink',id:'out'},{type:'sink',id:'rej'}],
 kpis:[{name:'rejects',count:'rej.consumed'},{name:'out',count:'out.consumed'},{name:'tis',mean:'out.timeInSystem'}]});
const N=200;
for(const n of [2,3,5,10]){const sig=[0,0,0];let z=0;let m=n>5?60:N;
 for(let i=0;i<m;i++){const seeds=Array.from({length:n},(_,k)=>1000*n+i*n+k);
  const d=pairedComparison(mk(false),mk(true),{seeds,duration:900});d.forEach((x,k)=>{if(x.significant)sig[k]++;if(k===0&&x.significant&&x.diff.sd===0)z++;});}
 console.log(n,'seeds: false-significant share',sig.map(x=>(x/m).toFixed(3)).join(' '),'of rejects with sd 0:',z);}
