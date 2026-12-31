import {useMemo,useState} from "react";
import type {FilePreview} from "../../../shared/types.js";
import type {FigureExport,Volcano} from "../../../shared/figure.js";
import {hub} from "../actions";
import {tr} from "../../../shared/i18n.js";

const NS="http://www.w3.org/2000/svg";
const allowed=new Set("svg title desc metadata defs style g path circle ellipse polygon polyline line rect text tspan textPath marker clipPath mask pattern linearGradient radialGradient stop symbol use".split(" "));
function prepare(raw:string,width:number){
  if(/<!DOCTYPE|<!ENTITY|<\?/i.test(raw))throw Error("请使用静态 SVG");
  const doc=new DOMParser().parseFromString(raw,"image/svg+xml");
  const svg=doc.documentElement;
  if(svg.localName!=="svg"||svg.namespaceURI!==NS||doc.querySelector("parsererror"))throw Error("SVG 解析失败，请检查命名空间与 XML 格式");
  const box=svg.getAttribute("viewBox")?.trim().split(/[,\s]+/).map(Number)??[];
  if(box.length!==4||!box.every(Number.isFinite)||box[2]!<=0||box[3]!<=0)throw Error("需要有效的 viewBox");
  const height=+(width*box[3]!/box[2]!).toFixed(3);
  const warnings=new Set<string>();
  if(!svg.querySelector("title")||!svg.querySelector("desc"))warnings.add("缺少图题或无障碍描述");
  if(!svg.querySelector("text"))warnings.add("未检测到可编辑文字");
  if(height>240)warnings.add("图高超过 240 mm");
  const css=(s:string)=>{
    if(/@|\\|\/\*|(?:url|image-set|image)\s*\((?!#[\w.-]+\))/i.test(s))throw Error("请移除外部资源或复杂样式");
  };
  for(const el of [svg,...Array.from(svg.querySelectorAll("*"))]){
    if(el.namespaceURI!==NS||!allowed.has(el.localName))throw Error("不支持动态或嵌入元素 "+el.localName);
    if(el.localName==="style")css(el.textContent??"");
    for(const a of Array.from(el.attributes)){
      if(/^on|^base$/i.test(a.localName)||a.localName==="href"&&!/^#[\w.-]+$/.test(a.value))throw Error("请移除事件与外链");
      if(a.name==="style"||/url\s*\(|\\/i.test(a.value))css(a.value);
      if(a.name==="font-size"&&/^[\d.]+(px)?$/.test(a.value)&&parseFloat(a.value)*width/box[2]!*72/25.4<7)
        warnings.add("部分标称字号低于 7 pt");
    }
  }
  if(svg.getAttribute("style")?.match(/(?:width|height)\s*:/i))throw Error("请移除根元素中的 CSS 尺寸，保留 viewBox");
  svg.setAttribute("width",width+"mm");svg.setAttribute("height",height+"mm");
  const xml=new XMLSerializer().serializeToString(svg);
  return {xml,height,warnings:[...warnings],url:"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(xml)};
}

function extract(file:FilePreview){
  if(file.kind==="image"){
    const bytes=Uint8Array.from(atob(file.dataUrl!.split(",")[1]!),c=>c.charCodeAt(0));
    return [new TextDecoder("utf-8",{fatal:true}).decode(bytes).trim().replace(/^<\?xml[^>]*>\s*/,"")];
  }
  if(file.truncated)throw Error("HTML 预览已截断，请另存为独立 SVG");
  const source=file.text??"";
  const blocks=source.match(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi)??[];
  return blocks.map(s=>/^<svg\b[^>]*\sxmlns=/i.test(s)?s:s.replace(/^<svg/i,'<svg xmlns="'+NS+'"'));
}

export default function Figure({file,group}:{file:FilePreview;group:string}){
  const [width,setWidth]=useState(89),[dpi,setDpi]=useState<300|600>(600);
  const [zoom,setZoom]=useState(false),[index,pick]=useState(0);
  const [busy,wait]=useState(false),[error,fail]=useState(""),[saved,done]=useState("");
  const [result,setResult]=useState<Volcano>(),[fold,setFold]=useState("1"),[alpha,setAlpha]=useState("0.05");
  const table=/\.[ct]sv$/i.test(file.path);
  const prepared=useMemo(()=>{
    try{
      const all=table?(result?[result.svg]:[]):extract(file);
      if(!all[index])return {error:table?"":"未找到完整内嵌 SVG"};
      return {...prepare(all[index]!,width),count:all.length};
    }catch(e){return {error:String(e)}}
  },[file,table,result,index,width]);
  const f="xml" in prepared?prepared:undefined;
  const w=Math.round(width*dpi/25.4),h=Math.round((f?.height??0)*dpi/25.4);
  async function plot(){
    wait(true);fail("");done("");setResult(undefined);
    try{setResult(await hub("volcano",group,file.path,Number(fold),Number(alpha)))}
    catch(e){fail(String(e))}finally{wait(false)}
  }
  async function save(format:FigureExport["format"]){
    if(!f||busy)return;
    wait(true);fail("");done("");
    try{
      let data=f.xml;
      if(format==="png"){
        if(w*h>32_000_000)throw Error("超过 3200 万像素，请缩小版宽或选择 300 dpi");
        const img=new Image();img.src=f.url;await img.decode();
        const canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;
        const ctx=canvas.getContext("2d")!;
        ctx.fillStyle="white";ctx.fillRect(0,0,w,h);ctx.drawImage(img,0,0,w,h);
        data=canvas.toDataURL("image/png").split(",")[1]!;
      }
      if(await hub("saveFigure",{format,width,height:f.height,dpi,data}))done(format.toUpperCase()+" "+tr("已保存","saved"));
    }catch(e){fail(String(e))}finally{wait(false)}
  }
  return <div className="paper-figure" onChange={()=>{done("");fail("")}}>
    {table&&<div className="team-row">
      <strong>{tr("火山图","Volcano plot")}</strong>
      <label>|log₂FC| ≥ <input type="number" step="any" disabled={busy} value={fold} onChange={e=>{setFold(e.target.value);setResult(undefined)}}/></label>
      <label>adj. P &lt; <input type="number" step="any" disabled={busy} value={alpha} onChange={e=>{setAlpha(e.target.value);setResult(undefined)}}/></label>
      <button className="btn sm primary" disabled={busy} onClick={()=>void plot()}>{tr("读取全表绘图","Plot full table")}</button>
      {!result&&<small>log2FoldChange / logFC / log2FC ＋ padj / adj.P.Val / FDR</small>}
    </div>}
    {result&&<small title={result.hash}>{result.rows} {tr("行，跳过缺失","rows, missing skipped")} {result.missing} · P = 0 {tr("置顶","at top")} {result.zeros} · SHA256 {result.hash.slice(0,12)}</small>}
    {f&&<>
      <div className="team-row">
        {f.count>1&&<select value={index} onChange={e=>pick(+e.target.value)}>{Array.from({length:f.count},(_,i)=><option key={i} value={i}>SVG {i+1}</option>)}</select>}
        <select aria-label="mm" value={width} onChange={e=>setWidth(+e.target.value)}>{[85,89,120,170,180,183].map(n=><option key={n} value={n}>{n} mm</option>)}</select>
        <select aria-label="dpi" value={dpi} onChange={e=>setDpi(+e.target.value as 300|600)}><option value={300}>300 dpi</option><option value={600}>600 dpi</option></select>
        <small>{width} × {f.height.toFixed(1)} mm · {w} × {h} px</small>
        <button className="btn sm" onClick={()=>setZoom(!zoom)}>{zoom?tr("适应","Fit"):"200%"}</button>
        {(["svg","pdf","png"] as const).map(k=><button className="btn sm" key={k} data-export={k} disabled={busy} onClick={()=>void save(k)}>{k.toUpperCase()}</button>)}
      </div>
      <div className="paper-canvas"><img alt={file.path} src={f.url} style={zoom?{width:"200%"}:{maxHeight:"44vh",maxWidth:"100%"}}/></div>
      {!!f.warnings.length&&<small>⚠ {f.warnings.join(" · ")}</small>}
      {/\.html?$/i.test(file.path)&&<small>{tr("仅提取静态 SVG，页面样式和脚本不会加载。请核对字体与颜色。","Static SVG only. Check fonts and colors without page styles or scripts.")}</small>}
    </>}
    {(error||prepared.error)&&<div role="alert" className="inline-alert">{error||prepared.error}</div>}
    {saved&&<small role="status">{saved}</small>}
  </div>;
}
