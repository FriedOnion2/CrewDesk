import {layout,volcanoPanel,type Volcano,type Panel} from "../../../shared/figure.js";
export interface Input {path:string;plot?:Volcano;svg:string;hash:string}
export const digest=async(data:string|Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",typeof data==="string"?new TextEncoder().encode(data):data)),n=>n.toString(16).padStart(2,"0")).join("");
export const decode=(uri:string)=>Uint8Array.from(atob(uri.split(",")[1]!),c=>c.charCodeAt(0));

function external(raw:string,i:number):Panel{
  const doc=new DOMParser().parseFromString(raw,"image/svg+xml");
  const root=doc.documentElement;
  const box=root.getAttribute("viewBox")!.trim().split(/[,\s]+/).map(Number);
  if(doc.querySelector("style"))throw Error("组图请将样式写入元素属性，避免跨面板覆盖");
  const prefix="p"+i+"-";
  for(const el of [root,...Array.from(root.querySelectorAll("*"))]){
    for(const a of Array.from(el.attributes)){
      if(a.localName==="id")a.value=prefix+a.value;
      else if(a.localName==="href")a.value="#"+prefix+a.value.slice(1);
      else if(["aria-labelledby","aria-describedby"].includes(a.name))a.value=a.value.split(/\s+/).map(s=>prefix+s).join(" ");
      else if(/url\(#/i.test(a.value))a.value=a.value.replace(/url\(#/gi,"url(#"+prefix);
    }
  }
  for(const a of ["width","height","x","y"])root.removeAttribute(a);
  return {svg:new XMLSerializer().serializeToString(root),box};
}
export function compose(inputs:Input[],width:number,columns:number,prepare:(raw:string,w:number)=>{xml:string;height:number;warnings:string[];url:string}){
  if(inputs.length===1&&!inputs[0]!.plot)return prepare(inputs[0]!.svg,width);
  const warnings=new Set<string>();
  const panels=inputs.map(({svg,plot},i)=>{
    const checked=prepare(svg,width/Math.min(columns,inputs.length));
    for(const msg of checked.warnings)warnings.add("ABCDEF"[i]+" · "+msg);
    return plot?volcanoPanel(svg,i):external(checked.xml,i);
  });
  const {xml,height}=layout(panels,width,columns);
  if(height>240)warnings.add("图高超过 240 mm");
  if(height<10||height>400)warnings.add("请调整版宽或列数，导出高度须为 10–400 mm");
  return {xml,height,warnings:[...warnings],url:"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(xml)};
}
