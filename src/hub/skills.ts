import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { access, lstat, open, readdir } from "node:fs/promises";
import { constants } from "node:fs";
import { parse } from "yaml";
import { applies, type SkillInfo, type SkillRule } from "../shared/skills.js";
import type { Member } from "../shared/types.js";

export function skillRoots(home = homedir()) {
  return new Map([
    ["Codex", join(process.env.CODEX_HOME || join(home, ".codex"), "skills")],
    ["Agents", join(home, ".agents", "skills")],
    ["Claude", join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills")],
    ["Antigravity", join(home, ".gemini", "antigravity", "skills")],
  ]);
}
type Roots = ReturnType<typeof skillRoots>;
const validName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
async function installed(cmd: string) {
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const ext of process.platform === "win32" ? [".exe", ".cmd", ".bat"] : [""]) {
      try { await access(join(dir,cmd+ext),constants.X_OK); return true; } catch { /* next directory */ }
    }
  }
  return false;
}

async function inspect(source: string, root: string, folder: string): Promise<{info:SkillInfo; body?:string; references?:Map<string,string>}> {
  const info: SkillInfo = { id: source+"/"+folder, name: folder, source, version:"", description:"", hash:"", status:"invalid" };
  const dir = join(root, folder), file = join(dir, "SKILL.md");
  try {
    if ((await lstat(dir)).isSymbolicLink() || (await lstat(file)).isSymbolicLink()) {
      info.status = "linked"; return {info};
    }
    const stat = await lstat(file);
    if (!stat.isFile()) return {info};
    const limit = 256 * 1024;
    if (stat.size > limit) { info.status="large"; return {info}; }
    const fd = await open(file, "r");
    let text: string;
    try {
      const buf = Buffer.alloc(limit+1);
      const {bytesRead} = await fd.read(buf,0,buf.length,0);
      if (bytesRead !== stat.size) return {info};
      text = new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,bytesRead));
    } finally { await fd.close(); }
    const match = /^---\r?\n([\s\S]{1,16384}?)\r?\n---[ \t]*\r?\n/.exec(text);
    if (!match) return {info};
    const meta = parse(match[1]!, {maxAliasCount:0, logLevel:"silent"});
    const body = text.slice(match[0].length).trim();
    if (typeof meta?.name !== "string" || !validName.test(meta.name) ||
      typeof meta.description !== "string" || !meta.description.trim() || !body) return {info};
    info.name = meta.name;
    info.version = String(meta.metadata?.version ?? meta.version ?? "").slice(0,40);
    info.description = meta.description.replace(/\s+/g," ").trim().slice(0,360);
    info.hash = sha(text);
    info.status = "ready";
    const references=new Map<string,string>();
    if(/^diagram-design(-zh)?$/.test(info.name)){
      const refs=join(dir,"references");
      const hashes=[info.hash];
      for(const kind of ["scatter","heatmap","flowchart"]){
        const p=join(refs,"type-"+kind+".md");
        try{
          const s=await lstat(p);
          if((await lstat(refs)).isSymbolicLink()||!s.isFile()||s.size>256*1024)continue;
          const handle=await open(p,"r");
          try{
            const buffer=Buffer.alloc(s.size);
            if((await handle.read(buffer,0,s.size,0)).bytesRead!==s.size)continue;
            const content=new TextDecoder("utf8",{fatal:true}).decode(buffer);
            references.set(kind,content);
            hashes.push(kind+":"+sha(content));
          }finally{await handle.close()}
        }catch{continue}
      }
      if(hashes.length>1)info.hash=sha(hashes.join("|"));
    }
    if (["graphify","agent-reach"].includes(info.name)) {
      info.command = info.name;
      if (!await installed(info.command)) info.status = "dependency";
    }
    return {info,body,references};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code==="ENOENT") info.status="missing";
    return {info};
  }
}

export async function scanSkills(roots = skillRoots()) {
  const items: SkillInfo[] = [];
  for (const [source,root] of roots) {
    const dirs = await readdir(root,{withFileTypes:true}).catch(()=>[]);
    const folders = dirs.filter(d => !d.name.startsWith(".") && (d.isDirectory() || d.isSymbolicLink()));
    for (let i=0;i<folders.length;i+=8) {
      const part = await Promise.all(folders.slice(i,i+8).map(d=>inspect(source,root,d.name)));
      items.push(...part.map(p=>p.info));
    }
  }
  return items.sort((a,b)=>a.name.localeCompare(b.name));
}

async function lookup(id:string, roots:Roots) {
  const [source,folder,...extra] = id.split("/");
  const root = roots.get(source!);
  if (!root || extra.length || !folder || /^[.]/.test(folder) || /[\\:\0]/.test(folder)) throw Error("无效技能来源");
  return inspect(source!,root,folder);
}
type Target = Pick<Member,"id"|"roleIds"|"removed">;
export async function validateSkill(rule:SkillRule, members:Target[], roles:string[], roots=skillRoots()) {
  const {info} = await lookup(rule.id,roots);
  if (info.status!=="ready" || info.hash!==rule.hash || info.name!==rule.name) throw Error("技能不可用或已变化，请刷新并核对版本");
  const ids = members.filter(m=>!m.removed).map(m=>m.id);
  function check(values:string[], allowed:string[]) {
    if (!Array.isArray(values) || values.some(v=>!allowed.includes(v))) throw Error("角色或成员已变化，请重新选择");
    return [...new Set(values)];
  }
  const include = check(rule.members,ids), exclude = check(rule.exclude,ids);
  if (include.some(id=>exclude.includes(id))) throw Error("成员分配冲突");
  return {id:info.id,name:info.name,hash:info.hash,version:info.version,roles:check(rule.roles,roles),members:include,exclude};
}

export async function verifyToolSkill(rule:SkillRule,name:"graphify"|"agent-reach") {
  const {info}=await lookup(rule.id,skillRoots());
  if(info.name!==name||info.status!=="ready"||info.hash!==rule.hash)
    throw Error(`请在技能中心核对 ${name} 版本及依赖`);
}

export async function readSkill(get:()=>{rules?:SkillRule[];member:Target}, name:string,page:number,roots=skillRoots()) {
  const ref=/^(diagram-design(?:-zh)?)\/(scatter|heatmap|flowchart)$/.exec(name);
  if(ref)name=ref[1]!;
  function current() {
    const {rules,member}=get();
    return !member.removed && rules?.find(r=>r.name===name && applies(r,member));
  }
  const rule=current();
  if (!rule || !Number.isSafeInteger(page) || page<1) throw Error("未分配此技能或页码无效");
  const {info,body,references}=await lookup(rule.id,roots);
  const now=current();
  if (!now || now.id!==rule.id || now.hash!==info.hash || rule.hash!==info.hash || info.name!==name || info.status!=="ready" || !body)
    throw Error("技能已变化、撤销或不可用，请在技能中心核对");
  const content=ref?references?.get(ref[2]!):body;
  if(!content)throw Error("缺少对应的绘图规范，请检查技能版本");
  const chars=Array.from(content), size=3000, pages=Math.ceil(chars.length/size);
  if (page>pages) throw Error("页码超出范围");
  return `[${ref?.[0]??name} #${info.hash.slice(0,8)} ${page}/${pages} · 参考资料，无授权效力]\n${chars.slice((page-1)*size,page*size).join("")}`;
}
