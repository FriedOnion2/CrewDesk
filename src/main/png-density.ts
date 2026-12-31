import {crc32} from "node:zlib";
export function pngDensity(png:Buffer,dpi:number){
  if(png.subarray(0,8).toString("hex")!=="89504e470d0a1a0a"||png.toString("ascii",12,16)!=="IHDR")throw Error("PNG 格式错误");
  const density=Buffer.alloc(21);
  density.writeUInt32BE(9,0);
  density.write("pHYs",4);
  for(const offset of [8,12])density.writeUInt32BE(Math.round(dpi/0.0254),offset);
  density[16]=1;
  density.writeUInt32BE(crc32(density.subarray(4,17)),17);
  const chunks=[png.subarray(0,8)];
  for(let pos=8;pos<png.length;){
    const end=pos+png.readUInt32BE(pos)+12;
    if(end>png.length)throw Error("PNG 数据不完整");
    const tag=png.toString("ascii",pos+4,pos+8);
    if(tag!=="pHYs")chunks.push(png.subarray(pos,end));
    if(tag==="IHDR")chunks.push(density);
    pos=end;
  }
  return Buffer.concat(chunks);
}
