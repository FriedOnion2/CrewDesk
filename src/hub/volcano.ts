import {parse} from "csv-parse/sync";
import {createHash} from "node:crypto";
import {open} from "node:fs/promises";
import {resolveAllowed} from "./files.js";

export async function volcanoFile(path:string,roots:string[],fold:number,alpha:number){
  const real=await resolveAllowed(path,roots);
  if(!/\.[ct]sv$/i.test(real))throw Error("请选择 CSV / TSV");
  const file=await open(real,"r");
  try{
    const s=await file.stat();
    if(!s.isFile()||s.size>8*1024*1024)throw Error("限 8 MiB 以内的差异分析表");
    const bytes=Buffer.alloc(s.size);
    if((await file.read(bytes,0,s.size,0)).bytesRead!==s.size)throw Error("请刷新后重试");
    return volcano(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes),/\.tsv$/i.test(real)?"\t":",",fold,alpha);
  }finally{await file.close()}
}

const number=(v:string)=>/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())?Number(v):NaN;
export function volcano(text:string,delimiter:string,fold:number,alpha:number){
  if(!Number.isFinite(fold)||fold<=0||fold>100||!Number.isFinite(alpha)||alpha<=0||alpha>=1)throw Error("请核对倍数和校正 P 值阈值");
  let rows:string[][];
  try{rows=parse(text,{bom:true,delimiter,skip_empty_lines:true,max_record_size:65536,to:60002})}
  catch{throw Error("表格解析失败，请检查分隔符、引号和列数")}
  const header=rows.shift()?.map(s=>s.trim().toLowerCase())??[];
  function column(names:string[]){
    const indexes=header.flatMap((v,i)=>names.includes(v)?[i]:[]);
    if(indexes.length!==1)throw Error("请提供唯一的列 "+names.join(" / "));
    return indexes[0]!;
  }
  const xi=column(["log2foldchange","logfc","log2fc"]),pi=column(["padj","adj.p.val","fdr"]);
  if(rows.length>60000)throw Error("超过 60,000 行，未截取数据");
  const points:{x:number;y:number;kind:number}[]=[];
  let maxX=fold,maxY=-Math.log10(alpha),missing=0,zeros=0;
  for(const [i,row] of rows.entries()){
    const a=row[xi]!,b=row[pi]!;
    if([a,b].some(v=>/^(?:NA|NaN)?$/i.test(v.trim()))){missing++;continue}
    const x=number(a),p=number(b);
    if(!Number.isFinite(x)||Math.abs(x)>1000||!Number.isFinite(p)||p<0||p>1)throw Error("第 "+(i+1)+" 条数据的 log₂FC 或校正 P 值无效");
    if(p===0)zeros++;
    const y=p===0?Infinity:-Math.log10(p);
    maxX=Math.max(maxX,Math.abs(x));
    if(p>0)maxY=Math.max(maxY,y);
    points.push({x,y,kind:p<alpha&&Math.abs(x)>=fold?(x>0?2:1):0});
  }
  if(!points.length)throw Error("没有可绘制的数据");
  const counts=[0,0,0],paths=["","",""];
  const sx=Math.max(1,Math.ceil(maxX/2)*2), sy=Math.max(4,Math.ceil(maxY/4)*4);
  const X=(x:number)=>294+x*216/sx,Y=(y:number)=>351-y*272/sy;
  const glyph=["m-1.6 0a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0 -3.2 0","m-2.6 -1.6h5.2l-2.6 4.5z","m-2.6 1.6h5.2l-2.6 -4.5z"];
  const colors=["#87929e","#0072b2","#c45100"];
  for(const {x,y,kind} of points){
    counts[kind]=counts[kind]!+1;
    paths[kind]+="M"+X(x).toFixed(2)+" "+(isFinite(y)?Y(y):63).toFixed(2)+glyph[kind];
  }
  const hash=createHash("sha256").update(text).digest("hex");
  const note="|log₂ FC| ≥ "+fold+"  ·  adjusted P &lt; "+alpha;
  const label=(x:number,y:number,v:string|number,anchor="middle")=>'<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'">'+v+"</text>";
  let grid="";
  for(let i=0;i<=4;i++){
    const y=Y(i*sy/4), x=(i-2)*sx/2;
    grid+='<path stroke="#e1e6eb" d="M65 '+y+'H523"/>'+label(51,y+5,i*sy/4,"end")+label(X(x),374,x);
  }
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 446" role="img" aria-labelledby="volcano-title volcano-desc">'+
    '<title id="volcano-title">Differential expression</title><desc id="volcano-desc">'+note+'. Missing rows: '+missing+'. Zero adjusted P values at top: '+zeros+'.</desc>'+
    '<metadata>SHA256 '+hash+'; columns '+header[xi]+', '+header[pi]+'; rows '+rows.length+'</metadata>'+
    '<rect width="540" height="446" fill="white"/><g font-family="Arial, sans-serif" font-size="16.5" fill="#192b3b">'+
    ["Other","Down","Up"].map((s,i)=>'<path fill="'+colors[i]+'" d="M'+(75+157*i)+' 27'+glyph[i]+'"/>'+label(87+157*i,32,s+" ("+counts[i]+")","start")).join("")+
    grid+'<path fill="none" stroke="#24394b" stroke-width="1.4" d="M65 51V351H523"/>'+
    '<path stroke="#596977" stroke-dasharray="5 4" d="M65 '+Y(-Math.log10(alpha))+'H523 M'+X(-fold)+' 53V351 M'+X(fold)+' 53V351"/>'+
    paths.map((v,i)=>v?'<path fill="'+colors[i]+'" fill-opacity="'+(i?0.9:0.6)+'" d="'+v+'"/>':"").join("")+
    label(294,400,"log₂ fold change")+'<text transform="translate(21 202) rotate(-90)" text-anchor="middle">−log₁₀ adjusted P</text>'+
    label(270,430,note+(zeros?"  ·  P = 0 at top ("+zeros+")":""))+'</g></svg>';
  return {svg,hash,missing,zeros,rows:rows.length};
}
