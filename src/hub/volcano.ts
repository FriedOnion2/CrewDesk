import {volcano} from "./volcano-plot.js";
export {volcano};
import {createHash} from "node:crypto";
import {open} from "node:fs/promises";
import {resolveAllowed} from "./files.js";

export async function verifySources(sources:{path:string;hash:string}[],roots:string[]){
  for(const [i,source] of sources.entries()){
    const file=await open(await resolveAllowed(source.path,roots),"r");
    try{
      const s=await file.stat();
      if(!s.isFile()||s.size>8*1024*1024)throw Error("图源超限");
      const bytes=Buffer.alloc(s.size);
      if((await file.read(bytes,0,s.size,0)).bytesRead!==s.size||createHash("sha256").update(bytes).digest("hex")!==source.hash)
        throw Error("面板 "+"ABCDEF"[i]+" 源文件已变化，请刷新并重新绘图");
    }finally{await file.close()}
  }
}

export async function volcanoFile(path:string,roots:string[],fold:number,alpha:number,strict=false){
  const real=await resolveAllowed(path,roots);
  if(!/\.[ct]sv$/i.test(real))throw Error("请选择 CSV / TSV");
  const file=await open(real,"r");
  try{
    const s=await file.stat();
    if(!s.isFile()||s.size>8*1024*1024)throw Error("限 8 MiB 以内的差异分析表");
    const bytes=Buffer.alloc(s.size);
    if((await file.read(bytes,0,s.size,0)).bytesRead!==s.size)throw Error("请刷新后重试");
    return volcano(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes),/\.tsv$/i.test(real)?"\t":",",fold,alpha,strict);
  }finally{await file.close()}
}
