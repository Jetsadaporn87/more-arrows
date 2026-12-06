#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const string = v => typeof v === 'string' && v.trim().length > 0;
const hex = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const id = v => typeof v === 'string' && /^[a-z][a-z0-9-]*$/.test(v);
const verdicts = ['pass', 'fail', 'blocked'];
const recordId = v => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const git = (root, args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
const within = (root, file) => { const rel = relative(root, file); return rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel); };
const evidenceRoot = root => join(root, 'governance/evidence');
const phaseDir = (root, phase) => join(evidenceRoot(root), phase);
const digestFile = file => hash(readFileSync(file));

export function fingerprint(root = ROOT) {
  const paths = [...new Set(git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).toString('utf8').split('\0').filter(Boolean))].sort();
  const manifest = [];
  for (const path of paths) {
    if (path.startsWith('governance/evidence/') && path !== 'governance/evidence/.gitignore') continue;
    const file = resolve(root, path);
    assert(within(root, file), 'Path outside candidate: ' + path);
    let st;
    try { st = lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!st) manifest.push([path, 'missing']);
    else if (st.isFile()) manifest.push([path, 'file', st.mode & 0o111, digestFile(file)]);
    else if (st.isSymbolicLink()) manifest.push([path, 'link', hash(readlinkSync(file))]);
    else throw new Error('Unsupported candidate file: ' + path);
  }
  return hash(JSON.stringify(manifest));
}

export function loadPolicy(root = ROOT) {
  const roadmap = json(join(root, 'governance/roadmap.json'));
  assert(roadmap.schemaVersion === 1 && Array.isArray(roadmap.phases) && roadmap.phases.length > 0, 'Invalid roadmap');
  const phases = new Map();
  for (const p of roadmap.phases) {
    assert(id(p.id) && !phases.has(p.id) && string(p.name) && p.gate === 'gates/' + p.id + '.json', 'Invalid/duplicate phase');
    assert(Array.isArray(p.dependsOn) && new Set(p.dependsOn).size === p.dependsOn.length && p.dependsOn.every(dep => phases.has(dep)), 'Invalid dependency order: ' + p.id);
    const gate = json(join(root, 'governance', p.gate));
    assert(gate.schemaVersion === 1 && gate.id === p.id && gate.name === p.name && Array.isArray(gate.scope) && gate.scope.length > 0 && gate.scope.every(string) && Array.isArray(gate.checks) && gate.checks.length > 0, 'Invalid gate: ' + p.id);
    const seen = new Set();
    for (const check of gate.checks) {
      assert(id(check.id) && !seen.has(check.id) && string(check.criteria), 'Invalid check: ' + p.id);
      seen.add(check.id);
      assert((check.method === 'command' && check.command === 'npm-check' && check.role === 'tool') ||
        (check.method === 'attestation' && ['reviewer', 'owner'].includes(check.role) && check.command === undefined), 'Unsupported check: ' + check.id);
    }
    assert(gate.checks.some(c => c.method === 'command'), 'No automated check: ' + p.id);
    phases.set(p.id, {...p, ...gate, policyHash: hash(JSON.stringify({phase: p, gate}))});
  }
  return {roadmap, phases};
}

function safeWrite(file, value) {
  mkdirSync(resolve(file, '..'), {recursive: true});
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', {flag: 'wx', mode: 0o600});
}
function records(root, phase) {
  const dir = phaseDir(root, phase.id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(n => n.startsWith('check-') && n.endsWith('.json')).sort().map(name => {
    const file = join(dir, name);
    const r = json(file);
    assert(r.schemaVersion === 1 && r.kind === 'check' && r.phase === phase.id && recordId(r.id) && name === 'check-' + r.id + '.json' &&
      hex(r.candidate) && hex(r.policyHash) && string(r.timestamp) && Number.isFinite(Date.parse(r.timestamp)), 'Malformed evidence: ' + name);
    if (r.policyHash !== phase.policyHash) return null;
    const check = phase.checks.find(c => c.id === r.check);
    assert(check && r.role === check.role && verdicts.includes(r.verdict) && string(r.actor) && string(r.note), 'Invalid evidence: ' + name);
    if (check.method === 'command') {
      assert((r.verdict === 'pass' && r.exitCode === 0) || (r.verdict === 'fail' && Number.isInteger(r.exitCode) && r.exitCode !== 0) || (r.verdict === 'blocked' && r.exitCode === null), 'Invalid command receipt: ' + name);
      assert(r.artifact && r.artifact.name === 'log-' + r.id + '.txt', 'Missing command log: ' + name);
    }
    if (r.artifact) {
      assert(typeof r.artifact.name === 'string' && /^([a-z]+)-[0-9a-f-]{36}\.(txt|json)$/.test(r.artifact.name) && hex(r.artifact.sha256), 'Invalid artifact: ' + name);
      assert(digestFile(join(dir, r.artifact.name)) === r.artifact.sha256, 'Artifact changed or missing: ' + name);
    }
    return {...r, receiptHash: digestFile(file)};
  }).filter(Boolean);
}
export function writeRecord(root, phase, candidate, check, {verdict, actor, note, exitCode, artifactText, artifactKind = 'log'}) {
  assert(hex(candidate) && verdicts.includes(verdict) && string(actor) && string(note), 'Invalid evidence inputs');
  const record = {schemaVersion:1, kind:'check', id:randomUUID(), phase:phase.id, policyHash:phase.policyHash, candidate,
    check:check.id, role:check.role, actor, verdict, note, timestamp:new Date().toISOString(), head:git(root,['rev-parse','HEAD']).toString().trim()};
  if (check.method === 'command') record.exitCode = exitCode;
  const dir = phaseDir(root, phase.id);
  if (artifactText !== undefined) {
    const name = artifactKind + '-' + record.id + (artifactKind === 'review' ? '.json' : '.txt');
    safeWrite(join(dir, name), artifactText);
    record.artifact = {name, sha256:digestFile(join(dir,name))};
  }
  safeWrite(join(dir, 'check-' + record.id + '.json'), record);
  return record;
}
export function evaluateChecks(root, phase, candidate) {
  const current = records(root, phase).filter(r => r.candidate === candidate);
  const checks = phase.checks.map(check => {
    const latest = current.filter(r => r.check === check.id).sort((a,b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id)).at(-1);
    return {id:check.id, role:check.role, criteria:check.criteria, status:latest?.verdict ?? 'pending', evidence:latest ? {id:latest.id, sha256:latest.receiptHash, actor:latest.actor, timestamp:latest.timestamp, note:latest.note} : null};
  });
  return {status:checks.some(c=>c.status==='fail')?'FAIL':checks.some(c=>c.status!=='pass')?'BLOCKED':'PASS', checks};
}
function accepted(root, phases, phaseId, visited = new Set()) {
  assert(!visited.has(phaseId), 'Dependency cycle');
  const phase = phases.get(phaseId);
  const dir = phaseDir(root, phaseId);
  if (!existsSync(dir)) return null;
  const validDeps = phase.dependsOn.map(dep => accepted(root, phases, dep, new Set([...visited, phaseId])));
  if (validDeps.some(v=>!v)) return null;
  const entries = readdirSync(dir).filter(n => n.startsWith('accept-') && n.endsWith('.json')).map(name => {
    const file=join(dir,name), r=json(file);
    assert(r.schemaVersion===1 && r.kind==='acceptance' && r.phase===phaseId && recordId(r.id) && name==='accept-'+r.id+'.json' && hex(r.candidate) && hex(r.policyHash) && Array.isArray(r.evidence) && Array.isArray(r.dependencies) && string(r.timestamp) && string(r.actor), 'Malformed acceptance: '+name);
    return {...r,receiptHash:digestFile(file)};
  }).sort((a,b)=>b.timestamp.localeCompare(a.timestamp)||b.id.localeCompare(a.id));
  for (const r of entries) {
    if (r.policyHash !== phase.policyHash) continue;
    if (JSON.stringify(r.dependencies) !== JSON.stringify(validDeps.map(v=>({phase:v.phase,id:v.id,sha256:v.receiptHash})))) continue;
    const v = evaluateChecks(root,phase,r.candidate);
    if (v.status === 'PASS' && JSON.stringify(r.evidence) === JSON.stringify(v.checks.map(c=>({check:c.id,id:c.evidence.id,sha256:c.evidence.sha256})))) return r;
  }
  return null;
}
export function status(root, phases, phase, candidate = fingerprint(root)) {
  const dependencies = phase.dependsOn.map(p => {const r=accepted(root,phases,p);return {phase:p,accepted:Boolean(r),receipt:r?{phase:p,id:r.id,sha256:r.receiptHash}:null};});
  const v = evaluateChecks(root, phase, candidate);
  const unlocked = dependencies.every(d=>d.accepted);
  return {phase:phase.id, name:phase.name,candidate,unlocked,dependencies, status:unlocked?v.status:'BLOCKED', checks:v.checks, accepted:accepted(root,phases,phase.id)?.candidate===candidate};
}
function ensureUnlocked(root, phases, phase, candidate) {
  assert(status(root,phases,phase,candidate).unlocked,'Previous phase not accepted');
}
function ensureCandidate(root, expected) { assert(hex(expected) && fingerprint(root)===expected,'Candidate changed or --candidate missing; rerun status'); }
function gateExit(state) { return state==='PASS'?0:state==='FAIL'?1:2; }
function opts(args) {
  const result = {};
  while(args.length){const key=args.shift();assert(/^--[a-z-]+$/.test(key)&&!Object.hasOwn(result,key.slice(2))&&args.length,'Invalid/duplicate option: '+key);result[key.slice(2)]=args.shift();}
  return result;
}


export function resolveReviewerRuntime(root = ROOT, env = process.env) {
  const configFile = join(root,'governance/reviewer-runtime.json');
  const config = existsSync(configFile) ? json(configFile) : {schemaVersion:1,preferredByPlatform:{},fallback:'codex'};
  assert(config.schemaVersion===1 && config.preferredByPlatform && typeof config.preferredByPlatform==='object' && config.fallback==='codex','Invalid reviewer runtime configuration');
  const preferred = config.preferredByPlatform[process.platform];
  assert(preferred===undefined||(string(preferred)&&isAbsolute(preferred)), 'Invalid preferred Codex binary');
  const override=env.MORE_ARROWS_CODEX_BIN;
  assert(override===undefined||(string(override)&&isAbsolute(override)&&existsSync(override)), 'Invalid MORE_ARROWS_CODEX_BIN override');
  return {binary:override??(preferred&&existsSync(preferred)?preferred:'codex'),source:override?'environment':preferred&&existsSync(preferred)?'project-runtime':'PATH',userConfig:'ignored',sandbox:'read-only'};
}

export function buildReviewContext(root, phase, candidate) {
  const {roadmap, phases} = loadPolicy(root);
  const route = json(join(root,'governance/review-routes.json'));
  assert(route.schemaVersion===1 && route.phases?.[phase.id], 'Missing review route for '+phase.id);
  const checks = phase.checks.filter(c=>c.role==='reviewer');
  const mapped = route.phases[phase.id];
  assert(checks.every(c=>Array.isArray(mapped[c.id])&&mapped[c.id].length&&mapped[c.id].every(p=>string(p)&&!isAbsolute(p)&&within(root,resolve(root,p)))), 'Incomplete review route');
  const predecessor = phase.dependsOn.at(-1);
  const previous = predecessor ? accepted(root,phases,predecessor) : null;
  // A predecessor may be accepted before commit. Its HEAD is a conservative diff base, not a claimed exact accepted snapshot.
  const base = previous?.head ?? roadmap.baselineCommit;
  assert(string(base) && /^[a-f0-9]{40}$/.test(base), 'Invalid review baseline');
  const changed = [...new Set([
    ...git(root,['diff','--name-only','-z',base,'--']).toString().split('\0'),
    ...git(root,['ls-files','--others','--exclude-standard','-z']).toString().split('\0')
  ].filter(Boolean))].sort();
  const generated = new Set(route.excludeFromInitialDiff??[]);
  const entrypoints = [...new Set(checks.flatMap(c=>mapped[c.id]))];
  const describe = path => ({path, exists:existsSync(join(root,path)), changed:changed.includes(path)});
  const reviewChanged = changed.filter(p=>!generated.has(p)&&!p.startsWith('governance/evidence/'));
  const current = evaluateChecks(root,phase,candidate);
  return {
    project:'MoreArrows', phase:phase.id, name:phase.name, candidate, baseline:base,
    baselineNote:'Git diff base is predecessor receipt HEAD or V2 baseline. Untracked files are listed separately by Git; this may include earlier uncommitted phase changes.',
    scope:phase.scope, dependencyState:status(root,phases,phase,candidate).dependencies,
    automatedEvidence:current.checks.filter(c=>c.role==='tool').map(c=>({id:c.id,status:c.status,evidence:c.evidence})),
    checks:checks.map(c=>({id:c.id,criteria:c.criteria,entrypoints:mapped[c.id].map(describe)})),
    ownerChecks:phase.checks.filter(c=>c.role==='owner').map(c=>({id:c.id,criteria:c.criteria})),
    verificationBoundary:'Reviewer checks evaluate implementation correctness, coding standards, and automated evidence in this repository. Separate ownerChecks (such as runtime-parity) evaluate actual Obsidian desktop/mobile behavior and usability and are not prerequisites for independent code review; note live-app limits as remaining uncertainty rather than blocking code review when code and automated evidence satisfy the assigned reviewer criterion.',
    changedPaths:reviewChanged, changedOutsideEntrypoints:reviewChanged.filter(p=>!entrypoints.includes(p)),
    excludedGeneratedPaths:changed.filter(p=>generated.has(p)),
    navigation:'Read only named entrypoints and relevant changed paths first. Missing required artifacts are findings, not an invitation to scan the entire repository. For extra files, follow concrete dependencies or changed paths and explain why. No recursive full-repo reads, node_modules, vault notes, or unrelated projects. Use git diff '+base+' -- <specific-path> for tracked changes; read untracked files directly. Do not use a full unfiltered diff. Do not infer runtime outcomes. Review only assigned criteria; distinguish a missing artifact from a confirmed defect.'
  };
}

export function main(argv = process.argv.slice(2), root = ROOT) {
  const [command,phaseId,...rest] = argv;
  if (!command || command==='help') {console.log('Usage: verify-gate.mjs status|run|brief|attest|review-context|review|accept <phase-0..phase-5> [options]');return 0;}
  assert(['status','run','brief','attest','review-context','review','accept'].includes(command),'Unknown command');
  const {phases} = loadPolicy(root);
  const phase = phases.get(phaseId);assert(phase,'Unknown phase: '+phaseId);
  const o=opts(rest);
  const allowed = {status:[],run:[],brief:['role'],attest:['candidate','check','role','verdict','by','note'],'review-context':[],review:['model'],accept:['candidate','by']}[command];
  assert(Object.keys(o).every(key=>allowed.includes(key)), 'Unexpected option for '+command);
  const candidate=fingerprint(root);
  const show=()=>{const s=status(root,phases,phase);console.log(JSON.stringify(s,null,2));return gateExit(s.status);};
  if(command==='status') return show();
  if(command==='brief'){
    const role=o.role??'orchestrator';assert(['builder','reviewer','orchestrator','owner'].includes(role),'Invalid role');
    console.log(readFileSync(join(root,'governance/agents',role+'.md'),'utf8'));
    console.log(JSON.stringify({baseline:loadPolicy(root).roadmap.baselineCommit,scope:phase.scope,...status(root,phases,phase,candidate)},null,2));
    return 0;
  }
  ensureUnlocked(root,phases,phase,candidate);
  if(command==='review-context'){ console.log(JSON.stringify(buildReviewContext(root,phase,candidate),null,2));return 0; }
  if(command==='run'){
    for(const check of phase.checks.filter(c=>c.method==='command')){
      const result=spawnSync('npm',['run','check'],{cwd:root,encoding:'utf8',maxBuffer:16*1024*1024,timeout:180000,shell:false});
      ensureCandidate(root,candidate);
      const exitCode=Number.isInteger(result.status)?result.status:null;
      const verdict=result.error||exitCode===null?'blocked':exitCode===0?'pass':'fail';
      writeRecord(root,phase,candidate,check,{verdict,actor:'local:npm',note:'npm run check: '+(result.error?.message??('exit '+exitCode)),exitCode:verdict==='blocked'?null:exitCode,artifactText:(result.stdout??'')+'\n--- STDERR ---\n'+(result.stderr??'')+'\n'+(result.error?.message??'')});
    }
    return show();
  }
  if(command==='attest'){
    ensureCandidate(root,o.candidate);
    const check=phase.checks.find(c=>c.id===o.check);
    assert(check?.method==='attestation' && check.role===o.role,'Check is not an attestation for this role');
    assert(verdicts.includes(o.verdict)&&string(o.by)&&string(o.note)&&o.note.trim().length>=20,'Require --verdict pass|fail|blocked --by name --note (at least 20 chars)');
    writeRecord(root,phase,candidate,check,{verdict:o.verdict,actor:o.by,note:o.note});
    return show();
  }
  if(command==='review'){
    const checks=phase.checks.filter(c=>c.role==='reviewer');
    assert(checks.length>0,'No reviewer checks');
    const runId=randomUUID(),dir=phaseDir(root,phase.id);mkdirSync(dir,{recursive:true});
    const reportPath=join(dir,'agent-report-'+runId+'.json');
    const rolePrompt=readFileSync(join(root,'governance/agents/reviewer.md'),'utf8');
    const runtime=resolveReviewerRuntime(root);
    const context={...buildReviewContext(root,phase,candidate),reviewerRuntime:{...runtime,model:o.model??'cli-default'}};
    safeWrite(join(dir,'agent-context-'+runId+'.json'),context);
    const prompt=rolePrompt+'\nReview only this repository. Candidate: '+candidate+'\nDo not modify any files, run deployment, use network tools, or inspect unrelated projects. Return exactly one finding per assigned reviewer check. Cite file/line evidence and explain any extra file reads in the finding note. Missing evidence is blocked; confirmed defects are fail. Do not count unexecuted tests as runtime evidence. Context packet (authoritative task navigation):\n'+JSON.stringify(context,null,2);
    assert(o.model===undefined||/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(o.model),'Invalid reviewer model');
    const modelArgs=o.model?['--model',o.model,'-c','model_reasoning_effort="medium"']:[];
    const result=spawnSync(runtime.binary,['exec','--ignore-user-config','--sandbox','read-only','--ephemeral','-c','approval_policy="never"',...modelArgs,'--output-schema',join(root,'governance/schemas/review-report.schema.json'),'--output-last-message',reportPath,prompt],{cwd:root,encoding:'utf8',maxBuffer:16*1024*1024,timeout:180000,shell:false,stdio:['ignore','pipe','pipe']});
    ensureCandidate(root,candidate);
    safeWrite(join(dir,'agent-log-'+runId+'.txt'),(result.stdout??'')+'\n'+(result.stderr??'')+'\n'+(result.error?.message??''));
    assert(!result.error && result.status===0 && existsSync(reportPath),'Reviewer did not finish; no approval recorded');
    const report=json(reportPath);
    assert(report.candidate===candidate && Array.isArray(report.findings) && report.findings.length===checks.length && new Set(report.findings.map(f=>f.check)).size===checks.length && checks.every(c=>report.findings.some(f=>f.check===c.id && verdicts.includes(f.verdict) && string(f.note) && f.note.trim().length>=20)), 'Invalid or incomplete review report; no approval recorded');
    for(const check of checks){
      const f=report.findings.find(v=>v.check===check.id);
      writeRecord(root,phase,candidate,check,{verdict:f.verdict,actor:'independent:codex-read-only',note:f.note,artifactText:JSON.stringify({report,context,runId},null,2),artifactKind:'review'});
    }
    return show();
  }
  if(command==='accept'){
    ensureCandidate(root,o.candidate);assert(string(o.by),'Require --by name');
    const s=status(root,phases,phase,candidate);
    assert(s.status==='PASS','Cannot accept: '+s.status);
    const receipt={schemaVersion:1,kind:'acceptance',id:randomUUID(),phase:phase.id,policyHash:phase.policyHash,candidate,actor:o.by,timestamp:new Date().toISOString(),head:git(root,['rev-parse','HEAD']).toString().trim(),dependencies:s.dependencies.map(d=>d.receipt),evidence:s.checks.map(c=>({check:c.id,id:c.evidence.id,sha256:c.evidence.sha256}))};
    safeWrite(join(phaseDir(root,phase.id),'accept-'+receipt.id+'.json'),receipt);
    console.log(JSON.stringify(receipt,null,2));return 0;
  }
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{process.exitCode=main();}catch(e){console.error('GATE BLOCKED: '+e.message);process.exitCode=2;}
}
