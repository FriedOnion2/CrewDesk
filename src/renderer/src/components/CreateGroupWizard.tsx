import { useEffect, useRef, useState } from "react";
import type { DirectoryInfo, DispatchMode, MemberDraft } from "../../../shared/types.js";
import { DISPATCH_LABEL, PERMISSION_LABEL } from "../../../shared/types.js";
import { plural, tr } from "../../../shared/i18n.js";
import { hub, selectGroup } from "../actions";
import { bridge } from "../bridge";
import { dispatch, useApp } from "../store";
import { cx, initials, providerColor, providerFamily, providerLabel, providerOptionLabel, roleName, providerUsable as usable } from "../util";
import { Avatar, Modal, VendorGlyph } from "./common";
import { ICheck, IChevronRight, IFolder, IPlus } from "./icons";
import { DraftFields, draftFromCard, draftProblem, newDraft } from "./DraftFields";
import { draftsFromPreset } from "../../../shared/team-presets.js";
import { availableTeamPresets } from "../teamPresets";

const STEPS = [tr("选项目", "Project"), tr("拉人", "Members"), tr("写目标", "Goal"), tr("开工", "Start")];

const DISPATCH_HINT: Record<DispatchMode, string> = {
  manual: tr("只有你 @ 谁，谁才干活。最可控。", "Members work only when you @mention them. Most control."),
  confirm: tr("主持人拆任务、提议派给谁，你点确认才派。", "The host breaks down tasks and proposes owners; nothing is assigned until you confirm."),
  auto: tr("主持人直接拆任务派活，你随时可以改。", "The host breaks down and assigns tasks directly; you can change them anytime."),
};

/** 项目目录下面那一块：目录在不在、是不是 git；不是仓库时选建不建仓库、要不要把现有文件做成初始提交 */
function DirStatus({
  info,
  useGit,
  onUseGit,
  commit,
  onCommit,
}: {
  info: DirectoryInfo;
  useGit: boolean;
  onUseGit: (v: boolean) => void;
  commit: boolean;
  onCommit: (v: boolean) => void;
}) {
  if (info.isGit) {
    return info.uncommitted > 0 ? (
      <div className="dir-status mute">
        {tr(
          `有 ${info.uncommitted} 个没提交的改动：只读成员看不到，写代码成员的分支也不包含它们`,
          `${plural(info.uncommitted, "uncommitted change")}: read-only members can't see them, and writer members' branches won't include them`,
        )}
      </div>
    ) : (
      <div className="dir-status ok">
        <ICheck size={14} />
        {tr("是 git 仓库，没有未提交的改动", "Git repository with no uncommitted changes")}
      </div>
    );
  }
  const where = !info.exists
    ? tr("目录不存在，会新建。", "The folder doesn't exist and will be created.")
    : info.fileCount === 0
      ? tr("空目录。", "Empty folder.")
      : tr(
          `目录里有 ${info.fileCount >= 1000 ? "1000+" : info.fileCount} 个文件，还不是 git 仓库。`,
          `The folder has ${info.fileCount >= 1000 ? "1000+ files" : plural(info.fileCount, "file")} and isn't a git repository yet.`,
        );
  return (
    <div className="repo-choice">
      <div className="repo-where">{where}</div>
      <div className="repo-opts" role="radiogroup" aria-label={tr("建不建 git 仓库", "Create a git repository?")}>
        <button
          role="radio"
          aria-checked={useGit}
          className={cx("repo-opt", useGit && "on")}
          disabled={!info.gitAvailable}
          onClick={() => onUseGit(true)}
          title={info.gitAvailable ? undefined : tr("这台电脑上找不到 git", "git isn't installed on this computer")}
        >
          <span className="repo-opt-title">{tr("建 git 仓库", "Create a git repository")}{info.gitAvailable && <em>{tr("推荐", "Recommended")}</em>}</span>
          <span className="repo-opt-desc">
            {info.gitAvailable
              ? tr("写代码的成员各自在分支上改，交 diff 卡，你点合并才进项目；不满意可以不合并。", "Writer members each work on their own branch and submit diff cards. Changes enter the project only when you merge, so you can skip anything you don't like.")
              : tr("这台电脑上找不到 git，装上后重启应用才能选。", "git isn't installed on this computer. Install it and restart the app to use this option.")}
          </span>
        </button>
        <button role="radio" aria-checked={!useGit} className={cx("repo-opt", !useGit && "on")} onClick={() => onUseGit(false)}>
          <span className="repo-opt-title">{tr("不建仓库", "No repository")}</span>
          <span className="repo-opt-desc">{tr("成员直接在这个目录里改文件，每轮结束列出改了哪些。没有合并这一步，改动没法一键撤回。", "Members edit files in this folder directly, and each turn ends with a list of what changed. There's no merge step, so changes can't be undone in one click.")}</span>
        </button>
      </div>
      {useGit && info.exists && info.fileCount > 0 && (
        <label className="check">
          <input type="checkbox" checked={commit} onChange={(e) => onCommit(e.target.checked)} />
          {tr("把现有的文件做成初始提交（推荐：只读成员才看得到它们）", "Commit existing files as the initial commit (recommended, so read-only members can see them)")}
        </label>
      )}
      {useGit && info.exists && info.fileCount > 0 && !commit && <div className="mute">{tr("不提交的话，只读成员看到的是空目录", "Without a commit, read-only members see an empty folder")}</div>}
    </div>
  );
}

export function CreateGroupWizard({ onClose }: { onClose: () => void }) {
  const teamPresets = availableTeamPresets();
  const providers = useApp((s) => s.providers);
  const roles = useApp((s) => s.roles);
  const cards = useApp((s) => s.cards);
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [rootDir, setRootDir] = useState("");
  const [drafts, setDrafts] = useState<MemberDraft[]>([]);
  /** 当前展开编辑的草稿 */
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [goal, setGoal] = useState("");
  const [mode, setMode] = useState<DispatchMode>("confirm");
  const [hostIdx, setHostIdx] = useState<number | null>(null);
  /** 套用过的团队预设带来的 token 上限 */
  const [freshTokens, setFreshTokens] = useState<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** 选的目录的情况（对应 dirInfo.dir；目录变了还没查完时不显示） */
  const [dirInfo, setDirInfo] = useState<{ dir: string; info: DirectoryInfo } | null>(null);
  const [commitExisting, setCommitExisting] = useState(true);
  const [useGitPick, setUseGit] = useState(true);
  /** 用「选择…」挑的目录立刻查，手打的等停手 400ms 再查 */
  const inspectNow = useRef(false);

  useEffect(() => {
    const dir = rootDir.trim();
    if (!dir) {
      setDirInfo(null);
      return;
    }
    let cancelled = false;
    const delay = inspectNow.current ? 0 : 400;
    inspectNow.current = false;
    const timer = window.setTimeout(() => {
      // 边打边查，失败不弹 toast，只是不显示提示
      bridge
        .call("inspectDirectory", dir)
        .then((info) => {
          if (!cancelled) setDirInfo({ dir, info });
        })
        .catch(() => {
          if (!cancelled) setDirInfo(null);
        });
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [rootDir]);

  const info = dirInfo && dirInfo.dir === rootDir.trim() ? dirInfo.info : null;
  // 没装 git 时只能不建仓库；目录本来就是仓库时照常用 git
  const useGit = info === null ? useGitPick : info.isGit || (info.gitAvailable && useGitPick);
  const askCommit = info !== null && useGit && info.exists && !info.isGit && info.fileCount > 0;

  const namesExcept = (i: number) => drafts.filter((_, j) => j !== i).map((d) => d.name.trim());
  const problems = drafts.map((d, i) => draftProblem(d, namesExcept(i)));
  const firstProblem = problems.findIndex((p) => p !== null);

  const stepError =
    step === 0
      ? !name.trim()
        ? tr("请填写群名", "Enter a group name")
        : !rootDir.trim()
          ? tr("请选择或填写项目目录", "Choose or enter a project folder")
          : null
      : step === 1
        ? drafts.length === 0
          ? tr("至少拉一个成员", "Add at least one member")
          : firstProblem >= 0
            ? tr(
                `${drafts[firstProblem]?.name || `第 ${firstProblem + 1} 个成员`}：${problems[firstProblem]}`,
                `${drafts[firstProblem]?.name || `Member ${firstProblem + 1}`}: ${problems[firstProblem]}`,
              )
            : null
        : null;

  const addDraft = (d: MemberDraft) => {
    setDrafts((list) => [...list, d]);
    setOpenIdx(drafts.length);
  };
  const addPreset = (id: string) => {
    const preset = teamPresets.find((p) => p.id === id);
    if (!preset) return;
    if (preset.autoFreshTokens) setFreshTokens(preset.autoFreshTokens);
    setDrafts((list) => [...list, ...draftsFromPreset(preset, list.map((d) => d.name.trim()))]);
    setOpenIdx(null);
  };
  const removeDraft = (i: number) => {
    setDrafts((list) => list.filter((_, j) => j !== i));
    setOpenIdx(null);
    setHostIdx((h) => (h === null || h === i ? null : h > i ? h - 1 : h));
  };
  const pickDir = async () => {
    try {
      const dir = await hub("pickDirectory");
      if (dir) {
        inspectNow.current = true;
        setRootDir(dir);
        if (!name.trim()) setName(dir.split(/[\\/]/).filter(Boolean).pop() ?? "");
      }
    } catch {
      /* 已弹 toast */
    }
  };
  const create = async () => {
    setBusy(true);
    try {
      const g = await hub("createGroup", {
        name: name.trim(),
        rootDir: rootDir.trim(),
        goal: goal.trim(),
        dispatchMode: mode,
        members: drafts.map((d) => ({ ...d, name: d.name.trim() })),
        hostIndex: hostIdx ?? undefined,
        autoFreshTokens: drafts.length ? freshTokens : undefined,
        // 只在「不是 git、但有文件」时才有意义；其他情况不传，由 Hub 按默认处理
        commitExisting: askCommit ? commitExisting : undefined,
        useGit,
      });
      dispatch({ type: "hub", u: { type: "group", group: g } });
      onClose();
      await selectGroup(g.id);
    } catch {
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      className="wizard"
      title={tr("新建群", "New group")}
      onClose={onClose}
      footer={
        <>
          {stepError && <span className="foot-err">{stepError}</span>}
          {step > 0 && (
            <button className="btn" onClick={() => setStep((s) => s - 1)}>
              {tr("上一步", "Back")}
            </button>
          )}
          {step < STEPS.length - 1 ? (
            <button
              className="btn primary"
              disabled={stepError !== null}
              onClick={() => {
                if (step === 2 && hostIdx === null) {
                  const h = drafts.findIndex((d) => d.roleIds.includes("host"));
                  if (h >= 0) setHostIdx(h);
                }
                setStep((s) => s + 1);
              }}
            >
              {tr("下一步", "Next")}
            </button>
          ) : (
            <button className="btn primary" disabled={busy} onClick={() => void create()}>
              {busy ? tr("创建中…", "Creating…") : tr("建群开工", "Create group and start")}
            </button>
          )}
        </>
      }
    >
      <ol className="steps-bar">
        {STEPS.map((s, i) => (
          <li key={s} className={cx(i === step && "on", i < step && "done")}>
            <span>{i + 1}</span>
            {s}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <div className="wiz-step">
          <label className="field">
            <span>{tr("群名（= 项目名）", "Group name (= project name)")}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("如 待办 App 重构", "e.g. To-do app refactor")} />
          </label>
          <div className="field">
            <span>{tr("项目目录", "Project folder")}</span>
            <div className="row-gap">
              <input className="mono grow" value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder="D:\work\my-project" />
              <button className="btn" onClick={() => void pickDir()}>
                <IFolder size={14} />
                {tr("选择…", "Choose…")}
              </button>
            </div>
            {info && <DirStatus info={info} useGit={useGit} onUseGit={setUseGit} commit={commitExisting} onCommit={setCommitExisting} />}
            <em className="hint">{tr("一个目录同一时间只能属于一个进行中的群；想分开讨论就在群里开话题。", "A folder can belong to only one active group at a time. To split discussions, open topics in the group.")}</em>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="wiz-step">
          <div className="add-row">
            {providers.map((p) => (
              <button
                key={p.id}
                className="btn sm add-vendor"
                disabled={!usable(p)}
                title={
                  usable(p)
                    ? undefined
                    : tr(`${p.label} 不可用：${p.discoveryError ?? "没有可用的模型"}`, `${p.label} unavailable: ${p.discoveryError ?? "no models available"}`)
                }
                onClick={() => addDraft(newDraft(p, roles, drafts.map((d) => d.name.trim())))}
              >
                <VendorGlyph family={providerFamily(p.id)} />
                {providerOptionLabel(p)}
                <IPlus size={14} />
              </button>
            ))}
            {cards.length > 0 && (
              <select
                className="card-pick"
                value=""
                onChange={(e) => {
                  const c = cards.find((x) => x.id === e.target.value);
                  if (c) addDraft(draftFromCard(c, drafts.map((d) => d.name.trim())));
                }}
              >
                <option value="">{tr("从名片夹拉人…", "Add from member cards…")}</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {providerLabel(providers, c.providerId)} · {c.model}
                  </option>
                ))}
              </select>
            )}
            <select
              className="card-pick"
              value=""
              title={tr("一次拉进一整套配好角色的成员，拉进来后还能逐个改", "Add a whole team with roles already set; you can still edit each member")}
              onChange={(e) => addPreset(e.target.value)}
            >
              <option value="">{tr("套用团队预设…", "Use a team preset…")}</option>
              {teamPresets.map((p) => (
                <option key={p.id} value={p.id} title={p.description}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          {!providers.some(usable) && (
            <p className="mute">
              {tr(
                "还没有能用的成员来源：装好 Claude Code、Codex 或 Antigravity 后到「模型与接入」里刷新，或者在那里导入任意厂商的 API 模型。",
                "No member source available yet. Install Claude Code, Codex or Antigravity and refresh in “Models & providers”, or import an API model from any vendor there.",
              )}
            </p>
          )}
          {drafts.length === 0 && providers.some(usable) && (
            <p className="mute">
              {tr(
                "每家都可以开任意多个成员，各用各的模型、强度、角色和权限。拉进来的都是新实例、新会话。",
                "Add as many members per vendor as you like, each with its own model, effort, roles and permissions. Each one is a new instance with a fresh session.",
              )}
            </p>
          )}
          <div className="draft-list">
            {drafts.map((d, i) => {
              const sameBefore = drafts.slice(0, i).filter((x) => x.providerId === d.providerId).length;
              const open = openIdx === i;
              return (
                <div key={i} className={cx("draft-card", open && "open", problems[i] && "bad")}>
                  <div className="draft-head" onClick={() => setOpenIdx(open ? null : i)}>
                    <Avatar text={initials(d.name || "?")} color={providerColor(d.providerId, sameBefore)} size={28} providerId={d.providerId} />
                    <b>{d.name || tr("（未命名）", "(unnamed)")}</b>
                    <small>
                      {providerLabel(providers, d.providerId)} · {d.model} · {d.effort} · {roleName(roles, d.roleIds, d.roleExtra)} · {PERMISSION_LABEL[d.permissionTier]}
                    </small>
                    {problems[i] && <span className="badge bad">{problems[i]}</span>}
                    <span className="grow" />
                    <button
                      className="btn xs danger-ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeDraft(i);
                      }}
                    >
                      {tr("删除", "Remove")}
                    </button>
                    <span className={cx("caret", open && "open")}>
                      <IChevronRight size={14} />
                    </span>
                  </div>
                  {open && (
                    <DraftFields draft={d} takenNames={namesExcept(i)} onChange={(nd) => setDrafts((list) => list.map((x, j) => (j === i ? nd : x)))} showScope />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="wiz-step">
          <label className="field">
            <span>{tr("项目目标", "Project goal")}</span>
            <textarea
              rows={6}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder={tr("一两句话写清这个项目要做成什么。Hub 会据此生成初版 SPEC.md 并置顶。", "In a sentence or two, say what this project should achieve. The Hub uses it to draft the first SPEC.md and pins it.")}
            />
          </label>
        </div>
      )}

      {step === 3 && (
        <div className="wiz-step">
          <div className="field">
            <span>{tr("派活方式（随时可以切换）", "Dispatch mode (change anytime)")}</span>
            <div className="radio-list">
              {(Object.keys(DISPATCH_LABEL) as DispatchMode[]).map((k) => (
                <label key={k} className={cx("radio-card", mode === k && "on")}>
                  <input type="radio" name="dispatch" checked={mode === k} onChange={() => setMode(k)} />
                  <b>{DISPATCH_LABEL[k]}</b>
                  <small>{DISPATCH_HINT[k]}</small>
                </label>
              ))}
            </div>
          </div>
          <label className="field">
            <span>{tr("主持人", "Host")}</span>
            <select value={hostIdx ?? ""} onChange={(e) => setHostIdx(e.target.value === "" ? null : Number(e.target.value))}>
              <option value="">{tr("不设主持人", "No host")}</option>
              {drafts.map((d, i) => (
                <option key={i} value={i}>
                  {tr(`${d.name}（${roleName(roles, d.roleIds, d.roleExtra)}）`, `${d.name} (${roleName(roles, d.roleIds, d.roleExtra)})`)}
                </option>
              ))}
            </select>
            {mode !== "manual" && hostIdx === null && <em className="field-err">{tr(`「${DISPATCH_LABEL[mode]}」需要一位主持人`, `“${DISPATCH_LABEL[mode]}” needs a host`)}</em>}
          </label>
          <div className="summary">
            <b>{name}</b> · <span className="mono">{rootDir}</span> · {tr(`${drafts.length} 位成员`, plural(drafts.length, "member"))}
          </div>
        </div>
      )}
    </Modal>
  );
}
