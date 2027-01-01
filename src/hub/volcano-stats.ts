const number=(v:string)=>/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())?Number(v):NaN;
export function classify(header:string[],rows:string[][],fold:number,alpha:number,strict:boolean,draw=false){
  if(!Number.isFinite(fold)||fold<=0||fold>100||!Number.isFinite(alpha)||alpha<=0||alpha>=1)throw Error("请核对倍数和校正 P 值阈值");
  function column(names:string[]){
    const indexes=header.flatMap((v,i)=>names.includes(v)?[i]:[]);
    if(indexes.length!==1)throw Error("请提供唯一的列 "+names.join(" / "));
    return indexes[0]!;
  }
  const xi=column(["log2foldchange","logfc","log2fc"]),pi=column(["padj","adj.p.val","fdr"]);
  if(rows.length>60000)throw Error("超过 60,000 行，未截取数据");
  const direction=header.indexOf("direction"),gene=header.indexOf("gene");
  let mismatches=0,unrecognized=0,quoted=0;
  const counts=[0,0,0];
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
    const kind=p<alpha&&(strict?Math.abs(x)>fold:Math.abs(x)>=fold)?(x>0?2:1):0;
    counts[kind]=counts[kind]!+1;
    const flag=row[direction]?.trim()??"";
    if(/^".*"$/.test(flag)||/^".*"$/.test(row[gene]??""))quoted++;
    if(direction>=0){
      const value=flag.replace(/^"(.*)"$/,"$1").toLowerCase();
      const actual=["ns","down","up"].indexOf(value);
      if(actual<0)unrecognized++;
      else if(actual!==kind)mismatches++;
    }
    if(draw)points.push({x,y,kind});
  }
  if(!rows.length||missing===rows.length)throw Error("没有可绘制的数据");
  return {xi,pi,missing,zeros,maxX,maxY,points,counts,quality:{quoted,mismatches,unrecognized,hasDirection:direction>=0}};
}
