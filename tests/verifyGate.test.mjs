import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fingerprint, loadPolicy, status, main, buildReviewContext, resolveReviewerRuntime } from '../scripts/verify-gate.mjs';

const write = (root, file, value) => {
  const path=join(root,file);mkdirSync(join(path,'..'),{recursive:true});
  writeFileSync(path,typeof value==='string'?value:JSON.stringify(value,null,2));
};
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'ma-gate-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
  git('init','-q');git('config','user.name','Gate Test');git('config','user.email','gate@example.invalid');
  write(root,'.gitignore','governance/evidence/*\n');
  write(root,'source.txt','baseline');
  write(root,'package.json',{name:'gate-fixture',version:'1.0.0',scripts:{check:'node -e "process.exit(0)"'}});
  const phases=['phase-0','phase-1'].map((id,i)=>({id,name:id,gate:'gates/'+id+'.json',dependsOn:i?['phase-0']:[]}));
  write(root,'governance/roadmap.json',{schemaVersion:1,baselineCommit:'fixture',phases});
  const checks=[{id:'automated-check',method:'command',role:'tool',command:'npm-check',criteria:'Pass fixture command'},{id:'review',method:'attestation',role:'reviewer',criteria:'Check source'},{id:'device',method:'attestation',role:'owner',criteria:'Check device'}];
  for(const p of phases)write(root,'governance/'+p.gate,{schemaVersion:1,id:p.id,name:p.name,scope:['fixture'],checks});
  git('add','.');git('commit','-qm','fixture');
  const roadmapFile=join(root,'governance/roadmap.json');
  const roadmap=JSON.parse(readFileSync(roadmapFile,'utf8'));roadmap.baselineCommit=git('rev-parse','HEAD').toString().trim();write(root,'governance/roadmap.json',roadmap);
  write(root,'governance/review-routes.json',{schemaVersion:1,phases:{'phase-0':{review:['source.txt','missing.md']},'phase-1':{review:['source.txt']}},excludeFromInitialDiff:[]});
  git('add','.');git('commit','-qm','fixture routes');
  return root;
}
const run=(root,...args)=>{
  const old=console.log;console.log=()=>{};
  try{return main(args,root);}finally{console.log=old;}
};
const get=(root,id='phase-0')=>{const {phases}=loadPolicy(root);const phase=phases.get(id);return {phase,phases,s:status(root,phases,phase)};};
function attest(root,check,role,verdict='pass',phase='phase-0'){
  return run(root,'attest',phase,'--candidate',fingerprint(root),'--check',check,'--role',role,'--verdict',verdict,'--by','fixture-'+role,'--note','Fixture observation only, not real device evidence.');
}
function pass(root){
  assert.equal(run(root,'run','phase-0'),2);
  assert.equal(attest(root,'review','reviewer'),2);
  assert.equal(attest(root,'device','owner'),0);
}

test('pending is BLOCKED, next phase locked and premature accept rejected',t=>{
  const root=fixture(t);
  assert.equal(get(root).s.status,'BLOCKED');
  assert.equal(get(root,'phase-1').s.unlocked,false);
  assert.throws(()=>run(root,'run','phase-1'),/Previous phase/);
  assert.throws(()=>run(root,'accept','phase-0','--candidate',fingerprint(root),'--by','test'),/Cannot accept/);
});
test('actual command evidence, independent role attestations, acceptance unlocks next',t=>{
  const root=fixture(t);pass(root);
  assert.equal(get(root).s.status,'PASS');
  assert.equal(get(root,'phase-1').s.unlocked,false);
  assert.equal(run(root,'accept','phase-0','--candidate',fingerprint(root),'--by','fixture-orchestrator'),0);
  assert.equal(get(root).s.accepted,true);
  assert.equal(get(root,'phase-1').s.unlocked,true);
  const before=fingerprint(root);write(root,'source.txt','new phase source');
  assert.notEqual(fingerprint(root),before);
  assert.equal(get(root).s.status,'BLOCKED');
  assert.equal(get(root,'phase-1').s.unlocked,true);
});
test('modified and untracked source invalidates evidence; evidence logs do not',t=>{
  const root=fixture(t);const before=fingerprint(root);pass(root);
  assert.equal(fingerprint(root),before);
  write(root,'untracked.txt','new work');
  assert.notEqual(fingerprint(root),before);
  assert.equal(get(root).s.status,'BLOCKED');
  assert.throws(()=>run(root,'attest','phase-0','--candidate',before,'--check','device','--role','owner','--verdict','pass','--by','fixture','--note','This should never be accepted.'),/Candidate changed/);
});
test('wrong role and fabricated command attestation are rejected',t=>{
  const root=fixture(t);
  assert.throws(()=>attest(root,'device','reviewer'),/not an attestation/);
  assert.throws(()=>attest(root,'automated-check','owner'),/not an attestation/);
});
test('nonzero command exit FAIL overrides pending manual evidence',t=>{
  const root=fixture(t);
  write(root,'package.json',{name:'gate-fixture',version:'1.0.0',scripts:{check:'node -e "process.exit(7)"'}});
  assert.equal(run(root,'run','phase-0'),1);
  assert.equal(get(root).s.status,'FAIL');
});
test('tampered log fails closed',t=>{
  const root=fixture(t);run(root,'run','phase-0');
  const dir=join(root,'governance/evidence/phase-0');
  const file=readdirSync(dir).find(x=>x.startsWith('log-'));
  writeFileSync(join(dir,file),'altered');
  assert.throws(()=>get(root),/Artifact changed/);
});
test('policy changes invalidate prior phase acceptance',t=>{
  const root=fixture(t);pass(root);
  run(root,'accept','phase-0','--candidate',fingerprint(root),'--by','fixture');
  const file='governance/gates/phase-0.json';
  const policy=JSON.parse(readFileSync(join(root,file),'utf8'));
  policy.checks[0].criteria+=' revised';
  write(root,file,policy);
  assert.equal(get(root,'phase-1').s.unlocked,false);
});
test('invalid policy command cannot execute arbitrary shell',t=>{
  const root=fixture(t);
  const file='governance/gates/phase-0.json';
  const policy=JSON.parse(readFileSync(join(root,file),'utf8'));
  policy.checks[0].command='arbitrary';
  write(root,file,policy);
  assert.throws(()=>loadPolicy(root),/Unsupported check/);
});
test('reviewer fail blocks gate and cannot substitute for owner',t=>{
  const root=fixture(t);
  run(root,'run','phase-0');
  assert.equal(attest(root,'review','reviewer','fail'),1);
  assert.equal(get(root).s.checks.find(x=>x.id==='device').status,'pending');
});
test('commit of unchanged snapshot does not invalidate content fingerprint',t=>{
  const root=fixture(t);
  write(root,'source.txt','change');
  const before=fingerprint(root);
  execFileSync('git',['add','source.txt'],{cwd:root});
  execFileSync('git',['commit','-qm','change'],{cwd:root});
  assert.equal(fingerprint(root),before);
});

function mockCodex(t,root,valid){
  const bin=mkdtempSync(join(tmpdir(),'ma-review-adapter-'));
  t.after(()=>rmSync(bin,{recursive:true,force:true}));
  write(root,'governance/agents/reviewer.md','Review fixture only.');
  write(root,'governance/schemas/review-report.schema.json',{type:'object'});
  const fake=join(bin,'codex');
  writeFileSync(fake, '#!/usr/bin/env node\n'+
    'const fs=require("node:fs"); const a=process.argv.slice(2);'+
    'if(a[a.indexOf("--sandbox")+1]!=="read-only") process.exit(9);'+
    'const c=a.at(-1).match(/Candidate: ([a-f0-9]{64})/)[1];'+
    'fs.writeFileSync(a[a.indexOf("--output-last-message")+1],JSON.stringify({candidate:c,findings:'+JSON.stringify(valid?[{check:'review',verdict:'pass',note:'Simulated reviewer examined fixture source.'}]:[{check:'device',verdict:'pass',note:'Invalid reviewer attempts owner approval.'}])+'}));\n');
  chmodSync(fake,0o755);
  const previous=process.env.PATH;
  process.env.PATH=bin+':'+previous;
  return ()=>{process.env.PATH=previous;};
}
test('review adapter accepts only structured reviewer findings (mock CLI)',t=>{
  const root=fixture(t);const restore=mockCodex(t,root,true);
  try{
    assert.equal(run(root,'review','phase-0'),2);
    const checks=get(root).s.checks;
    assert.equal(checks.find(c=>c.id==='review').status,'pass');
    assert.equal(checks.find(c=>c.id==='device').status,'pending');
    assert.equal(checks.find(c=>c.id==='automated-check').status,'pending');
  }finally{restore();}
});
test('invalid reviewer output cannot create any approval (mock CLI)',t=>{
  const root=fixture(t);const restore=mockCodex(t,root,false);
  try{
    assert.throws(()=>run(root,'review','phase-0'),/Invalid or incomplete review/);
    assert.ok(get(root).s.checks.every(c=>c.status==='pending'));
  }finally{restore();}
});
test('unknown options fail closed',t=>{
  const root=fixture(t);
  assert.throws(()=>run(root,'status','phase-0','--override','yes'),/Unexpected option/);
});

test('review context routes by criterion and identifies missing and changed paths',t=>{
  const root=fixture(t);write(root,'source.txt','changed');write(root,'new-source.txt','untracked');
  const {phase}=get(root);const context=buildReviewContext(root,phase,fingerprint(root));
  assert.equal(context.checks.length,1);assert.equal(context.checks[0].id,'review');
  assert.deepEqual(context.checks[0].entrypoints,[{path:'source.txt',exists:true,changed:true},{path:'missing.md',exists:false,changed:false}]);
  assert.ok(context.changedOutsideEntrypoints.includes('new-source.txt'));
  assert.equal(context.automatedEvidence[0].status,'pending');
  assert.deepEqual(context.ownerChecks,[{id:'device',criteria:'Check device'}]);
  assert.equal(typeof context.verificationBoundary,'string');
});

test('review runtime uses configured platform binary with a portable PATH fallback',t=>{
  const root=fixture(t);
  const fake=join(root,'fake-codex');
  writeFileSync(fake,'fixture');
  const f='governance/reviewer-runtime.json';
  write(root,f,{schemaVersion:1,preferredByPlatform:{[process.platform]:fake},fallback:'codex'});
  assert.equal(resolveReviewerRuntime(root,{}).binary,fake);
  assert.equal(resolveReviewerRuntime(root,{}).source,'project-runtime');
  assert.equal(resolveReviewerRuntime(root,{MORE_ARROWS_CODEX_BIN:fake}).source,'environment');
  assert.throws(()=>resolveReviewerRuntime(root,{MORE_ARROWS_CODEX_BIN:'missing'}),/Invalid MORE_ARROWS_CODEX_BIN/);
  write(root,f,{schemaVersion:1,preferredByPlatform:{[process.platform]:join(root,'not-installed')},fallback:'codex'});
  assert.equal(resolveReviewerRuntime(root,{}).binary,'codex');
});
