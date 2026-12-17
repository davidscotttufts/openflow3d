import vm from 'node:vm';import {readFileSync} from 'node:fs';
const ctx=vm.createContext({console,performance,TextEncoder,TextDecoder,URL,setTimeout,clearTimeout,structuredClone});ctx.window=ctx;ctx.self=ctx;ctx.globalThis=ctx;
for(const f of ['openflow3d.js','openflow3d-tools.js'])vm.runInContext(readFileSync('../dist/standalone/'+f,'utf8'),ctx);
ctx.dxf=readFileSync('../test/fixtures/dxf/left-turn.dxf','utf8');
console.log(vm.runInContext(`const s=OpenFlow3D.layoutToScenario(OpenFlow3D.dxfToLayout(dxf));JSON.stringify([OpenFlow3D.staticChecks(s).map(c=>c.status),OpenFlow3D.validateScenario(s).length,OpenFlow3D.runScenario(s,{duration:600}).built.kpis.length])`,ctx));
