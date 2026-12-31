import test from "node:test";
import assert from "node:assert/strict";
import {mkdir,mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {volcano,volcanoFile} from "../src/hub/volcano.js";
import {scanSkills,readSkill} from "../src/hub/skills.js";
import {pngDensity} from "../src/main/png-density.js";
import {skillHint} from "../src/shared/skills.js";

test("Volcano uses adjusted P strictly below cutoff, inclusive FC, and discloses zero and NA",()=>{
  const v=volcano("\uFEFFgene,log2FoldChange,padj\nA,-1,0.049\nB,1,.05\nC,2,0\nD,NA,0\nE,0,1e-3",",",1,.05);
  assert.equal(v.rows,5);assert.equal(v.missing,1);assert.equal(v.zeros,1);
  for(const name of ["Down (1)","Up (1)","Other (2)","P &lt; 0.05",v.hash])assert.ok(v.svg.includes(name));
  assert.doesNotMatch(v.svg,/NaN|Infinity|P < /);
});
test("Volcano rejects ambiguous columns, unadjusted probabilities, invalid numbers and truncation",()=>{
  for(const input of ["logFC,P.Value\n1,0","logFC,padj,FDR\n1,0,0","logFC,padj\n0,2","logFC,padj\n1,0x0","logFC,padj\n1,-.1","logFC,padj\n,NA","logFC,padj\n"+"1,1\n".repeat(60001)])
    assert.throws(()=>volcano(input,",",1,.05));
  for(const cut of [0,-1,Infinity,NaN,1])assert.throws(()=>volcano("logFC,padj\n1,0",",",1,cut));
});
test("Quoted TSV, limma columns, input provenance and file boundary",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"crew-table-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const input='id\tlogFC\tadj.P.Val\n"<script>"\t1.5\t0.01';
  await writeFile(join(dir,"a.tsv"),input);
  await mkdir(join(dir,"private"));
  const v=await volcanoFile("a.tsv",[dir],1,.05);
  assert.doesNotMatch(v.svg,/script/);
  assert.equal(v.hash,volcano(input,"\t",1,.05).hash);
  await assert.rejects(volcanoFile("../a.tsv",[join(dir,"private")],1,.05));
});
test("PNG density replaces existing pHYs once",()=>{
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64");
  const out=pngDensity(pngDensity(png,300),600);
  const i=out.indexOf("pHYs");assert.equal(i,out.lastIndexOf("pHYs"));
  assert.equal(out.readUInt32BE(i+4),23622);assert.equal(out.readUInt32BE(i+8),23622);
  assert.throws(()=>pngDensity(Buffer.from("bad"),300));
});
test("Diagram Design loads only assigned named references and rechecks removal",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"crew-diagram-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const d=join(dir,"diagram-design"),roots=new Map([["Agents",dir]]);
  await mkdir(join(d,"references"),{recursive:true});
  await writeFile(join(d,"SKILL.md"),"---\nname: diagram-design\ndescription: Draw\n---\nguide");
  await writeFile(join(d,"references","type-heatmap.md"),"heatmap rules");
  const [info]=await scanSkills(roots);
  const rule={...info!,roles:["bio-viz"],members:[],exclude:[] as string[]};
  const member={id:"a",roleIds:["bio-viz"],removed:false};
  const get=()=>({member,rules:[rule]});
  assert.match(skillHint([rule],member),/heatmap/);
  assert.match(await readSkill(get,"diagram-design/heatmap",1,roots),/heatmap rules/);
  await assert.rejects(readSkill(get,"diagram-design/../private",1,roots));
  await writeFile(join(d,"references","type-heatmap.md"),"changed rules");
  await assert.rejects(readSkill(get,"diagram-design/heatmap",1,roots),/已变化/);
  rule.exclude.push("a");
  await assert.rejects(readSkill(get,"diagram-design/heatmap",1,roots));
  assert.equal(skillHint([rule],member),"");
});
