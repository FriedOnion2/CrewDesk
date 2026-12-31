import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rm,readdir,readFile,link} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {TeamGraphs} from "../src/hub/graph.js";
import {graphText} from "../src/shared/graph.js";
import {skillHint} from "../src/shared/skills.js";

const live=process.env.AIWG_TEST_GRAPH==="1";
test("graph permission hints only go to assigned members",()=>{
  const r={id:"Codex/graphify",name:"graphify",roles:["advisor"],members:[],exclude:["B"],hash:"h",version:""};
  assert.match(skillHint([r],{id:"A",roleIds:["advisor"]},true),/read_context/);
  assert.equal(skillHint([r],{id:"B",roleIds:["advisor"]},true),"");
  assert.doesNotMatch(skillHint([r],{id:"A",roleIds:["advisor"]},false),/read_context/);
});

test("graph rejects stale reads before starting a process",async()=>{
  const g=new TeamGraphs(tmpdir());
  await assert.rejects(g.run("x",tmpdir(),"query",()=>false),/关闭/);
  assert.throws(()=>g.run("x",tmpdir(),"a\nb",()=>true));
  g.close();
  await assert.rejects(g.run("x",tmpdir(),"query",()=>true));
});

test("Graphify R + Python: two copies, branches, cached AST, skipped inputs, removal and restart",{skip:!live},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"teamgraph-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cache=join(dir,"cache");
  let g=new TeamGraphs(cache);
  const a=join(dir,"project"),b=join(dir,"worktree");
  for(const root of [a,b]){
    await mkdir(root);
    await writeFile(join(root,"report.R"),"prepare_table <- function(x) x\nrender_report <- function(x) prepare_table(x)\n");
    await writeFile(join(root,"calcs.py"),"def tally(x): return x\ndef run(x): return tally(x)\n");
    await writeFile(join(root,"README.md"),"# Summary\n");
    await writeFile(join(root,"table.csv"),"neverIndex");
    for(const name of ["data","outputs","out",".git","confidential"]){
      await mkdir(join(root,name));
      await writeFile(join(root,name,"excluded.py"),"def neverIndex(): pass");
    }
    await writeFile(join(root,"confidential",".graphify-ignore"),"");
    await writeFile(join(root,"ignored.py"),"def neverIndex(): pass");
    await link(join(root,"ignored.py"),join(root,"other.py"));
  }
  const run=(root:string,q:string,id="one")=>g.run(id,root,q,()=>true);
  const [first,copy]=await Promise.all([run(a,"in:prepare_table"),run(b,"in:prepare_table")]);
  assert.equal(first.covered,3);
  assert.equal(first.files,3);
  assert.equal(first.reused,false);
  assert.equal(copy.cacheHit,true);
  assert.equal(copy.revision,first.revision);
  assert.equal(first.links.find(e=>e.relation==="calls")?.at,"report.R:L2");
  assert.ok(graphText(first).length<1800);
  assert.equal((await run(a,"report.R#prepare_table")).hits.length,1);
  assert.equal((await run(a,"calcs.py#prepare_table")).hits.length,0);
  assert.equal((await run(a,"neverIndex")).hits.length,0);
  assert.equal((await run(a,"run -> tally")).links[0]?.relation,"calls");
  const changed=join(b,"calcs.py");
  await writeFile(changed,"def other(x): return x\ndef run(x): return other(x)\n");
  const branch=await run(b,"out:run");
  assert.notEqual(branch.revision,first.revision);
  assert.ok(branch.astHits>=2);
  assert.match(graphText(branch),/other/);
  assert.doesNotMatch(graphText(branch),/tally/);
  assert.equal((await run(a,"in:prepare_table")).revision,first.revision);
  assert.equal((await run(a,"in:prepare_table","two")).reused,false);
  g.close();
  g=new TeamGraphs(cache);
  assert.equal((await run(a,"in:prepare_table")).cacheHit,true);
  await rm(changed);
  assert.equal((await run(b,"other")).hits.length,0);
  await g.clear("one");
  assert.equal((await readdir(cache)).length,1);
  assert.equal((await run(a,"in:prepare_table")).reused,false);
  assert.equal((await readFile(join(a,"table.csv"),"utf8")),"neverIndex");
  assert.ok(!(await readdir(a)).includes("graphify-out"));
  g.close();
});
