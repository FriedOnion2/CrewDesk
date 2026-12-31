import { execFile } from "node:child_process";
import { access, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import type { GraphResult } from "../shared/graph.js";
import { graphWorker } from "./graph-worker.js";

async function interpreter() {
  const home=homedir(), win=process.platform==="win32";
  const scripts=win?"Scripts/python.exe":"bin/python";
  const uv=process.env.UV_TOOL_DIR || (win ? join(process.env.APPDATA||join(home,"AppData","Roaming"),"uv","tools") : join(home,".local/share/uv/tools"));
  const paths=[join(uv,"graphifyy",scripts),join(home,".local/share/pipx/venvs/graphifyy",scripts)];
  for(const dir of (process.env.PATH??"").split(delimiter).filter(isAbsolute)){
    try {await access(join(dir,win?"graphify.exe":"graphify"))}catch{continue}
    paths.push(join(dir,win?"python.exe":"python"),join(dir,"..",win?"python.exe":"bin/python3"));
  }
  for(const path of paths) {
    try{ await access(path); return path; }catch{continue}
  }
  throw Error("未找到 Graphify Python 环境，请安装 uv tool install 'graphifyy[r]' 并重启群匠");
}

const errors:Record<string,string>={
  scope:"图谱超出范围，请缩小项目或用 .graphify-ignore 排除子目录",
  changed:"建图时文件变化，请重新查询", unsafe:"项目文件路径异常",
  empty:"未提取到节点，请检查解析依赖（R 需要 graphifyy[r]）",
  "no-files":"没有符合条件的源文件或 Markdown 文档",
};
export class TeamGraphs {
  private queues=new Map<string,Promise<unknown>>();
  private active=new Map<string,AbortController>();
  private closed=false;
  constructor(private base:string) {}
  private enqueue<T>(id:string, fn:(dir:string)=>Promise<T>) {
    const dir=join(this.base,createHash("sha256").update(id).digest("hex"));
    const last=this.queues.get(id)??Promise.resolve();
    const task=last.catch(()=>{}).then(()=>fn(dir)).finally(()=>{
      if(this.queues.get(id)===task)this.queues.delete(id);
    });
    this.queues.set(id,task);
    return task;
  }
  run(id:string,root:string,query:string,valid:()=>boolean) {
    if(typeof query!=="string"||query.length>160||/[\x00-\x1f]/.test(query)) throw Error("查询限 160 字符");
    return this.enqueue(id,async dir=>{
      if(this.closed||!valid())throw Error("图谱已关闭或权限变化");
      const python=await interpreter();
      await mkdir(dir,{recursive:true,mode:0o700});
      if(this.closed||!valid())throw Error("图谱已关闭或权限变化");
      const controller=new AbortController();
      this.active.set(id,controller);
      try{
        const env:NodeJS.ProcessEnv={};
        for(const k of ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA","SYSTEMROOT","TEMP","TMP","LANG","PATH"])
          if(process.env[k])env[k]=process.env[k];
        const raw=await new Promise<string>((resolve,reject)=>{
          const child=execFile(python,["-I","-X","utf8","-c",graphWorker],{
            cwd:dir,windowsHide:true,timeout:120000,signal:controller.signal,env,maxBuffer:1024*1024,
          },(err,stdout,stderr)=>{
            if(err)reject(Error(stderr.includes("graphify")&&stderr.includes("ModuleNotFoundError")?
              "请安装 graphifyy[r] 并重启群匠":"Graphify 未完成，请检查依赖、编码、文件权限和项目大小"));
            else resolve(stdout.trim().split("\n").at(-1)??"");
          });
          child.stdin?.on("error",()=>{}).end(JSON.stringify({root,query}));
        });
        if(this.closed||!valid())throw Error("授权发生变化，结果已丢弃");
        const data=JSON.parse(raw);
        if(data.error || !Array.isArray(data.hits))throw Error(errors[data.error]??"无法解析项目，请检查范围及 Graphify 版本");
        return data as GraphResult;
      }finally{this.active.delete(id)}
    });
  }
  clear(id:string) {
    this.active.get(id)?.abort();
    return this.enqueue(id,dir=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  }
  close(){
    this.closed=true;
    for(const controller of this.active.values())controller.abort();
  }
}
