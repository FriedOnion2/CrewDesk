// 手机审批：在局域网里开一个小网页，手机扫码就能批准审批、确认派活、急停。
import qrcode from "qrcode-generator";
import { useEffect, useMemo, useState } from "react";
import type { RemoteStatus } from "../../../../shared/types.js";
import { confirmDialog, hub } from "../../actions";
import { dispatch } from "../../store";
import { fmtHM } from "../../util";
import { Badge, Modal, Segmented } from "../common";
import { IRefresh } from "../icons";
import { CopyButton } from "../Markdown";

function QrCode({ text }: { text: string }) {
  const svg = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  }, [text]);
  return <div className="qr" role="img" aria-label="手机扫这个二维码" dangerouslySetInnerHTML={{ __html: svg }} />;
}

export function RemotePage({ onClose }: { onClose: () => void }) {
  const [st, setSt] = useState<RemoteStatus | null>(null);
  const [hours, setHours] = useState(8);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = () =>
      hub("getRemoteStatus")
        .then((s) => {
          if (!alive) return;
          setSt(s);
          dispatch({ type: "hub", u: { type: "remote", status: s } });
        })
        .catch(() => undefined);
    void load();
    // 到时间自动关时界面跟着变
    const t = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const run = async (f: () => Promise<RemoteStatus>) => {
    setBusy(true);
    try {
      const s = await f();
      setSt(s);
      dispatch({ type: "hub", u: { type: "remote", status: s } });
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };

  const turnOn = async () => {
    const ok = await confirmDialog({
      title: "打开手机审批？",
      message:
        "电脑会在局域网里开一个小网页。拿到链接的人能在手机上批准成员跑命令、联网等请求，也能确认派活和急停。只在你信任的 Wi-Fi 里用（家里、公司内网），别在咖啡馆、机场这种公共网络开。链接到时间自动失效，关掉或换链接后旧链接立刻失效。第一次打开时 Windows 可能会问要不要让应用通过防火墙，选「专用网络」。",
      okText: "打开",
      danger: true,
    });
    if (ok) await run(() => hub("setRemoteEnabled", true, hours));
  };

  const url = st?.urls[Math.min(pick, (st?.urls.length ?? 1) - 1)];
  const on = !!st?.enabled;

  return (
    <Modal
      title="手机审批"
      subtitle="手机和电脑连同一个 Wi-Fi，扫码就能批准成员的请求、确认派活、急停。合并代码和采纳结论要在电脑上看过再做。"
      onClose={onClose}
      footer={
        <>
          <span className="hint grow">{on ? `${fmtHM(st!.expiresAt)} 自动关闭` : "默认关闭"}</span>
          {on && (
            <button className="btn" disabled={busy} onClick={() => void run(() => hub("rotateRemoteLink"))} title="旧链接立刻失效，手机要重新扫码">
              <IRefresh size={14} />
              换链接
            </button>
          )}
          {on ? (
            <button className="btn danger-ghost" disabled={busy} onClick={() => void run(() => hub("setRemoteEnabled", false))}>
              关闭
            </button>
          ) : (
            <button className="btn primary" disabled={busy || !st} onClick={() => void turnOn()}>
              打开
            </button>
          )}
        </>
      }
    >
      {!st ? (
        <p className="mute">读取中…</p>
      ) : !on ? (
        <div className="remote-off">
          <div className="field">
            <span>开多久</span>
            <Segmented
              label="开多久"
              value={hours}
              onChange={setHours}
              options={[
                { value: 1, label: "1 小时" },
                { value: 4, label: "4 小时" },
                { value: 8, label: "8 小时" },
                { value: 24, label: "24 小时" },
              ]}
            />
          </div>
          <ul className="remote-points">
            <li>只接受局域网里的设备；链接里带随机令牌，猜错太多次会被锁 10 分钟。</li>
            <li>手机上能做：批准 / 拒绝审批，确认 / 撤回派活提议，急停某个群。每次操作在群里留一条「（手机）…」记录。</li>
            <li>是局域网里的普通 HTTP，不加密：同一个 Wi-Fi 里的人理论上能截到链接，所以只在信任的网络里开。</li>
            <li>网页每几秒刷新一次；手机锁屏或切到后台时不会提醒。</li>
          </ul>
        </div>
      ) : st.urls.length === 0 ? (
        <p className="inline-alert warn">已打开，但没找到这台电脑的局域网地址：确认电脑连着 Wi-Fi 或网线，然后关掉再打开。</p>
      ) : (
        <div className="remote-on">
          <QrCode text={url!} />
          <div className="remote-info">
            <Badge tone="ok" dot>
              已打开 · 端口 {st.port}
            </Badge>
            <p>用手机相机或微信扫码，在浏览器里打开。</p>
            {st.urls.length > 1 && (
              <label className="field">
                <span>这台电脑有多个网络地址，扫不开就换一个</span>
                <select value={pick} onChange={(e) => setPick(Number(e.target.value))}>
                  {st.urls.map((u, i) => (
                    <option key={u} value={i}>
                      {new URL(u).host}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="remote-url mono">{url}</div>
            <CopyButton text={url!} label="复制链接" />
            <p className="hint">手机上打不开：确认和电脑在同一个 Wi-Fi；Windows 防火墙要允许这个应用访问「专用网络」。</p>
          </div>
        </div>
      )}
    </Modal>
  );
}
