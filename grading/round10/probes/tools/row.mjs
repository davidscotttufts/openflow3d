import {dxfToLayout,layoutToScenario} from '../dist/core/index.js';
const n=20000;const t=performance.now();const l=dxfToLayout('0\nSECTION\n2\nENTITIES\n'+Array.from({length:n},(_,i)=>`0\nLINE\n8\nconv\n10\n${i%200*5}\n20\n${Math.floor(i/200)*3}\n11\n${i%200*5+4}\n21\n${Math.floor(i/200)*3}\n`).join('')+'0\nENDSEC\n0\nEOF\n');console.log(l.conveyors.length,Math.round(performance.now()-t),'ms');layoutToScenario(l);console.log(Math.round(performance.now()-t),'ms');
// star again at 1000 for the report
const s=(n)=>({conveyors:Array.from({length:n},(_,i)=>({points:[[0,0],[10+i,5]]})),stations:[]});for(const k of [1000,2000]){const t=performance.now();layoutToScenario(s(k));console.log('star',k,Math.round(performance.now()-t),'ms');}
