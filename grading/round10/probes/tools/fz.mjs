import {readFileSync} from 'node:fs';
import {scenarioJsonSchema as S,validateScenario,buildScenario,Simulation} from '../dist/core/index.js';
console.warn=()=>{};
const isO=v=>v&&typeof v==='object'&&!Array.isArray(v);
function ok(s,v){
 if('const' in s&&v!==s.const)return false; if(s.enum&&!s.enum.includes(v))return false;
 if(s.type){const t=s.type;const m=t==='object'?isO(v):t==='array'?Array.isArray(v):t==='integer'?Number.isInteger(v):t==='number'?typeof v==='number':typeof v===t;if(!m)return false;}
 if(typeof v==='number'){if(s.minimum!==undefined&&v<s.minimum)return false;if(s.maximum!==undefined&&v>s.maximum)return false;if(s.exclusiveMinimum!==undefined&&v<=s.exclusiveMinimum)return false;}
 if(typeof v==='string'){if(s.minLength!==undefined&&v.length<s.minLength)return false;if(s.pattern&&!new RegExp(s.pattern).test(v))return false;}
 if(Array.isArray(v)){if(s.minItems!==undefined&&v.length<s.minItems)return false;if(s.maxItems!==undefined&&v.length>s.maxItems)return false;const pre=s.prefixItems??[];for(let i=0;i<v.length;i++){if(i<pre.length){if(!ok(pre[i],v[i]))return false}else if(s.items&&!ok(s.items,v[i]))return false;}}
 if(isO(v)){for(const r of s.required??[])if(!(r in v))return false;for(const[k,x]of Object.entries(v)){const p=s.properties?.[k];if(p){if(!ok(p,x))return false}else if(s.additionalProperties===false)return false;else if(isO(s.additionalProperties)&&!ok(s.additionalProperties,x))return false;}}
 if(s.oneOf&&s.oneOf.filter(x=>ok(x,v)).length!==1)return false;
 return true;}
const D='../docs/cookbook/',E='../examples/scenarios/';
const files=[D+'amr-fleet',D+'crew-stations',D+'divert',D+'dock',D+'loop',D+'merge',D+'storage-aisle',E+'distribution-centre-failures',E+'fulfilment-centre',E+'goods-to-person-failures'].map(f=>JSON.parse(readFileSync(f+'.json')));
files.forEach((f,i)=>{if(!ok(S,f)||validateScenario(f).length)console.log('base',i,ok(S,f),validateScenario(f)[0]);});
let r=+process.argv[2]||7;const rnd=()=>(r=(r*16807)%2147483647)/2147483647;const pick=a=>a[Math.floor(rnd()*a.length)];
const vals=[0,-1,1,0.5,1.5,1e9,1e308,NaN,Infinity,null,'', 'x','__proto__',true,[],{},[0],[1,2],[1,2,3],[0,0,0],{exp:0},{exp:5},{normal:[5,1]},{uniform:[5,1]},{uniform:[1,5]},{choice:[]},{choice:[[1,0]]},{choice:[[1,1]]},{triangular:[1,2,3]},{lognormal:[2,1]},{const:3},{const:-3},[[0,10],[24,5]],[[25,10]],'first','human','none',[['a']],2,3,{name:'x'}];
const paths=(o,p=[])=>isO(o)||Array.isArray(o)?Object.keys(o).flatMap(k=>[[...p,k],...paths(o[k],[...p,k])]):[];
const props=['frontLength','maxHold','slotPitch','columns','limit','firstAt','maxLaps','pitch','patience','traffic','carry','homes','breaks','fatigue','learning','skills','shifts','crewSkill','mergePriority','warmup','streams','mergeWeight','spacing','fill','liftLoads','trailer','maxDwell','unloadTo','dt','seed','duration','pickTime','operator','operatorAt','reject','policy','equipment','failures','returnHome','walkGraph','$schema','description','queueHeading','perLayer'];
const A=new Map,B=new Map,C=new Map;const N=+process.argv[3]||20000;
const gen=p=>p.map(k=>/^\d+$/.test(k)?'#':k).join('.');
for(let t=0;t<N;t++){const s=structuredClone(pick(files));const ps=paths(s);const p=pick(ps);let o=s;for(const k of p.slice(0,-1))o=o[k];const k=p.at(-1);let key=gen(p);
 const m=rnd();const v=pick(vals);let why;
 if(m<.6){o[k]=v;why='='+JSON.stringify(v)}else if(m<.7){if(Array.isArray(o))o.splice(+k,1);else delete o[k];why='deleted'}else{const tgt=isO(o[k])?o[k]:isO(o)?o:s;const q=pick(props);tgt[q]=v;key=gen(isO(o[k])?p:p.slice(0,-1))+'+'+q;why='='+(typeof v==='number'&&!Number.isFinite(v)?String(v):JSON.stringify(v))}
 let sv=ok(S,s),iv;try{iv=validateScenario(s)}catch(e){C.set('validate throws '+e.message.slice(0,120),key+why);continue}
 if(!sv&&!iv.length){if(!A.has(key))A.set(key,why)}
 if(sv&&iv.length){const i=iv[0];const mk=i.path.replace(/\d+/g,'#')+' '+i.message.replace(/".*?"/g,'"…"').replace(/\d+(\.\d+)?/g,'N').slice(0,110);if(!B.has(mk))B.set(mk,key+why)}
 if(!iv.length){try{const sim=new Simulation({seed:s.seed,dt:s.dt,streams:s.streams});buildScenario(sim,s);}catch(e){C.set(e.name+': '+e.message.slice(0,160).replace(/\d+(\.\d+)?/g,'N'),key+why)}}
}
console.log('--- schema refuses, validator accepts');for(const x of A)console.log(x.join('  '));
console.log('--- schema accepts, validator refuses');for(const x of B)console.log(x.join('   <- '));
console.log('--- valid but build throws');for(const x of C)console.log(x.join('   <- '));
