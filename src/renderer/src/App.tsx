import { useCallback, useEffect, useState } from "react";
import { init } from "./actions";
import { useApp } from "./store";
import { ChatView } from "./components/ChatView";
import { Avatar, ConfirmHost, Kbd, MOD_KEY, Skeleton, Toasts, UpdateNotices, VendorTag } from "./components/common";
import { CreateGroupWizard } from "./components/CreateGroupWizard";
import { StreamSkeleton } from "./components/EventStream";
import { IBranch, ICheck, IFolder, IMerge, IPlug, IPlus, IShield } from "./components/icons";
import { MemberPanel } from "./components/MemberPanel";
import { CardsPage } from "./components/pages/CardsPage";
import { ProvidersPage } from "./components/pages/ProvidersPage";
import { RemotePage } from "./components/pages/RemotePage";
import { RolesPage } from "./components/pages/RolesPage";
import { TeamPresetsPage } from "./components/pages/TeamPresetsPage";
import { QuickSwitcher } from "./components/QuickSwitcher";
import { Sidebar, type GlobalPage } from "./components/Sidebar";
import { DiffStat } from "./components/events/shared";
import { providerColor } from "./util";
import { getLang, tr } from "../../shared/i18n.js";

const RAIL_KEY = "aiwg.rail";

function useRail(): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    const v = localStorage.getItem(RAIL_KEY);
    return v === null ? window.innerWidth >= 1200 : v === "1";
  });
  const toggle = useCallback(() => {
    setOpen((o) => {
      localStorage.setItem(RAIL_KEY, o ? "0" : "1");
      return !o;
    });
  }, []);
  return [open, toggle];
}

export function App() {
  const ready = useApp((s) => s.ready);
  const snap = useApp((s) => s.snap);
  const activeGroupId = useApp((s) => s.activeGroupId);
  const hasGroups = useApp((s) => s.groups.length > 0);
  const [page, setPage] = useState<GlobalPage | null>(null);
  const [wizard, setWizard] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const [railOpen, toggleRail] = useRail();

  useEffect(() => {
    void init();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSwitcher((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const loading = !ready || (activeGroupId !== null && !snap);

  return (
    <div className="app">
      <Sidebar onNewGroup={() => setWizard(true)} onOpenPage={setPage} onSwitcher={() => setSwitcher(true)} />
      {snap ? (
        <>
          <ChatView snap={snap} railOpen={railOpen} onToggleRail={toggleRail} />
          {railOpen && <MemberPanel snap={snap} />}
        </>
      ) : loading ? (
        <ChatSkeleton />
      ) : hasGroups ? (
        <section className="chat">
          <div className="center-note">
            <p>{tr("从左边选一个群，或者新建一个。", "Pick a group on the left, or create one.")}</p>
            <button className="btn primary" onClick={() => setWizard(true)}>
              <IPlus size={14} />
              {tr("新建群", "New group")}
            </button>
          </div>
        </section>
      ) : (
        <Welcome onNew={() => setWizard(true)} onProviders={() => setPage("providers")} />
      )}
      {wizard && <CreateGroupWizard onClose={() => setWizard(false)} />}
      {page === "providers" && <ProvidersPage onClose={() => setPage(null)} />}
      {page === "remote" && <RemotePage onClose={() => setPage(null)} />}
      {page === "roles" && <RolesPage onClose={() => setPage(null)} />}
      {page === "cards" && <CardsPage onClose={() => setPage(null)} />}
      {page === "team-presets" && <TeamPresetsPage onClose={() => setPage(null)} />}
      {switcher && <QuickSwitcher onClose={() => setSwitcher(false)} />}
      <ConfirmHost />
      <Toasts />
      <UpdateNotices />
    </div>
  );
}

function ChatSkeleton() {
  return (
    <section className="chat" aria-busy="true" aria-label={tr("加载中", "Loading")}>
      <header className="chead">
        <div className="chead-title">
          <Skeleton w={180} h={16} />
          <Skeleton w={260} h={11} />
        </div>
      </header>
      <div className="tabs">
        <Skeleton w={64} h={14} />
        <Skeleton w={48} h={14} />
      </div>
      <div className="stream-wrap">
        <div className="stream">
          <div className="stream-col">
            <StreamSkeleton />
          </div>
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  {
    n: "1",
    t: tr("选项目目录", "Pick a project folder"),
    d: tr(
      "可以建成 git 仓库，成员各自在分支上改；也可以不用 git，成员直接改目录。",
      "Make it a git repo and each member works on its own branch, or skip git and members edit the folder directly.",
    ),
  },
  {
    n: "2",
    t: tr("拉几位 AI 进群", "Add a few AIs to the group"),
    d: tr(
      "本机的 Claude Code、Codex、Antigravity，或者导入的任意厂商 API 模型。每家可以开好几位，各用各的模型、角色和权限。",
      "Claude Code, Codex and Antigravity on this machine, or API models you import from any vendor. Add several of each, every one with its own model, role and permissions.",
    ),
  },
  {
    n: "3",
    t: tr("写下目标，@ 谁派活", "Write the goal, @ someone to assign"),
    d: tr(
      "不 @ 人就交给主持人分派。git 模式下改动以 diff 卡交给你，你点合并才进主分支。",
      "Without an @, the host assigns the work. In git mode, changes come to you as diff cards and only reach the main branch when you merge.",
    ),
  },
];

function Welcome({ onNew, onProviders }: { onNew: () => void; onProviders: () => void }) {
  return (
    <section className="chat welcome">
      <div className="welcome-inner">
        <div className="welcome-copy">
          <h1>
            {tr("把几位 AI 拉进一个群，", "Put a few AIs in one group,")}
            <br />
            {tr("你来当主编。", "and you're the editor-in-chief.")}
          </h1>
          <p className="welcome-lede">
            {tr(
              "本机的 Claude Code、Codex、Antigravity，和你导入的 DeepSeek、Kimi、通义、GLM 等 API 模型，在同一个群里分工、讨论、交付。你看得到每一家的过程和产出，随时插话、批准、合并或急停。",
              "Claude Code, Codex and Antigravity on this machine, plus API models you import such as DeepSeek, Kimi, Qwen and GLM, split the work, discuss and deliver in one group. You see every member's process and output, and can steer, approve, merge or emergency-stop at any time.",
            )}
          </p>
          <ol className="welcome-steps">
            {STEPS.map((s) => (
              <li key={s.n}>
                <span className="step-n">{s.n}</span>
                <div>
                  <b>{s.t}</b>
                  <p>{s.d}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="welcome-cta">
            <button className="btn primary lg" onClick={onNew}>
              <IPlus size={16} />
              {tr("新建第一个群", "Create your first group")}
            </button>
            <button className="btn lg ghost" onClick={onProviders}>
              <IPlug size={16} />
              {tr("接入 CLI 或导入 API 模型", "Connect a CLI or import an API model")}
            </button>
          </div>
          <p className="welcome-foot">
            {getLang() === "en" ? (
              <>
                Press <Kbd>{MOD_KEY}</Kbd> <Kbd>K</Kbd> anytime to jump to any group or topic.
              </>
            ) : (
              <>
                随时按 <Kbd>{MOD_KEY}</Kbd> <Kbd>K</Kbd> 跳到任意群或话题。
              </>
            )}
          </p>
        </div>
        <Specimen />
      </div>
    </section>
  );
}

/** 首页右侧的样张：用真的组件拼一段「群里大概长这样」 */
function Specimen() {
  return (
    <div className="specimen" aria-hidden="true">
      <div className="spec-bar">
        <span className="spec-title">{tr("待办 App 重构", "Todo app refactor")}</span>
        <span className="spec-path mono">
          <IFolder size={12} />
          ~/work/todo-app
        </span>
      </div>
      <div className="spec-body">
        <div className="spec-me">
          <div className="bubble">
            {getLang() === "en" ? (
              <>
                <span className="mention">@Neon</span> read through the repo and map the modules first; <span className="mention">@Astra</span> build the login page once the map is ready.
              </>
            ) : (
              <>
                <span className="mention">@Neon</span> 先通读仓库画模块地图，<span className="mention">@Astra</span> 等地图出来做登录页。
              </>
            )}
          </div>
        </div>
        <div className="spec-msg">
          <Avatar text="Ne" color={providerColor("agy", 0)} providerId="agy" />
          <div>
            <div className="head">
              <span className="name">Neon</span>
              <VendorTag providerId="agy" />
              <span className="model">gemini-4-neon</span>
            </div>
            <div className="act-mini">
              <ICheck size={12} /> {tr("过程 · 6 步", "Process · 6 steps")} <span className="act-tool">read_file<em>×3</em></span>
              <span className="act-tool">grep</span>
            </div>
            {getLang() === "en" ? (
              <p>
                auth and sync are coupled in <code className="md-code">store/index.ts</code>; I suggest splitting them first.
              </p>
            ) : (
              <p>
                auth 和 sync 耦合在 <code className="md-code">store/index.ts</code>，建议先拆开。
              </p>
            )}
          </div>
        </div>
        <div className="spec-msg">
          <Avatar text="As" color={providerColor("codex", 0)} providerId="codex" />
          <div className="grow">
            <div className="head">
              <span className="name">Astra</span>
              <VendorTag providerId="codex" />
              <span className="model">gpt-6.2-astra</span>
            </div>
            <div className="spec-card">
              <div className="spec-card-row">
                <b>{tr("实现登录表单", "Build the login form")}</b>
                <DiffStat add={13} del={4} />
              </div>
              <div className="spec-card-row sub">
                <span className="branch">
                  <IBranch size={12} />
                  <span className="mono">aiwg/astra</span>
                </span>
                <span className="spec-merge">
                  <IMerge size={12} />
                  {tr("合并", "Merge")}
                </span>
              </div>
            </div>
          </div>
        </div>
        <div className="spec-msg">
          <Avatar text="Op" color={providerColor("claude", 0)} providerId="claude" />
          <div className="grow">
            <div className="head">
              <span className="name">Opus</span>
              <VendorTag providerId="claude" />
              <span className="model">claude-opus</span>
            </div>
            <div className="spec-approve">
              <IShield size={12} /> {tr("请求批准：", "Requests approval: ")}
              <span className="mono">npm install zod</span>
              <span className="grow" />
              <span className="spec-btn">{tr("批准", "Approve")}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
