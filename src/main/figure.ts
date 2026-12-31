import {app,BrowserWindow,dialog} from "electron";
import {randomUUID} from "node:crypto";
import {readFile,writeFile,rename,unlink,stat} from "node:fs/promises";
import {join} from "node:path";
import type {FigureExport} from "../shared/figure.js";
import {pngDensity} from "./png-density.js";

async function pdf(svg:Buffer,width:number,height:number){
  const preview=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  const timer=setTimeout(()=>{if(!preview.isDestroyed())preview.destroy()},30000);
  try{
    const html='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'+
      '<style>@page{size:'+width+'mm '+height+'mm;margin:0}body{margin:0}img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}</style>'+
      '<img src="data:image/svg+xml;base64,'+svg.toString("base64")+'">';
    // A local custom protocol is unnecessary for small figures. Large data URLs exceed Chromium's navigation limit.
    await preview.loadURL("data:text/html,<body></body>");
    await preview.webContents.executeJavaScript('document.open();document.write('+JSON.stringify(html)+');document.close();document.images[0].decode().then(()=>true)');
    return await preview.webContents.printToPDF({printBackground:true,pageRanges:"1",preferCSSPageSize:true,margins:{top:0,right:0,bottom:0,left:0}});
  }finally{clearTimeout(timer);if(!preview.isDestroyed())preview.destroy()}
}

let exporting=false;
export async function saveFigure(win:BrowserWindow,f:FigureExport,verify:()=>Promise<void>){
  if(exporting)throw Error("正在导出，请稍后重试");
  exporting=true;
  try{return await save(win,f,verify)}finally{exporting=false}
}
async function save(win:BrowserWindow,f:FigureExport,verify:()=>Promise<void>){
  const {format,width,height,dpi,data}=f;
  if(!["png","svg","pdf","cjs"].includes(format)||![300,600].includes(dpi)||!Number.isFinite(width)||!Number.isFinite(height)||
    width<50||width>220||height<10||height>400||typeof data!=="string"||data.length>48_000_000)throw Error("图幅或格式超出限制");
  const test=process.env.AIWG_SELFTEST_OUT&&process.env.AIWG_TEST_FIGURE==="1"?process.env.AIWG_SELFTEST_OUT:"";
  const target=test?join(test,"figure."+format):(await dialog.showSaveDialog(win,{defaultPath:"figure."+format,
    filters:[{name:format.toUpperCase(),extensions:[format]}]})).filePath;
  if(!target)return false;
  if(!target.toLowerCase().endsWith("."+format))throw Error("请保留文件扩展名");
  let bytes:Buffer;
  if(format==="cjs"){
    if(!f.recipe||!f.sources?.length||f.recipe.inputs.length!==f.sources.length)throw Error("缺少复现参数");
    const code=await readFile(join(app.getAppPath(),"out/main/replay.cjs.txt"),"utf8");
    bytes=Buffer.from("// Node.js 22+ | node figure.cjs A.csv [B.tsv ...] output.svg\nconst recipe="+JSON.stringify(f.recipe,null,2)+";\n"+code);
  }else if(format==="png")bytes=pngDensity(Buffer.from(data,"base64"),dpi);
  else{
    if(!data.startsWith("<svg ")||!data.endsWith("</svg>"))throw Error("SVG 无效");
    bytes=Buffer.from(data);
    if(format==="pdf")bytes=await pdf(bytes,width,height);
  }
  await verify();
  const old=await stat(target).catch(()=>undefined);
  if(old&&f.sources)for(const source of f.sources){
    const input=await stat(source.path);
    if(input.dev===old.dev&&input.ino===old.ino)throw Error("请另存为新文件，不能覆盖图源");
  }
  const tmp=target+"."+randomUUID()+".tmp";
  try{
    await writeFile(tmp,bytes,{flag:"wx"});
    await rename(tmp,target);
  }finally{await unlink(tmp).catch(()=>{})}
  return true;
}
