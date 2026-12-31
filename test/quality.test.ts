import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {layout,volcanoPanel} from "../src/shared/figure.js";
import {verifySources,volcano,volcanoFile} from "../src/hub/volcano.js";
const table="logFC,FDR\n1.01,0.02\n-1,0.05\nNA,0";
const make=(i:number)=>volcanoPanel(volcano(table,",",1,.05).svg,i);
test("Six-panel layouts have unique accessible names, physical dimensions and stable ordering",()=>{
  const panels=Array.from({length:6},(_,i)=>make(i));
  for(const columns of [1,2,3]){
    const {height,xml}=layout(panels,183,columns);
    assert.ok(height>0);
    assert.ok(xml.includes('width="183mm"'));
    assert.equal(xml.match(/<svg /g)?.length,7);
    const ids=[...xml.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
    assert.equal(ids.length,12);assert.equal(new Set(ids).size,12);
    assert.deepEqual([...xml.matchAll(/>([A-F])<\/text>/g)].map(x=>x[1]),Array.from("ABCDEF"));
    assert.equal(layout(panels,183,columns).xml,xml);
  }
});
test("Layout guards and single-panel physical dimensions",()=>{
  assert.equal(layout([make(0)],89,2).height,73.507);
  assert.throws(()=>layout([],89,1));
  assert.throws(()=>layout([make(0)],89,0));
  assert.throws(()=>layout(Array(7).fill(make(0)),89,3));
  assert.throws(()=>layout([{box:[0,0,0,5],svg:""}],89,1));
  assert.throws(()=>layout([make(0)],Infinity,1));
});
test("File content changes invalidate the right panel even when size and visible counts match",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"crew-verify-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const sources=[];
  for(const name of ["a.csv","b.csv"]){
    const path=join(dir,name);
    await writeFile(path,table);
    const p=await volcanoFile(path,[dir],1,.05);
    sources.push({path,hash:p.hash});
  }
  await verifySources(sources,[dir]);
  await writeFile(sources[1]!.path,table.replace("1.01","1.02"));
  await assert.rejects(verifySources(sources,[dir]),/面板 B/);
  await assert.rejects(verifySources(sources,[]));
});
test("Replot retains raw SHA256 but changes graphics when the threshold changes",()=>{
  const a=volcano(table,",",1,.05),b=volcano(table,",",2,.05);
  assert.equal(a.hash,b.hash);
  assert.notEqual(a.svg,b.svg);
  assert.match(a.svg,/Up \(1\)/);
  assert.match(b.svg,/Up \(0\)/);
});
