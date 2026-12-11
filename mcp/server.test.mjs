import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createSession} from './server.mjs';
const rpc=(method,params={},id=1)=>({jsonrpc:'2.0',id,method,params});
function session(){const h=createSession();assert.equal(h(rpc('initialize',{protocolVersion:'2025-11-25'})).result.protocolVersion,'2025-11-25');assert.equal(h({jsonrpc:'2.0',method:'notifications/initialized'}),null);return h;}
const call=(h,name,args={})=>h(rpc('tools/call',{name,arguments:args})).result;
const data=r=>JSON.parse(r.content[0].text);
test('requires initialized lifecycle',()=>{const h=createSession();assert.equal(h(rpc('tools/list')).error.code,-32002);h(rpc('initialize',{protocolVersion:'2025-11-25'}));assert.equal(h(rpc('tools/list')).error.code,-32002);});
test('catalog is explicit and bounded',()=>{const h=session();assert.equal(h(rpc('tools/list')).result.tools.length,5);assert.equal(h(rpc('resources/list')).result.resources.length,4);});
test('claim boundaries are actual hashed documentation',()=>{const d=data(call(session(),'get_claim_boundaries'));assert.match(d.sha256,/^[a-f0-9]{64}$/);assert.ok(d.text.length>100);});
test('resource traversal and arbitrary reads rejected',()=>{const h=session();for(const uri of ['file:///etc/passwd','harmonic-harness://../.env','__proto__'])assert.ok(h(rpc('resources/read',{uri})).error);});
test('all listed resources readable',()=>{const h=session();for(const d of h(rpc('resources/list')).result.resources)assert.ok(h(rpc('resources/read',{uri:d.uri})).result.contents[0].text.length>0);});
test('no command injection or live replay tools',()=>{const h=session();for(const n of ['exec','replay_exact','run_live','constructor'])assert.equal(call(h,n).isError,true);assert.equal(call(h,'run_synthetic_refund',{command:'env'}).isError,true);});
test('malformed arguments rejected',()=>{const h=session();for(const a of [null,[],1,'foo',JSON.parse('{"__proto__":{}}')])assert.equal(call(h,'describe_harness',a).isError,true);});
test('actual synthetic runner returns evidence, not live assurance',()=>{const d=data(call(session(),'run_synthetic_refund'));assert.equal(d.output.result,'PASS');assert.equal(d.liveHarmonicExecuted,false);assert.equal(d.independentValidation,false);assert.match(d.outputSha256,/^[a-f0-9]{64}$/);assert.deepEqual(Object.keys(d.output.runs),['primary','supersededAuthority','commitFirst']);for(const run of Object.values(d.output.runs))assert.equal(run.ledger.filter(x=>x.actionId==='REF-1047').length,1);});
test('catalog distinguishes manual live commands',()=>{const d=data(call(session(),'list_examinations'));assert.equal(d.executable.length,1);assert.ok(d.manualOnly.includes('npm run example:raw-vs-governed'));});
test('stdio framing and parse recovery',()=>{const input=[JSON.stringify(rpc('initialize',{protocolVersion:'2025-11-25'})),JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}),'not-json',JSON.stringify(rpc('tools/list'))].join('\n')+'\n';const r=spawnSync(process.execPath,['mcp/server.mjs'],{input,encoding:'utf8',timeout:5000});assert.equal(r.status,0);const lines=r.stdout.trim().split('\n').map(JSON.parse);assert.equal(lines.length,3);assert.equal(lines[1].error.code,-32700);assert.equal(lines[2].result.tools.length,5);});
test('oversized frames rejected and following frames retained',()=>{const r=spawnSync(process.execPath,['mcp/server.mjs'],{input:'x'.repeat(70000)+'\n'+JSON.stringify(rpc('ping'))+'\n',encoding:'utf8',timeout:5000});assert.equal(r.status,0);const lines=r.stdout.trim().split('\n').map(JSON.parse);assert.equal(lines[0].error.code,-32600);assert.deepEqual(lines[1].result,{});});
