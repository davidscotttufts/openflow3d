import {layoutToScenario,dxfToLayout,validateScenario,runScenario} from '../dist/core/index.js';
const warn=[];const L=(l,o={})=>{warn.length=0;const s=layoutToScenario(l,{onWarning:m=>warn.push(m),...o});return s;};
const show=(s)=>s.nodes.map(n=>n.type+':'+n.id+'->'+(n.exits??n.output??'')).join('  ');
console.log('A nearest station', show(L({conveyors:[{id:'belt1',points:[[0,0],[10,0]]},{id:'belt2',points:[[0,1.2],[10,1.2]]}],stations:[{id:'st1',at:[10.4,0]},{id:'st2',at:[10.4,1.2]}]})),warn);
console.log('B divert', show(L({conveyors:[{id:'main',points:[[0,0],[10,0]]},{id:'left',points:[[10,0],[10,8]]},{id:'right',points:[[10,0],[10,-8]]}],stations:[]})),warn);
console.log('C branch off side', show(L({conveyors:[{id:'main',points:[[0,0],[20,0]]},{id:'spur',points:[[10,0],[10,8]]}],stations:[]})),warn);
console.log('D output nearest', show(L({conveyors:[{id:'in1',points:[[0,0],[10,0]]},{id:'in2',points:[[0,1.2],[10,1.2]]},{id:'out2',points:[[11,1.2],[20,1.2]]},{id:'out1',points:[[11,0],[20,0]]}],stations:[{id:'st1',at:[10.5,0]},{id:'st2',at:[10.5,1.2]}]})),warn);
console.log('E loops', show(L({conveyors:[{id:'loop',points:[[0,0],[10,0],[10,10],[0,10],[0,0]]},{id:'spur',points:[[0,0],[-8,0]]}],stations:[]})),warn);
// random fuzz: valid scenario or a warning, no throw
let r=1;const rnd=()=>(r=(r*16807)%2147483647)/2147483647;let bad=0;
for(let t=0;t<1500;t++){const p=()=>[Math.round(rnd()*12)*(rnd()<.5?1:.7),Math.round(rnd()*12)];
 const l={conveyors:Array.from({length:1+Math.floor(rnd()*7)},()=>({points:Array.from({length:2+Math.floor(rnd()*3)},p)})),stations:Array.from({length:Math.floor(rnd()*4)},()=>({at:p()}))};
 try{const s=L(l);const v=validateScenario(s);if(v.length&&bad++<3)console.log('invalid',JSON.stringify(l),v[0]);else if(!v.length)runScenario(s,{duration:60});}catch(e){if(bad++<3)console.log('THROW',e.message.slice(0,300),JSON.stringify(l));}}
console.log('bad',bad);
const dxf=(n,f)=>'0\nSECTION\n2\nENTITIES\n'+Array.from({length:n},(_,i)=>{const[a,b,c,d]=f(i);return`0\nLINE\n8\nconv\n10\n${a}\n20\n${b}\n11\n${c}\n21\n${d}\n`}).join('')+'0\nENDSEC\n0\nEOF\n';
for(const n of [2000,4000,8000]){let t=performance.now();const lay=dxfToLayout(dxf(n,i=>[0,0,10+i,5]));const t1=performance.now()-t;t=performance.now();let m='';try{layoutToScenario(lay)}catch(e){m=e.message}console.log('star',n,Math.round(t1),'ms import',Math.round(performance.now()-t),'ms wire',m);}
for(const n of [2000,4000,8000]){let t=performance.now();const lay=dxfToLayout(dxf(n,i=>[i*3,0,i*3+1,0]));layoutToScenario(lay);console.log('row',n,Math.round(performance.now()-t))}
