import {readFileSync} from 'node:fs';import {Box3} from 'three';
import {loadModels} from '../dist/three/index.js';
import * as T from '../dist/three/index.js';
const m=JSON.parse(readFileSync('m.json'));const ab=f=>{const b=readFileSync(f);return b.buffer.slice(b.byteOffset,b.byteOffset+b.length)};
for(const slot of ['load:tote','aisle.shuttle','node:pack']){const e=m[slot]??m['load:tote'];
 for(const spec of [{...e,src:ab(e.src)},{...e,offset:undefined,src:ab(e.src)}]){const lib=await loadModels({[slot]:spec});const p=lib.get(slot);const k=Object.keys(p);const o=p.object??p.root??p.scene??p.template;const b=new Box3().setFromObject(o??p);console.log(slot,'offset',spec.offset,'->',JSON.stringify(b.min),JSON.stringify(b.max),o?'':k.join());}}
