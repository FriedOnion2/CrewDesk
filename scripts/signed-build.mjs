import {Arch,build,Platform} from "electron-builder";
import {readFileSync} from "node:fs";
const certificateSha1=process.env.CREWDESK_SIGN_THUMBPRINT?.replaceAll(" ","").toUpperCase();
if(!certificateSha1||!/^[A-F0-9]{40}$/.test(certificateSha1))throw Error("Missing signing identity");
const pkg=JSON.parse(readFileSync("package.json","utf8"));
await build({targets:Platform.WINDOWS.createTarget(['nsis','zip','portable'],Arch.x64),publish:"never",config:{
  ...pkg.build,forceCodeSigning:true,directories:{...pkg.build.directories,output:"release/signed-"+pkg.version},
  win:{...pkg.build.win,signtoolOptions:{certificateSha1,signingHashAlgorithms:["sha256"],
    rfc3161TimeStampServer:"http://timestamp.digicert.com"}}
}});
