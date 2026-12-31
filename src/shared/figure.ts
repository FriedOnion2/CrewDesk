export interface FigureExport {
  format:"svg"|"pdf"|"png";
  width:number;
  height:number;
  dpi:300|600;
  data:string;
}
export type Volcano={svg:string;hash:string;missing:number;zeros:number;rows:number};
