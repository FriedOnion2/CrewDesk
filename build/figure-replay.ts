import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {volcano} from "../src/hub/volcano-plot.js";
import {layout,volcanoPanel,type Recipe} from "../src/shared/figure.js";
declare const recipe:Recipe;
const paths=process.argv.slice(2);
if(paths.length!==recipe.inputs.length+1||!paths.at(-1)?.endsWith(".svg"))
  throw Error("Usage: node figure.cjs A.csv [B.tsv ...] output.svg");
const panels=recipe.inputs.map(({hash,delimiter,fold,alpha,strict},i)=>{
  const text=new TextDecoder("utf8",{fatal:true,ignoreBOM:true}).decode(readFileSync(paths[i]!));
  if(createHash("sha256").update(text).digest("hex")!==hash)throw Error("Input SHA256 mismatch in panel "+"ABCDEF"[i]);
  const plot=volcano(text,delimiter,fold,alpha,strict);
  console.log("ABCDEF"[i],plot.rows,"rows",plot.missing,"missing",plot.zeros,"zeros");
  return volcanoPanel(plot.svg,i);
});
const {xml}=layout(panels,recipe.width,recipe.columns);
if(createHash("sha256").update(xml).digest("hex")!==recipe.output)throw Error("Output SVG mismatch");
writeFileSync(paths.at(-1)!,xml,{flag:"wx"});
console.log("Verified SVG",recipe.output);
