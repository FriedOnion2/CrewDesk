// Detached Node process. No shell, no interpolation of plan values into code.
export const computeWorker = String.raw`
const fs=require("node:fs"),p=require("node:path"),{createHash,randomUUID}=require("node:crypto"),{spawn}=require("node:child_process");
const run=process.cwd(),base=p.dirname(run),payload=fs.readFileSync("plan.json");
const sha=x=>createHash("sha256").update(x).digest("hex");
if(sha(payload)!==process.argv[1])throw Error("Approved plan changed");
const plan=JSON.parse(payload);
const digest=async (f,binary=false)=>{
 const st=fs.lstatSync(f,{bigint:true});
 if(!st.isFile()||(!binary&&st.nlink!==1n)||fs.realpathSync(f)!==f)throw Error("Not a regular file: "+f);
 const h=createHash("sha256");
 for await (const buf of fs.createReadStream(f))h.update(buf);
 const end=fs.lstatSync(f,{bigint:true});
 if(["dev","ino","size","mtimeNs","ctimeNs"].some(k=>st[k]!==end[k]))throw Error("Changed during read: "+f);
 return h.digest("hex");
};
function save(file,obj){
 const temp=file+"."+randomUUID();
 fs.writeFileSync(temp,JSON.stringify(obj,null,2),{flag:"wx"});fs.renameSync(temp,file);
}
const manifest=[],files=new Map(),keys=new Map();
async function execute(){
 for(const name of plan.inputs){
 const path=p.join(plan.root,name);
 if(p.relative(plan.root,path).startsWith("..")||fs.realpathSync(path)!==path)throw Error("Invalid source "+name);
 files.set(name,{path,hash:await digest(path)});
 }
 for(const s of plan.steps){
 const cwd=p.join(run,s.id+".work");fs.mkdirSync(cwd);
 const script=p.join(cwd,p.basename(s.script));
 const inputs=s.inputs.map(x=>[x,files.get(x).hash]);
 if(await digest(s.exe,true)!==s.binary)throw Error("Interpreter changed: "+s.id);
 const key=sha(JSON.stringify([1,s,inputs,s.needs.map(n=>keys.get(n))]));
 const state={id:s.id,key,status:"running",inputs,outputs:{}};
 manifest.push(state);save("progress.json",manifest);
 const checkpoint=p.join(base,key+".json");
 let hit=false;
 try{
 const prev=JSON.parse(fs.readFileSync(checkpoint,"utf8"));
 if(!/^[a-f0-9-]{36}$/.test(prev.run)||prev.key!==key)throw Error();
 for(const name of s.outputs){
 const src=p.join(base,prev.run,s.id+".work",name);
 if(await digest(src)!==prev.outputs[name])throw Error();
 }
 for(const name of s.outputs){
 const dest=p.join(cwd,name);
 fs.copyFileSync(p.join(base,prev.run,s.id+".work",name),dest,fs.constants.COPYFILE_EXCL);
 if(await digest(dest)!==prev.outputs[name])throw Error("Checkpoint changed");
 }
 hit=true;
 }catch(e){
 if(s.outputs.some(x=>fs.existsSync(p.join(cwd,x))))throw Error("Incomplete checkpoint copy");
 }
 if(!hit){
 for(const [name,hash] of inputs){
 const copy=p.join(cwd,p.basename(name));
 fs.copyFileSync(files.get(name).path,copy,fs.constants.COPYFILE_EXCL);
 if(await digest(copy)!==hash)throw Error("Input changed "+name);
 }
 fs.copyFileSync(p.join(run,s.id+".source"),script,fs.constants.COPYFILE_EXCL);
 if(await digest(script)!==s.sha)throw Error("Script changed");
 const env={...process.env};
 if(!s.node)delete env.ELECTRON_RUN_AS_NODE;
 const flags=s.node?[]:s.script.endsWith(".py")?["-I"]:["--vanilla"];
 console.log("RUN",s.id);
 await new Promise((ok,fail)=>{
 const child=spawn(s.exe,[...flags,script,...s.args],{cwd,stdio:["ignore","inherit","inherit"],windowsHide:true,env});
 child.on("error",fail);child.on("close",code=>code===0?ok():fail(Error("Exit "+code+" at "+s.id)));
 });
 }else console.log("REUSE",s.id);
 for(const name of s.outputs){
 const path=p.join(cwd,name);
 const hash=await digest(path);
 if(!fs.statSync(path).size)throw Error("Empty output "+name);
 state.outputs[name]=hash;files.set(name,{path,hash});
 }
 keys.set(s.id,[key,state.outputs]);state.status=hit?"reused":"success";
 save(checkpoint,{run:p.basename(run),key,outputs:state.outputs});
 save("progress.json",manifest);
 }
 for(const [name,f] of files)if(await digest(f.path)!==f.hash)throw Error("Stale file "+name);
 save("complete.json",manifest);console.log("DONE",run);
}
execute().catch(err=>{
 const current=manifest.at(-1);
 if(current?.status==="running")current.status="failed";
 save("progress.json",manifest);console.error(err.message);process.exitCode=1;
});
`;
