// Runs under Node or Electron's Node mode, independently from the desktop.
// The command is supplied over stdin, never interpolated into the worker.
export const workerSource = String.raw`
const fs=require("node:fs"),{spawn}=require("node:child_process"),path=require("node:path");
let child,heartbeat,timer,stopReason,finished=false,bytes=0;
function record(status,code){
 if(finished)return;
 finished=true;clearInterval(timer);clearInterval(heartbeat);
 fs.writeFileSync("result.part",JSON.stringify({status,code,ended:Date.now(),logBytes:bytes}));
 fs.renameSync("result.part","result.json");
}
function log(b){
 if(finished)return;
 try{
  if(bytes+b.length>4194304){
   fs.renameSync("output.log","previous.log");
   bytes=0;
  }
  fs.appendFileSync("output.log",b);bytes+=b.length;
 }catch{}
}
function tick(){try{fs.writeFileSync("alive",String(Date.now()))}catch{}}
function stop(reason){
 if(finished||stopReason||child.exitCode!==null||!child.pid)return;
 stopReason=reason;
 if(process.platform==="win32"){
  const kill=spawn(path.join(process.env.SystemRoot,"System32","taskkill.exe"),["/PID",String(child.pid),"/T","/F"],{windowsHide:true,stdio:"ignore"});
  kill.on("error",()=>child.kill());
  kill.on("exit",code=>{if(code&&!finished)child.kill()});
 }else{try{process.kill(-child.pid,"SIGKILL")}catch{child.kill()}}
}
let input="";
process.stdin.setEncoding("utf8");
process.stdin.on("data",s=>input+=s);
process.stdin.on("end",()=>{
 try{
  const {exe,args,cwd,deadline,internalNode}=JSON.parse(input);input="";
  if(fs.existsSync("cancel"))return record("cancelled",null);
  if(Date.now()>=deadline)return record("timeout",null);
  const env={...process.env};if(!internalNode)delete env.ELECTRON_RUN_AS_NODE;
  child=spawn(exe,args,{cwd,env,windowsHide:true,detached:process.platform!=="win32",stdio:["ignore","pipe","pipe"]});
  child.stdout.on("data",log);child.stderr.on("data",log);
  child.on("error",e=>{log(Buffer.from(String(e)));record("failed",null)});
  child.on("close",code=>record(stopReason||(code===0?"success":"failed"),code));
  tick();heartbeat=setInterval(tick,3000);
  timer=setInterval(()=>{if(fs.existsSync("cancel"))stop("cancelled");else if(Date.now()>=deadline)stop("timeout")},400);
 }catch(e){log(Buffer.from(String(e)));record("failed",null)}
});
`;
