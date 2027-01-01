export interface ReplayInput {
  hash:string;
  delimiter:string;
  strict?:boolean;
  fold:number;
  alpha:number;
}
export interface Recipe {
  inputs:ReplayInput[];
  width:number;
  columns:number;
  output:string;
}
export interface FigureExport {
  format:"svg"|"pdf"|"png"|"cjs";
  width:number;
  height:number;
  dpi:300|600;
  data:string;
  recipe?:Recipe;
  group?:string;
  sources?:{path:string;hash:string}[];
}
export type Volcano={svg:string;hash:string;missing:number;zeros:number;quality:{quoted:number;mismatches:number;unrecognized:number;hasDirection:boolean};rows:number};
export type Panel={svg:string;box:number[]};

export function layout(panels:Panel[],width:number,columns:number){
  if(!panels.length||panels.length>6||![1,2,3].includes(columns)||!Number.isFinite(width)||width<50||width>220)
    throw Error("无效的组图布局");
  const cols=Math.min(columns,panels.length),cell=540,gap=18;
  const viewWidth=(cell+gap)*cols-gap;
  const heights:number[]=[];
  for(const [i,p] of panels.entries()){
    if(p.box.length!==4||!p.box.every(Number.isFinite)||p.box[2]!<=0||p.box[3]!<=0)throw Error("无效的面板尺寸");
    const r=Math.floor(i/cols);
    heights[r]=Math.max(heights[r]??0,cell*p.box[3]!/p.box[2]!);
  }
  if(panels.length===1){
    const height=+(width*heights[0]!/cell).toFixed(3);
    return {height,xml:panels[0]!.svg.replace("<svg ",'<svg width="'+width+'mm" height="'+height+'mm" ')};
  }
  const rowY=[0];
  for(const h of heights)rowY.push(rowY.at(-1)!+h+gap+34);
  const viewHeight=rowY.at(-1)!-gap;
  const height=+(width*viewHeight/viewWidth).toFixed(3);
  const body=panels.map(({svg,box},i)=>{
    const letter="ABCDEF"[i]!,x=(i%cols)*(cell+gap),y=rowY[Math.floor(i/cols)]!;
    const h=cell*box[3]!/box[2]!;
    const nested=svg.replace("<svg ",'<svg x="'+x+'" y="'+(y+34)+'" width="'+cell+'" height="'+h+'" ');
    return '<text x="'+(x+4)+'" y="'+(y+25)+'" font-family="Arial,sans-serif" font-weight="bold" font-size="24" fill="#182736">'+letter+'</text>'+nested;
  }).join("");
  const xml='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'mm" height="'+height+'mm" viewBox="0 0 '+viewWidth+' '+viewHeight+'" role="img"><title>Panels A–'+"ABCDEF"[panels.length-1]+'</title><desc>Read panels by row.</desc><rect width="100%" height="100%" fill="white"/>'+body+'</svg>';
  return {xml,height};
}

export function volcanoPanel(svg:string,i:number):Panel{
  return {svg:svg.replaceAll("volcano-title","p"+i+"-title").replaceAll("volcano-desc","p"+i+"-desc"),box:[0,0,540,446]};
}
