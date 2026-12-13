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
import { plural, tr } from "../../../../shared/i18n.js";

function QrCode({ text }: { text: string }) {
  const svg = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  }, [text]);
  return <div className="qr" role="img" aria-label={tr("手机扫这个二维码", "Scan this QR code with your phone")} dangerouslySetInnerHTML={{ __html: svg }} />;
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
      title: tr("打开手机审批？", "Turn on phone approvals?"),
      message: tr(
        "电脑会在局域网里开一个小网页。拿到链接的人能在手机上批准成员跑命令、联网等请求，也能确认派活和急停。只在你信任的 Wi-Fi 里用（家里、公司内网），别在咖啡馆、机场这种公共网络开。链接到时间自动失效，关掉或换链接后旧链接立刻失效。第一次打开时 Windows 可能会问要不要让应用通过防火墙，选「专用网络」。",
        "This computer will serve a small web page on your local network. Anyone with the link can approve members' requests (running commands, network access and so on) from a phone, and can also confirm assignments and emergency-stop. Only use it on Wi-Fi you trust (home, office network), never on public networks like cafés or airports. The link expires on schedule, and turning it off or changing the link invalidates the old one immediately. The first time, Windows may ask whether to let the app through the firewall; choose \"Private networks\".",
      ),
      okText: tr("打开", "Turn on"),
      danger: true,
    });
    if (ok) await run(() => hub("setRemoteEnabled", true, hours));
  };

  const url = st?.urls[Math.min(pick, (st?.urls.length ?? 1) - 1)];
  const on = !!st?.enabled;

  return (
    <Modal
      title={tr("手机审批", "Phone approvals")}
      subtitle={tr(
        "手机和电脑连同一个 Wi-Fi，扫码就能批准成员的请求、确认派活、急停。合并代码和采纳结论要在电脑上看过再做。",
        "With your phone and computer on the same Wi-Fi, scan the code to approve members' requests, confirm assignments and emergency-stop. Merging code and adopting conclusions still happen on the computer, after you've reviewed them.",
      )}
      onClose={onClose}
      footer={
        <>
          <span className="hint grow">{on ? tr(`${fmtHM(st!.expiresAt)} 自动关闭`, `Turns off at ${fmtHM(st!.expiresAt)}`) : tr("默认关闭", "Off by default")}</span>
          {on && (
            <button className="btn" disabled={busy} onClick={() => void run(() => hub("rotateRemoteLink"))} title={tr("旧链接立刻失效，手机要重新扫码", "The old link stops working right away; rescan on your phone")}>
              <IRefresh size={14} />
              {tr("换链接", "New link")}
            </button>
          )}
          {on ? (
            <button className="btn danger-ghost" disabled={busy} onClick={() => void run(() => hub("setRemoteEnabled", false))}>
              {tr("关闭", "Turn off")}
            </button>
          ) : (
            <button className="btn primary" disabled={busy || !st} onClick={() => void turnOn()}>
              {tr("打开", "Turn on")}
            </button>
          )}
        </>
      }
    >
      {!st ? (
        <p className="mute">{tr("读取中…", "Loading…")}</p>
      ) : !on ? (
        <div className="remote-off">
          <div className="field">
            <span>{tr("开多久", "Keep on for")}</span>
            <Segmented
              label={tr("开多久", "Keep on for")}
              value={hours}
              onChange={setHours}
              options={[
                { value: 1, label: tr("1 小时", plural(1, "hour")) },
                { value: 4, label: tr("4 小时", plural(4, "hour")) },
                { value: 8, label: tr("8 小时", plural(8, "hour")) },
                { value: 24, label: tr("24 小时", plural(24, "hour")) },
              ]}
            />
          </div>
          <ul className="remote-points">
            <li>{tr("只接受局域网里的设备；链接里带随机令牌，猜错太多次会被锁 10 分钟。", "Only devices on your local network can connect. The link carries a random token; too many wrong guesses lock it for 10 minutes.")}</li>
            <li>
              {tr(
                "手机上能做：批准 / 拒绝审批，确认 / 撤回派活提议，急停某个群。每次操作在群里留一条「（手机）…」记录。",
                "From the phone you can approve / deny requests, confirm / withdraw proposed assignments, and emergency-stop a group. Each action leaves a \"(phone) …\" note in the group.",
              )}
            </li>
            <li>
              {tr(
                "是局域网里的普通 HTTP，不加密：同一个 Wi-Fi 里的人理论上能截到链接，所以只在信任的网络里开。",
                "It's plain, unencrypted HTTP on your local network: anyone on the same Wi-Fi could in theory intercept the link, so only turn it on in networks you trust.",
              )}
            </li>
            <li>{tr("网页每几秒刷新一次；手机锁屏或切到后台时不会提醒。", "The page refreshes every few seconds; you won't get alerts while the phone is locked or the page is in the background.")}</li>
          </ul>
        </div>
      ) : st.urls.length === 0 ? (
        <p className="inline-alert warn">
          {tr(
            "已打开，但没找到这台电脑的局域网地址：确认电脑连着 Wi-Fi 或网线，然后关掉再打开。",
            "It's on, but no local network address was found for this computer. Make sure it's connected to Wi-Fi or Ethernet, then turn it off and on again.",
          )}
        </p>
      ) : (
        <div className="remote-on">
          <QrCode text={url!} />
          <div className="remote-info">
            <Badge tone="ok" dot>
              {tr(`已打开 · 端口 ${st.port}`, `On · port ${st.port}`)}
            </Badge>
            <p>{tr("用手机相机或微信扫码，在浏览器里打开。", "Scan with your phone's camera (or WeChat) and open it in the browser.")}</p>
            {st.urls.length > 1 && (
              <label className="field">
                <span>{tr("这台电脑有多个网络地址，扫不开就换一个", "This computer has several network addresses; if one doesn't open, try another")}</span>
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
            <CopyButton text={url!} label={tr("复制链接", "Copy link")} />
            <p className="hint">
              {tr(
                "手机上打不开：确认和电脑在同一个 Wi-Fi；Windows 防火墙要允许这个应用访问「专用网络」。",
                "Won't open on the phone? Make sure it's on the same Wi-Fi as the computer, and that Windows Firewall allows this app on \"Private networks\".",
              )}
            </p>
          </div>
        </div>
      )}
    </Modal>
  );
}
