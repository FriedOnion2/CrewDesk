import {build} from "esbuild";
import {readFileSync} from "node:fs";
const license=readFileSync("node_modules/csv-parse/LICENSE","utf8");
await build({entryPoints:["build/figure-replay.ts"],bundle:true,platform:"node",format:"cjs",
  target:"node22",outfile:"out/main/replay.cjs.txt",banner:{js:"/* csv-parse 6.1.0\n"+license+"*/"}});
