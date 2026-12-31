// Python runs with -I, outside the project. Only the staged allowlist reaches Graphify.
export const graphWorker = String.raw`
import os, sys, json, time, hashlib, tempfile, stat, re, io, contextlib
from pathlib import Path
from importlib.metadata import version
from collections import defaultdict, deque
start=time.monotonic()
args=json.load(sys.stdin)
root=Path(args['root']).resolve(strict=True)
cache=Path.cwd()
query=args['query'].strip().casefold()
ver=version("graphifyy")
try: rpack=version("tree-sitter-language-pack")
except ImportError: rpack="absent"
skip=set("node_modules vendor env venv renv packrat __pycache__ dist build out compiled target coverage release graphify-out data datasets raw raw_data input inputs results result outputs output figures logs cache tmp temp samples fastq bam counts matrices matrix backups backup secrets credentials private attachments".split())
exts=set(".py .r .js .ts .tsx .jsx .mjs .cjs .sh .bash .sql .go .java .rs .cpp .c .h .jl .rb .md".split())
def linked(s):
    return stat.S_ISLNK(s.st_mode) or bool(getattr(s,"st_file_attributes",0)&1024)
def collect():
    files={}
    skipped=total=visited=0
    def walk(folder,depth):
        nonlocal skipped,total,visited
        if depth>24: raise ValueError("scope")
        for ent in os.scandir(folder):
            visited+=1
            if visited>100000: raise ValueError("scope")
            name=ent.name.lower()
            if name.startswith(".") or name in skip: continue
            p=Path(ent.path)
            s=p.lstat()
            if linked(s): skipped+=1; continue
            if stat.S_ISDIR(s.st_mode):
                if p.resolve()!=cache and not (p/".graphify-ignore").exists(): walk(p,depth+1)
                continue
            if p.suffix.lower() not in exts: continue
            if name.endswith((".min.js",".d.ts")) or re.search(r"(secret|credential|password|token|private[_-]?key)",name): skipped+=1; continue
            if not stat.S_ISREG(s.st_mode) or s.st_nlink>1 or s.st_size>1024*1024: skipped+=1;continue
            resolved=p.resolve(strict=True)
            if not resolved.is_relative_to(root) or resolved!=p: raise ValueError("unsafe")
            with open(p,"rb") as f:
                if not os.path.samestat(s,os.fstat(f.fileno())): raise ValueError("changed")
                data=f.read(1048577)
            if len(data)!=s.st_size: raise ValueError("changed")
            if b"\0" in data or not data.strip(): skipped+=1;continue
            if b"-----BEGIN " in data and b"PRIVATE KEY-----" in data: skipped+=1;continue
            total+=len(data)
            if total>48*1024*1024 or len(files)>=4000: raise ValueError("scope")
            files[p.relative_to(root).as_posix()]=data
    if (root/".graphify-ignore").exists():raise ValueError("no-files")
    walk(root,0)
    digest=hashlib.sha256(("schema4:"+ver+":"+rpack).encode())
    for k in sorted(files):
        digest.update(k.encode()+b"\0"+hashlib.sha256(files[k]).digest())
    return files,digest.hexdigest(),skipped,total
def store(path,data):
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=True,separators=(",",":")),encoding="utf8")
    tmp.replace(path)
def clean(v,n=180):
    return " ".join(str(v or "").split())[:n]
def build(files,key):
    from graphify.extract import extract
    buf=io.StringIO()
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        stage=Path(tmp)
        paths=[]
        for k,data in sorted(files.items()):
            dest=stage/k
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(data)
            paths.append(dest)
        with contextlib.redirect_stdout(buf),contextlib.redirect_stderr(buf):
            d=extract(paths,cache_root=cache,root=stage,parallel=False)
    nodes={}
    links=[]
    covered=set()
    ambiguous=set()
    for n in d["nodes"]:
        f=str(n.get("source_file","")).replace("\\","/")
        if f not in files or not n.get("label"):continue
        covered.add(f)
        if n["id"] in nodes and nodes[n["id"]]["file"]!=f:ambiguous.add(n["id"])
        nodes[n["id"]]={"file":f,"name":clean(n["label"],120),"line":clean(n.get("source_location"),24)}
    for ident in ambiguous:nodes.pop(ident,None)
    for e in d["edges"]:
        a,b=e.get("source"),e.get("target")
        if a not in nodes or b not in nodes: continue
        f=str(e.get("source_file","")).replace("\\","/")
        at=(f if f in files else nodes[a]["file"])+":"+clean(e.get("source_location"),24)
        links.append([a,b,clean(e.get("relation"),40),clean(e.get("confidence"),20) or "UNKNOWN",at])
    if len(nodes)>120000 or len(links)>400000: raise ValueError("scope")
    warnings=[]
    if ambiguous:warnings.append("已略去 %d 个跨文件歧义节点"%len(ambiguous))
    covered={n["file"] for n in nodes.values()}
    missed=sorted(set(files)-covered)
    if missed: warnings.append("未覆盖 %d: %s"%(len(missed),", ".join(missed[:3])[:160]))
    if any(f.lower().endswith(".r") for f in missed):
        warnings.append("检查 R 解析依赖 graphifyy[r] 和文件编码")
    if d.get("failed_sources") or d.get("skipped_sources"): warnings.append("解析器报告部分文件失败或跳过")
    if not nodes: raise ValueError("empty")
    hit=re.search(r"AST cache: (\d+)/",buf.getvalue())
    return dict(version=ver,revision=key[:12],covered=len(covered),nodes=len(nodes),edges=len(links),warnings=warnings,
                astHits=int(hit[1]) if hit else 0,built=int(time.time()*1000),points=nodes,relations=links)
def lookup(g,q):
    nodes=g["points"];edges=g["relations"]
    def rank(term):
        term=term.strip().removesuffix("()")
        if not term:return []
        scope,sep,term=term.rpartition("#")
        found=[]
        for k,p in nodes.items():
            name=p['name'].casefold().removesuffix("()")
            path=p['file'].casefold()
            if scope and path!=scope:continue
            if term==name:score=0
            elif path==term:score=1
            elif term in name:score=2
            elif term in path:score=3
            else:continue
            found.append((score,path,p['line'],k))
        return [x[3] for x in sorted(found)]
    if not q:return dict(hits=[],links=[],more=False,message="")
    incoming=q.startswith("in:")
    outgoing=q.startswith("out:")
    if incoming or outgoing:q=q.split(":",1)[1]
    parts=q.split("->",1)
    hits=rank(parts[0])
    picked=[];message="";more=False
    if len(parts)==2:
        ends=rank(parts[1])
        if not hits or not ends:message="端点未命中，请核对文件或函数名"
        else:
            if len(hits)>1 or len(ends)>1:message="按首个匹配端点查找，请核对路径"
            hits=[hits[0],ends[0]]
            adj=defaultdict(list)
            for e in edges:adj[e[0]].append(e)
            seen={hits[0]}; queue=deque([(hits[0],[])])
            while queue:
                n,path=queue.popleft()
                if n==hits[1]:picked=path;break
                if len(path)>=6:continue
                for e in adj[n]:
                    if e[1] not in seen:
                        seen.add(e[1]);queue.append((e[1],path+[e]))
            if not picked:message+=" 未找到 6 跳内有向路径，不能据此排除依赖"
    else:
        if not hits:message="未命中，请查源码或换用文件名"
        pos={k:i for i,k in enumerate(hits[:6])}
        selected=[e for e in edges if (not incoming and e[0] in pos) or (not outgoing and e[1] in pos)]
        selected.sort(key=lambda e:(min(pos.get(e[0],99),pos.get(e[1],99)),e[2]=="contains",e[3]!="EXTRACTED"))
        more=len(hits)>5 or len(selected)>8
        hits=hits[:5];picked=selected[:8]
    return dict(hits=[nodes[k] for k in hits],links=[{"from":nodes[a],"to":nodes[b],"relation":r,"confidence":c,"at":at} for a,b,r,c,at in picked],more=more,message=message)
def main():
    files,key,skipped,total=collect()
    if not files:raise ValueError("no-files")
    path=cache/(key+".json")
    reused=path.exists()
    if reused:
        try:g=json.loads(path.read_text(encoding="utf8"))
        except (ValueError,OSError):reused=False
    if not reused:
        g=build(files,key)
        if collect()[1]!=key:raise ValueError("changed")
        store(path,g)
        for old in sorted(cache.glob("?"*64+".json"),key=lambda p:p.stat().st_mtime,reverse=True)[4:]:
            old.unlink(missing_ok=True)
            old.with_suffix(".queries").unlink(missing_ok=True)
    stats=cache/(key+".queries")
    try:s=json.loads(stats.read_text(encoding="utf8")) if reused else {}
    except (ValueError,OSError):s={}
    memo=s.setdefault("memo",{})
    qid=hashlib.sha256(query.encode()).hexdigest()
    hit=query!="" and qid in memo
    result=memo[qid] if hit else lookup(g,query)
    if query:
        memo[qid]=result
        if len(memo)>64:del memo[next(iter(memo))]
        s["queries"]=s.get("queries",0)+1
        s["repeat"]=s.get("repeat",0)+int(hit)
        store(stats,s)
    del g["points"],g["relations"]
    return dict(**g,**result,reused=reused,files=len(files),bytes=total,skipped=skipped,cacheHit=hit,queries=s.get("queries",0),repeat=s.get("repeat",0),ms=int((time.monotonic()-start)*1000))
try:print(json.dumps(main()))
except ValueError as e:print(json.dumps({"error":str(e)[:30]}))
`;
