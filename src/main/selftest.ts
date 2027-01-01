// 自检模式（只在设置了 AIWG_SELFTEST_OUT 时运行）：窗口加载后在界面里跑一段脚本，
// 经真的 IPC 调 Hub，截几张图，把结果写到那个目录，然后退出。用来在没人看着时验证整个应用。
// AIWG_SELFTEST_THEME=light|dark 指定界面主题（默认跟系统）。
// 不会唤醒任何真的 CLI：群里没有主持人，自检发的消息也不 @ 任何人。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {Background} from "../hub/background.js";
import {Store} from "../hub/store.js";
import { bundledBge } from "../hub/bge-worker.js";
import { localEmbedder } from "../hub/memory-search.js";
import { app, nativeTheme, BrowserWindow } from "electron";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runSelfTest(win: BrowserWindow, outDir: string, projectDir: string): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  win.webContents.setBackgroundThrottling(false);
  const theme = process.env.AIWG_SELFTEST_THEME;
  if (theme === "light" || theme === "dark") nativeTheme.themeSource = theme;
  const log: unknown[] = [];
  const shot = async (name: string) => {
    const img = await win.webContents.capturePage();
    writeFileSync(join(outDir, `${name}.png`), img.toPNG());
  };
  const js = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code, true) as Promise<T>;
  /** 按文字、title 或 aria-label 找可点的东西点一下 */
  const click = (t: string) =>
    js<boolean>(`(() => {
      const t = ${JSON.stringify(t)};
      const all = [...document.querySelectorAll('button, a, [role=button], [role=tab], li, div, span')];
      const hit = (e) => (e.getAttribute('aria-label') || '') === t || (e.getAttribute('title') || '') === t || e.textContent?.trim() === t;
      const el = all.find((e) => e.matches('button, a, [role=button], [role=tab]') && hit(e)) ?? all.find((e) => e.children.length === 0 && hit(e));
      el?.click();
      return !!el;
    })()`);
  const esc = () => js(`document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  try {
    await sleep(2500);
    await shot("1-start");
    if (process.env.AIWG_SELFTEST_BGE === "1") {
      const runtime = bundledBge(process.resourcesPath);
      if (!runtime) throw Error("Missing packaged BGE runtime");
      try {
        const embed = localEmbedder(undefined, undefined, undefined, runtime.infer)!;
        const vectors = await embed(["照片尺寸", "减小图片大小", "退款到账"]);
        const cos = (b: number[]) => {
          const a=vectors[0]!;
          return a.reduce((sum,x,i)=>sum+x*b[i]!,0) / (Math.hypot(...a)*Math.hypot(...b));
        };
        log.push({ step:"bge", ok:vectors.every(v=>v.length===1024) && cos(vectors[1]!)>cos(vectors[2]!) });
      } finally { runtime.close(); }
    }
    log.push({ step: "bridge", ok: await js<boolean>("typeof window.aiwg?.call === 'function'") });
    if (process.env.AIWG_SELFTEST_RELEASE === "1") {
      const version = await js<string>("window.aiwg.appVersion()");
      await js("document.querySelector('.version-btn')?.click()");
      for (let i = 0; i < 120 && !(await js<boolean>("!!document.querySelector('.modal-footer .primary, .modal-foot .primary, .modal .btn.primary')")); i++) await sleep(100);
      const versions = await js<string[]>("[...document.querySelectorAll('.version-row code')].map(n => n.textContent)");
      const status = await js<string>("document.querySelector('.version-status')?.textContent");
      log.push({ step: "release", versions, status, ok: versions[0] === "v" + version && /^v[0-9]+[.][0-9]+[.][0-9]+$/.test(versions[1] ?? "") });
      await shot("version");
      await esc();
      await sleep(200);
    }
    const providers = await js<{ id: string; models: unknown[]; maxConcurrent: number }[]>("window.aiwg.call('listProviders')");
    log.push({ step: "providers", providers: providers.map((p) => ({ id: p.id, models: p.models.length, maxConcurrent: p.maxConcurrent })) });

    log.push({ step: "openWizard", ok: await click("新建群") });
    await sleep(1000);
    await shot("2-wizard");
    await esc();
    await click("取消");
    await sleep(500);

    const group = await js<{ id: string }>(
      `window.aiwg.call('createGroup', ${JSON.stringify({
        name: "自检群",
        rootDir: projectDir,
        goal: "自检：确认界面和 Hub 连通",
        dispatchMode: "confirm",
        members: [
          { providerId: "claude", name: "Opus", model: "claude-opus-5-5", effort: "high", roleIds: ["architect"], roleExtra: "", permissionTier: "readonly" },
          { providerId: "codex", name: "Astra", model: "gpt-6.2-astra", effort: "medium", roleIds: ["implementer"], roleExtra: "", permissionTier: "exec", scopeGlobs: ["src/**"] },
          { providerId: "agy", name: "Neon", model: "gemini-4-neon", effort: "low", roleIds: ["reviewer"], roleExtra: "", permissionTier: "readonly" },
        ],
      })})`,
    );
    log.push({ step: "createGroup", id: group.id });
    await sleep(1500);
    await click("自检群");
    await sleep(1200);
    const snap0 = await js<{ topics: { id: string }[] }>(`window.aiwg.call('getSnapshot', ${JSON.stringify(group.id)})`);
    // 不 @ 人、群里也没有主持人：不会唤醒任何成员
    await js(`window.aiwg.call('sendMessage', ${JSON.stringify(group.id)}, ${JSON.stringify(snap0.topics[0]!.id)}, '大家好，这是界面自检。先不用回复，我看看排版。')`);
    await sleep(1200);
    // 附件走真实的 preload + IPC：字节要原样落到数据目录
    const att = await js<{ attachments?: { name: string; path: string; size: number }[] }>(
      `window.aiwg.call('sendMessage', ${JSON.stringify(group.id)}, ${JSON.stringify(snap0.topics[0]!.id)}, '附件自检', [{ name: '自检.txt', mime: 'text/plain', data: new TextEncoder().encode('附件内容 ok') }]).then((e) => e.payload)`,
    );
    const a0 = att.attachments?.[0];
    log.push({
      step: "attachment",
      name: a0?.name,
      size: a0?.size,
      onDisk: a0 ? existsSync(a0.path) && readFileSync(a0.path, "utf8") === "附件内容 ok" : false,
    });
    await sleep(800);
    await shot("3-group");
    const externalTable=process.env.AIWG_SELFTEST_TABLE;
    if(externalTable&&process.env.AIWG_TEST_FIGURE==="1"&&!process.env.AIWG_SELFTEST_PROJECT){
      if(!/\.[ct]sv$/i.test(externalTable))throw Error("CSV or TSV required");
      const name=/\.tsv$/i.test(externalTable)?"input.tsv":"input.csv";
      writeFileSync(join(projectDir,name),readFileSync(externalTable),{flag:"wx"});
      await js(`window.dispatchEvent(new CustomEvent("aiwg:preview-file",{detail:${JSON.stringify({groupId:group.id,path:name,title:name})}}))`);
      for(let n=0;n<100&&!await js("!!document.querySelector('[data-paper]')");n++)await sleep(100);
      await js("document.querySelector('[data-paper]').click()");
      await sleep(500);
      await js("(()=>{const s=document.querySelector('select[aria-label=\"FC comparison\"]');s.value='gt';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
      await sleep(150);
      await click("读取全表绘图");
      for(let n=0;n<150&&!await js("!!document.querySelector('.paper-canvas img')?.naturalWidth");n++)await sleep(100);
      await shot("real-figure");
      for(const ext of ["svg","pdf","png","cjs"]){
        await js(`document.querySelector('[data-export=${ext}]:enabled').click()`);
        for(let i=0;i<350&&!await js(`document.querySelector('.paper-figure [role=status]')?.textContent.startsWith('${ext.toUpperCase()}')`);i++)await sleep(100);
        if(!existsSync(join(outDir,"figure."+ext)))throw Error("Missing "+ext);
      }
      log.push({step:"table-replay",ok:true});
      await esc();await sleep(300);
    }else if(process.env.AIWG_TEST_FIGURE==="1"&&!process.env.AIWG_SELFTEST_PROJECT){
      const rows=["gene,log2FoldChange,padj","M,NA,NA","Z,2.8,0"];
      let seed=17;
      const rnd=()=>((seed=seed*16807%2147483647)/2147483647);
      for(let i=0;i<750;i++){
        const x=(rnd()+rnd()+rnd()-1.5)*2.6;
        rows.push(["test"+i,x,10**(-Math.abs(x)*rnd()*3)].join(","));
      }
      const showFile=async(name:string,body:string)=>{
        writeFileSync(join(projectDir,name),body,{flag:"wx"});
        await js(`window.dispatchEvent(new CustomEvent('aiwg:preview-file',{detail:${JSON.stringify({groupId:group.id,path:name,title:name})}}))`);
        await sleep(500);
      };
      await showFile("synthetic.csv",rows.join("\n"));
      await js("document.querySelector('[data-paper]')?.click()");
      await sleep(500);await click("读取全表绘图");await sleep(650);
      await shot("3-volcano");
      const seconds=Math.min(86400,Number(process.env.AIWG_SOAK_SECONDS??0));
      if(seconds>0){
        const start=Date.now(),stats:unknown[]=[];
        const baseline=BrowserWindow.getAllWindows().length;
        for(let round=0;Date.now()-start<seconds*1000;round++){
          await click("读取全表绘图");
          for(let n=0;n<100&&!await js("!!document.querySelector('[data-export=pdf]:enabled')");n++)await sleep(100);
          await js("document.querySelector('[data-export=pdf]').click()");
          for(let n=0;n<150&&!await js("!!document.querySelector('.paper-figure [role=status]')");n++)await sleep(100);
          if(!await js("!!document.querySelector('.paper-figure [role=status]')")||BrowserWindow.getAllWindows().length!==baseline)throw Error("PDF soak failed");
          await js(`window.aiwg.call("getSnapshot",${JSON.stringify(group.id)}).then(s=>s.topics.length)`);
          if(round%5===0){
            stats.push({round,elapsed:Date.now()-start,windows:baseline,heap:process.memoryUsage().heapUsed,rss:process.memoryUsage().rss,
              privateKB:app.getAppMetrics().reduce((n,p)=>n+(p.memory.privateBytes??0),0)});
            writeFileSync(join(outDir,"soak.json"),JSON.stringify(stats));
          }
          await sleep(1500);
        }
        log.push({step:"soak",ok:true,elapsed:Date.now()-start});
      }
      const second=rows.map(row=>row.replaceAll(",","\t"));
      second.push("B\t-1.25\t0.001");
      const b=join(projectDir,"second.tsv");
      writeFileSync(b,second.join("\n"),{flag:"wx"});
      await click("添加面板");await sleep(600);
      await click("核对图源");await sleep(500);
      log.push({step:"figure-check",ok:await js("document.querySelector('.figure-check')?.textContent.includes('一致 2')")});
      await shot("3-panels");
      writeFileSync(b,second.join("\n")+"\nextra\t1\t0.08");
      await js("document.querySelector('[data-export=svg]').click()");
      await sleep(650);
      log.push({step:"figure-stale",ok:!existsSync(join(outDir,"figure.svg"))&&await js("document.querySelector('.paper-figure [role=alert]')?.textContent.includes('已变化')")});
      writeFileSync(b,second.join("\n"));
      for(const ext of ["svg","pdf","png","cjs"]){
        const clicked=await js<boolean>(`(()=>{const btn=document.querySelector('[data-export=${ext}]:enabled');btn?.click();return !!btn})()`);
        const started=Date.now();
        let saved=false;
        while(clicked&&Date.now()-started<35000){
          await sleep(100);
          saved=await js<boolean>(`!!document.querySelector('.paper-figure [role=status]')?.textContent.startsWith('${ext.toUpperCase()}') && !!document.querySelector('[data-export=${ext}]:enabled')`);
          if(saved||await js("!!document.querySelector('.paper-figure [role=alert]')"))break;
        }
        log.push({step:"figure-"+ext,clicked,waitMs:Date.now()-started,ok:saved&&existsSync(join(outDir,"figure."+ext)),error:await js("document.querySelector('.paper-figure [role=alert]')?.textContent")});
      }
      await esc();await sleep(300);
      if(existsSync(join(outDir,"figure.svg"))){
        await showFile("diagram.html","<html><body>"+readFileSync(join(outDir,"figure.svg"),"utf8")+"</body></html>");
        await js("document.querySelector('[data-paper]')?.click()");await sleep(500);
        log.push({step:"diagram-inline",ok:await js("!!document.querySelector('.paper-canvas img')?.naturalWidth && !document.querySelector('.paper-figure select:not([aria-label])')")});
        await esc();await sleep(300);
      }
      if(process.env.AIWG_DIAGRAM_SAMPLE){
        await showFile("heatmap.html",readFileSync(process.env.AIWG_DIAGRAM_SAMPLE,"utf8"));
        await js("document.querySelector('[data-paper]')?.click()");await sleep(600);
        log.push({step:"diagram-design-sample",ok:await js("!!document.querySelector('.paper-canvas img')?.naturalWidth")});
        await shot("3-diagram");await esc();await sleep(300);
      }
      await showFile("blocked.svg",'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>throw 1</script></svg>');
      log.push({step:"diagram-blocked",ok:await js("!!document.querySelector('.paper-figure [role=alert]')")});
      await esc();await sleep(300);
    }
    await click("重要规则");
    await sleep(350);
    log.push({ step: "importantRules", ok: await js<boolean>(`!!document.querySelector('.rules-panel textarea:not(:disabled)') && !!document.querySelector('.rules-panel button.primary:disabled,.rules-panel button.danger:disabled')`) });
    await shot("3-important-rules");
    await esc();
    await sleep(250);

    await click("团队协作");
    await sleep(300);
    await js("document.querySelector('.team-panel input[type=checkbox]')?.click()");
    await sleep(300);
    log.push({ step: "teamRouting", ok: await js<boolean>("!!document.querySelector('.team-panel input[type=checkbox]')?.checked") });
    const policy = 'select[aria-label="切换接入时的会话策略"]';
    log.push({ step: "smartDefault", ok: await js<boolean>(`document.querySelector('${policy}')?.value === 'smart'`) });
    for (const value of ["isolated", "fresh", "smart"]) {
      await js(`(() => { const el = document.querySelector('${policy}'); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await sleep(150);
      log.push({ step: `policy-${value}`, ok: await js<boolean>(`window.aiwg.call('getSnapshot', ${JSON.stringify(group.id)}).then(s => s.group.sessionPolicy === '${value}')`) });
    }
    for(const enabled of [true,false]){
      await js("document.querySelector('[data-checkpoint-renewal]')?.click()");
      await sleep(250);
      log.push({step:"renewal-"+enabled,ok:await js<boolean>(`window.aiwg.call('getSnapshot', ${JSON.stringify(group.id)}).then(s=>s.group.checkpointRenewal===${enabled})`)});
    }
    if(process.env.AIWG_SELFTEST_PACK==="1"){
      const before=await js<boolean>("!!document.querySelector('.memory-engine')");
      await js("(document.querySelector('.memory-engine .primary') ?? document.querySelector('.memory-engine button'))?.click()");
      let state;
      for(let i=0;i<600;i++){
        await sleep(500);
        state=await js<{busy:boolean;engine:string;online:boolean;message:string}>(`window.aiwg.modelPack(${JSON.stringify(group.id)},'status')`);
        if(!state.busy)break;
      }
      log.push({step:"pack",ok:!!before && state?.online && state.engine==="pack",state});
      await sleep(900);
      await shot("3-model");
    }
    await click("团队记忆");
    await sleep(200);
    await js(`(() => {
      const priority = document.querySelector('select[aria-label="记忆优先级"]');
      priority.value = "P0";
      priority.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await sleep(150);
    const memoryForm = await js<boolean>(`(() => {
      const field = document.querySelector('textarea[aria-label="记忆正文"]');
      if (!field) return false;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, '自检约定：交付时附验证步骤。');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(150);
    await click("保存记忆");
    await sleep(300);
    const memorySaved = await js<boolean>("document.querySelector('.team-panel article')?.textContent.includes('附验证步骤') ?? false");
    log.push({ step: "teamMemory", ok: memoryForm && memorySaved });
    await sleep(900);
    await shot("3-team");
    const savedHome=process.env.CODEX_HOME;
    process.env.CODEX_HOME=join(outDir,"fixture");
    const fixture=join(process.env.CODEX_HOME,"skills","00-report");
    mkdirSync(fixture,{recursive:true});
    writeFileSync(join(fixture,"SKILL.md"),"---\nname: 00-report\ndescription: 核对报告的引用、版本记录和交付清单。\nversion: 1.0.0\n---\nReview the report.");
    await click("技能中心");
    for (let i=0;i<60 && !await js<boolean>("!!document.querySelector('.skills-list button')");i++) await sleep(100);
    const skillFound=await js<boolean>("!!document.querySelector('.skill-editor h3')");
    log.push({step:"skillCenter",ok:skillFound});
    if (skillFound) {
      await js("document.querySelector('.skill-editor .team-row button[aria-pressed]:nth-child(2)')?.click()");
      await js("const pick=document.querySelector('.skill-member select'); if(pick){pick.value='no';pick.dispatchEvent(new Event('change',{bubbles:true}))}");
      await sleep(150);
      await js("document.querySelector('.skill-save .primary')?.click()");
      await sleep(350);
      const saved=await js<boolean>("!!document.querySelector('.skill-save button:not(.primary)')");
      log.push({step:"skillAssignment",ok:saved});
      const pinned=await js<boolean>(`window.aiwg.call("getSnapshot",${JSON.stringify(group.id)}).then(s=>s.group.skillRules?.some(r=>r.name==="00-report" && r.roles.includes("architect") && r.exclude.length===1))`);
      log.push({step:"skillOverride",ok:!!pinned});
      await shot("3-skills");
      await js("document.querySelector('.skill-save button:not(.primary)')?.click()");
      await sleep(200);
      log.push({step:"skillRemoval",ok:await js<boolean>("!document.querySelector('.skill-save button:not(.primary)')")});
    }
    if(process.env.AIWG_TEST_REACH==="1"){
      await js("Array.from(document.querySelectorAll('.skills-list button')).find(e=>e.querySelector('strong')?.textContent==='agent-reach')?.click()");
      await sleep(180);
      await click("团队调研 →");
      await sleep(500);
      const ready=await js<boolean>("!!document.querySelector('.reach-panel form')");
      log.push({step:"researchOpen",ok:ready});
      if(ready){
        await js(`(()=>{const m=document.querySelector('.reach-panel select'); m.value='repo'; m.dispatchEvent(new Event('change',{bubbles:true}));
          const q=document.querySelector('.reach-panel input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(q,'quarto-dev/quarto-cli');
          q.dispatchEvent(new Event('input',{bubbles:true}));})()`);
        await sleep(200);
        await js("document.querySelector('.reach-panel form button').click()");
        for(let i=0;i<280&&!await js<boolean>("!!document.querySelector('.reach-url,.reach-panel [role=alert]')");i++)await sleep(100);
        const ok=await js<boolean>("document.querySelector('.reach-url')?.textContent==='https://github.com/quarto-dev/quarto-cli'");
        log.push({step:"researchPublic",ok});
        if(ok){
          await js("document.querySelector('.reach-panel form button').click()");
          await sleep(350);
          log.push({step:"researchReuse",ok:await js<boolean>("document.querySelector('.reach-status')?.textContent.includes('缓存命中')")});
        }
        await shot("3-research");
        if(process.env.AIWG_TEST_LITERATURE==="1"){
          for(const [mode,term,expected] of [["pubmed","26978244[uid]","Erratum in"],["epmc","EXT_ID:26978244 AND SRC:MED","PMC4792175"],["verify","26978244","两库 PMID"],["verify","10.1038/sdata.2016.18 | Incorrect title","输入题名不符"]] as const){
            await js(`(()=>{const m=document.querySelector('.reach-panel select');m.value='${mode}';m.dispatchEvent(new Event('change',{bubbles:true}));
              const q=document.querySelector('.reach-panel input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(q,${JSON.stringify(term)});
              q.dispatchEvent(new Event('input',{bubbles:true}));})()`);
            await sleep(180);
            await js("document.querySelector('.reach-panel form button').click()");
            await sleep(180);
            for(let i=0;i<260&&await js<boolean>("!!document.querySelector('.reach-panel [role=status]')");i++)await sleep(100);
            const body=await js<string>("document.querySelector('.reach-panel').innerText");
            log.push({step:"literature-"+expected,ok:body.includes(expected)&&body.includes("26978244")});
            if(term==="26978244")await shot("3-literature");
          }
        }
      }
    }
    if(savedHome===undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME=savedHome;
    if(process.env.AIWG_TEST_GRAPH==="1" && !process.env.AIWG_SELFTEST_PROJECT){
      writeFileSync(join(projectDir,"demo.R"),"clean_rows <- function(x) x\nrender_report <- function(x) clean_rows(x)\n",{flag:"wx"});
      writeFileSync(join(projectDir,"notes.md"),"# Report\n",{flag:"wx"});
      await click("知识图谱");
      await click("开启并建图");
      for(let i=0;i<180 && !await js<boolean>("!!document.querySelector('.graph-metrics')");i++)await sleep(100);
      log.push({step:"graphBuilt",ok:await js<boolean>("!!document.querySelector('.graph-metrics')")});
      await js(`(()=>{const q=document.querySelector('.project-graph input');if(!q)return;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(q,'in:clean_rows');
        q.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await sleep(150);
      await click("查关系");
      for(let i=0;i<80 && !await js<boolean>("!!document.querySelector('.graph-edge')");i++)await sleep(100);
      log.push({step:"graphCall",ok:await js<boolean>("Array.from(document.querySelectorAll('.graph-edge')).some(e=>e.textContent.includes('render_report')&&e.textContent.includes('demo.R:L2'))")});
      await shot("3-graph");
      await click("关闭并清除缓存");
      await sleep(500);
      log.push({step:"graphClear",ok:await js<boolean>("!!document.querySelector('.project-graph')&&!document.querySelector('.project-graph form')")});
    }
    await click("上下文");
    await sleep(300);
    log.push({ step: "teamContext", ok: await js<boolean>("document.querySelector('.team-panel article')?.textContent.includes('附验证步骤') ?? false") });
    await click("用量分析");
    await sleep(300);
    log.push({ step: "teamUsage", ok: await js<boolean>("!!document.querySelector('.team-table')") });
    await sleep(900);
    await js("document.querySelector('.feature-usage summary')?.click()");
    await sleep(250);
    log.push({step:"featureUsage",ok:await js<boolean>("!!document.querySelector('.feature-usage[open] [title=member_guide]') && document.querySelectorAll('.feature-usage tbody tr').length>=17 && !!document.querySelector('.feature-usage [title=read_context]')")});
    log.push({step:"budget",ok:await js<boolean>("!!document.querySelector('.resource-view input[type=number]') && !!document.querySelector('.resource-view details')")});
    await shot("3-usage");
    await esc();
    await sleep(300);

    // 通过真实 IPC 建一张未派出的上游任务，确认新任务表单能选前置和验收人。
    await js(`window.aiwg.call('createTask', ${JSON.stringify(group.id)}, {
      topicId: ${JSON.stringify(snap0.topics[0]!.id)}, title: '自检前置', ownerId: null, acceptance: '', scopeGlobs: []
    })`);
    await js("document.querySelectorAll('.rail-tabs button')[1]?.click()");
    await sleep(300);
    if(process.platform==="win32"){
      const store=new Store(":memory:");
      const bg=new Background(store,join(outDir,"job-selftest"),()=>{},()=>false);
      try{
        const id=bg.launch("test",outDir,{topicId:"test",title:"Probe",minutes:1,exe:join(process.env.SystemRoot!,"System32","cmd.exe"),args:["/D","/C","echo crew-background-ok"]});
        for(let i=0;i<80&&!bg.list("test")[0]?.ended;i++){await sleep(150);await bg.tick()}
        const row=bg.list("test")[0];
        log.push({step:"background",status:row?.status,code:row?.code,ok:row?.status==="success"&&bg.log("test",id).includes("crew-background-ok")&&await js<boolean>("!!document.querySelector('.background-jobs summary')")});
      }finally{bg.close();store.close()}
    }
    await js("document.querySelector('.task-progress button')?.click()");
    await sleep(150);
    log.push({ step: "taskProgress", ok: await js<boolean>("!!document.querySelector('.task-progress button[aria-pressed=true]') && document.querySelector('.task-progress progress')?.max === 1") });
    await click("新任务");
    await sleep(300);
    const form = await js<boolean>(`(() => {
      const owner = document.querySelector('.task-form select[aria-label="负责人"]');
      if (!owner) return false;
      owner.selectedIndex = 1;
      owner.dispatchEvent(new Event('change', {bubbles:true}));
      return true;
    })()`);
    await sleep(200);
    const ok = form && await js<boolean>(`(() => {
      const reviewer = document.querySelector('.task-form select[aria-label="独立验收人"]');
      const dep = document.querySelector('.task-deps input');
      if (!reviewer || reviewer.disabled || reviewer.options.length !== 3 || !dep) return false;
      reviewer.selectedIndex = 1;
      reviewer.dispatchEvent(new Event('change', {bubbles:true}));
      document.querySelector('.task-form summary').click();
      dep.click();
      return true;
    })()`);
    log.push({ step: "taskPlan", ok });
    log.push({ step: "memberProgress", ok: await js<boolean>("document.querySelector('.task-progress details')?.textContent.includes('成员进度') ?? false") });
    await sleep(300);
    await shot("3-task-plan");
    await js("document.querySelector('.rail-tabs button')?.click()");

    log.push({ step: "openDiscussionDialog", ok: await click("发起讨论") });
    await sleep(800);
    await shot("4-discussion-dialog");
    await esc();
    await click("取消");
    await sleep(500);

    log.push({ step: "openProviders", ok: await click("模型与接入") });
    await sleep(1200);
    await shot("5-providers");

    // 外观切换：点日间、夜间，看界面底色真的变了，选择也记下来了
    await click("自检群");
    await sleep(600);
    const bg = () => js<string>("getComputedStyle(document.querySelector('.chat') ?? document.body).backgroundColor");
    for (const [label, mode] of [["日间", "light"], ["夜间", "dark"]] as const) {
      const ok = await click(label);
      await sleep(700);
      await shot(`6-theme-${mode}`);
      log.push({ step: `theme-${mode}`, ok, themeSource: nativeTheme.themeSource, chatBg: await bg() });
    }
    const prefs = join(process.env.AIWG_HOME ?? "", "ui.json");
    log.push({ step: "themeSaved", saved: existsSync(prefs) ? readFileSync(prefs, "utf8").trim() : null });

    const snap = await js<{ discussions: unknown[]; topics: unknown[] }>(`window.aiwg.call('getSnapshot', ${JSON.stringify(group.id)})`);
    log.push({ step: "snapshotHasDiscussions", ok: Array.isArray(snap.discussions), topics: snap.topics.length });
    const errors = await js<string[]>("window.__aiwgErrors ?? []");
    log.push({ step: "rendererErrors", errors });
  } catch (e) {
    log.push({ step: "error", message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
  writeFileSync(join(outDir, "result.json"), JSON.stringify(log, null, 2));
}
