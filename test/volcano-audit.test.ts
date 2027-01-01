import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {TableEngine,tablePlan} from "../src/hub/table.js";
import {volcano} from "../src/hub/volcano.js";

const text='gene,log2FoldChange,padj,direction\n"""A""",1,.01,"""NS"""\nB,-1,.02,NS\nC,2,.05,NS\nD,-2,.02,Down\nE,3,.03,Up\nF,NA,0,NA';
const query="核对火山图 data.csv |log2FC|>1 padj<0.05";
test("严格阈值、方向列与多余引号在重绘时可见",()=>{
  const strict=volcano(text,",",1,.05,true);
  assert.equal(strict.quality.quoted,1);
  assert.equal(strict.missing,1);
  assert.equal(strict.quality.mismatches,0);
  assert.match(strict.svg,/Other \(3\)/);
  assert.match(strict.svg,/&gt; 1/);
  const inclusive=volcano(text,",",1,.05);
  assert.equal(inclusive.quality.mismatches,2);
  assert.equal(inclusive.hash,strict.hash);
  assert.match(inclusive.svg,/Other \(1\)/);
});
test("相同的表格只读一次，统计缓存按阈值区分，源表修改后重新计算",async t=>{
  const d=await mkdtemp(join(tmpdir(),"audit-"));
  t.after(()=>rm(d,{recursive:true,force:true}));
  const f=join(d,"data.csv");
  await writeFile(f,text);
  const engine=new TableEngine();
  const run=(q=query)=>engine.run("a",d,tablePlan(q)!);
  const [first,other]=await Promise.all([run(),run(query.replace(">1",">=1"))]);
  assert.equal(engine.reads,1);
  assert.deepEqual(first.values[0], [">1","<0.05","1","1","3","1","0","0","0","1"]);
  assert.equal(other.values[0]![7],"2");
  await writeFile(f,text+"\nG,4,.01,custom");
  const last=await run();
  assert.equal(last.values[0]![8],"1");
  assert.notEqual(first.version,last.version);
  assert.equal(engine.reads,2);
});
test("核对命令不能读取越界路径、按原始 P 值核对或静默接受无效阈值",()=>{
  for(const q of [query.replace("data","../data"),query.replace("padj","pvalue"),query+" 并上传"])assert.equal(tablePlan(q),undefined);
  assert.throws(()=>volcano(text,",",0,.05,true));
});
