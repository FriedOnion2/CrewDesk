import {BrowserWindow,dialog} from "electron";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import type {FigureExport} from "../shared/figure.js";
import {pngDensity} from "./png-density.js";

async function pdf(svg:Buffer,width:number,height:number){
  const preview=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  try{
    const html='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'+
      '<style>@page{size:'+width+'mm '+height+'mm;margin:0}body{margin:0}img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}</style>'+
      '<img src="data:image/svg+xml;base64,'+svg.toString("base64")+'">';
    // A local custom protocol is unnecessary for small figures. Large data URLs exceed Chromium's navigation limit.
    await preview.loadURL("data:text/html,<body></body>");
    await preview.webContents.executeJavaScript('document.open();document.write('+JSON.stringify(html)+');document.close();document.images[0].decode().then(()=>true)');
    return await preview.webContents.printToPDF({printBackground:true,pageRanges:"1",preferCSSPageSize:true,margins:{top:0,right:0,bottom:0,left:0}});
  }finally{preview.destroy()}
}

export async function saveFigure(win:BrowserWindow,f:FigureExport){
  const {format,width,height,dpi,data}=f;
  if(!["png","svg","pdf"].includes(format)||![300,600].includes(dpi)||!Number.isFinite(width)||!Number.isFinite(height)||
    width<50||width>220||height<10||height>400||typeof data!=="string"||data.length>48_000_000)throw Error("图幅或格式超出限制");
  const test=process.env.AIWG_SELFTEST_OUT&&process.env.AIWG_TEST_FIGURE==="1"?process.env.AIWG_SELFTEST_OUT:"";
  const target=test?join(test,"figure."+format):(await dialog.showSaveDialog(win,{defaultPath:"figure."+format,
    filters:[{name:format.toUpperCase(),extensions:[format]}]})).filePath;
  if(!target)return false;
  if(!target.toLowerCase().endsWith("."+format))throw Error("请保留文件扩展名");
  let bytes:Buffer;
  if(format==="png")bytes=pngDensity(Buffer.from(data,"base64"),dpi);
  else{
    if(!data.startsWith("<svg ")||!data.endsWith("</svg>"))throw Error("SVG 无效");
    bytes=Buffer.from(data);
    if(format==="pdf")bytes=await pdf(bytes,width,height);
  }
  await writeFile(target,bytes);
  return true;
}
