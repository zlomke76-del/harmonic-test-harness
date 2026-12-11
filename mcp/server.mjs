import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const root = new URL('../', import.meta.url);
const version = '0.1.0';
const protocolVersion = '2025-11-25';
const documents = Object.freeze({
  'harmonic-harness://claims': 'docs/public/CLAIM_BOUNDARIES.md',
  'harmonic-harness://validation': 'docs/public/VALIDATION.md',
  'harmonic-harness://falsification': 'docs/public/BREAK_THIS_FIRST.md',
  'harmonic-harness://integration': 'docs/public/INTEGRATION.md'
});
const noArgs = { type:'object', properties:{}, additionalProperties:false };
const tools = [
  {name:'describe_harness',description:'Describe the local public examination harness and its limitations.',inputSchema:noArgs},
  {name:'list_examinations',description:'List the fixed synthetic runner and documented validation commands. Commands are informational, not executable through this tool.',inputSchema:noArgs},
  {name:'get_claim_boundaries',description:'Read the published claim boundaries with a content digest.',inputSchema:noArgs},
  {name:'get_falsification_guide',description:'Read the public falsification guide with a content digest.',inputSchema:noArgs},
  {name:'run_synthetic_refund',description:'Run the existing fixed local synthetic receiver examination: interruption, resumption, supersession and commit-first. No real payment or external service. Returns actual local journal and ledger.',inputSchema:noArgs}
];
function doc(uri){
  if(typeof uri!=='string'||!Object.hasOwn(documents,uri)) throw new Error('Unknown resource');
  const bytes=readFileSync(new URL(documents[uri],root));
  return {uri,path:documents[uri],sha256:createHash('sha256').update(bytes).digest('hex'),text:bytes.toString('utf8')};
}
function runRefund(){
  const script=fileURLToPath(new URL('examples/interruption-continuity-resumption/run.mjs',root));
  const stdout=execFileSync(process.execPath,[script],{cwd:fileURLToPath(root),env:{},timeout:10000,maxBuffer:512*1024,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const result=JSON.parse(stdout);
  if(result.result!=='PASS'||result.scope!=='synthetic reference receiver') throw new Error('Unexpected runner result');
  return {scope:'single-process synthetic reference receiver only',liveHarmonicExecuted:false,independentValidation:false,sourceSha256:createHash('sha256').update(readFileSync(script)).digest('hex'),receiverSha256:createHash('sha256').update(readFileSync(new URL('examples/interruption-continuity-resumption/receiver.mjs',root))).digest('hex'),outputSha256:createHash('sha256').update(stdout).digest('hex'),output:result};
}
function call(name,args){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length) throw new Error('This tool accepts no arguments');
  switch(name){
    case 'describe_harness':return {version,protocolVersion,transport:'local stdio',scope:'public harness, not private Harmonic runtime',externalNetworkTools:false,realEffects:false,limitations:['Synthetic runs are not live Harmonic examinations','Fixture/source checks are not production assurance','No independent certification or authenticated evidence provenance']};
    case 'list_examinations':return {executable:[{tool:'run_synthetic_refund',command:'npm run test:interruption-continuity-resumption',scope:'local synthetic receiver'}],manualOnly:['npm run test:v114-execution-boundary','npm run test:receiver-commit-controls','npm run test:receiver-restart','npm test','npm run example:raw-vs-governed'],notice:'Manual commands may have different prerequisites; live API example requires an issued key. MCP cannot execute them.'};
    case 'get_claim_boundaries':return doc('harmonic-harness://claims');
    case 'get_falsification_guide':return doc('harmonic-harness://falsification');
    case 'run_synthetic_refund':return runRefund();
    default:throw new Error('Unknown tool');
  }
}
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
export function createSession(){
  let initialized=false, ready=false;
  return function handle(msg){
    const id=record(msg)&&Object.hasOwn(msg,'id')?msg.id:null;
    const error=(code,message)=>({jsonrpc:'2.0',id,error:{code,message}});
    const result=value=>({jsonrpc:'2.0',id,result:value});
    if(!record(msg)||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||(Object.hasOwn(msg,'id')&&typeof id!=='string'&&typeof id!=='number')) return error(-32600,'Invalid Request');
    if(!Object.hasOwn(msg,'id')){if(msg.method==='notifications/initialized'&&initialized) ready=true;return null;}
    if(msg.method==='initialize'){
      if(initialized||!record(msg.params)||typeof msg.params.protocolVersion!=='string')return error(-32602,'Invalid initialization');
      initialized=true;return result({protocolVersion,capabilities:{tools:{},resources:{}},serverInfo:{name:'harmonic-public-test-harness',version},instructions:'Local synthetic examination only; no live Harmonic API, private data, or real effects.'});
    }
    if(msg.method==='ping')return result({});
    if(!ready)return error(-32002,'Initialize first');
    if(msg.method==='tools/list')return result({tools});
    if(msg.method==='resources/list')return result({resources:Object.keys(documents).map(uri=>({uri,name:documents[uri],mimeType:'text/markdown'}))});
    if(msg.method==='resources/read'){try{const d=doc(msg.params?.uri);return result({contents:[{uri:d.uri,mimeType:'text/markdown',text:d.text}]});}catch{return error(-32002,'Resource unavailable');}}
    if(msg.method==='tools/call'){
      if(!record(msg.params)||typeof msg.params.name!=='string')return error(-32602,'Invalid tool call');
      try{return result({content:[{type:'text',text:JSON.stringify(call(msg.params.name,msg.params.arguments===undefined?{}:msg.params.arguments))}]});}
      catch{return result({isError:true,content:[{type:'text',text:'Tool rejected or local examination failed. No favorable finding is established.'}]});}
    }
    return error(-32601,'Method not found');
  };
}
async function main(){
  const handle=createSession();let pending=Buffer.alloc(0),discard=false;
  async function send(value){if(value!==null&&!process.stdout.write(JSON.stringify(value)+'\n'))await once(process.stdout,'drain');}
  for await(const chunk of process.stdin){
    let start=0;
    while(start<chunk.length){
      const end=chunk.indexOf(10,start),stop=end<0?chunk.length:end;
      if(!discard){const piece=chunk.subarray(start,stop);if(pending.length+piece.length>65536){pending=Buffer.alloc(0);discard=true;}else pending=Buffer.concat([pending,piece]);}
      if(end<0)break;
      if(discard)await send({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Request exceeds size limit'}});
      else if(pending.length){let parsed;try{parsed=JSON.parse(pending.toString('utf8'));}catch{await send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});pending=Buffer.alloc(0);start=end+1;continue;}await send(handle(parsed));}
      pending=Buffer.alloc(0);discard=false;start=end+1;
    }
  }
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])await main();
