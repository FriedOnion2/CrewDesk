// 手机上打开的页面：单文件、不引外部资源。所有文字都用 textContent 填，不拼 HTML。
export const MOBILE_PAGE = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f6f7f9" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#16181c" media="(prefers-color-scheme: dark)">
<title>群匠 · 等你处理</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#1d2127;--ink2:#545c66;--ink3:#8a929c;--line:#e3e6ea;--accent:#3b6ef5;--ok:#1f9d55;--warn:#b7791f;--warnbg:#fdf6e7;--bad:#d64545;--badbg:#fdecec}
@media (prefers-color-scheme:dark){:root{--bg:#16181c;--card:#1f2228;--ink:#e8eaed;--ink2:#b3b9c2;--ink3:#7d848e;--line:#2e323a;--accent:#6b93ff;--ok:#3ec27a;--warn:#e0a640;--warnbg:#2d2617;--bad:#f07070;--badbg:#341d1f}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
header{position:sticky;top:0;z-index:2;background:var(--bg);padding:14px 16px 10px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:10px}
header h1{font-size:17px;margin:0;flex:1}
.count{min-width:22px;height:22px;border-radius:11px;background:var(--warn);color:#fff;font-size:12px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;padding:0 6px}
.state{font-size:12px;color:var(--ink3)}
.state.bad{color:var(--bad)}
main{padding:12px 12px 40px;max-width:640px;margin:0 auto}
.group{margin:14px 4px 8px;display:flex;align-items:center;gap:8px}
.group b{font-size:14px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tag{font-size:11px;padding:1px 6px;border-radius:4px;background:var(--badbg);color:var(--bad)}
.item{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:10px}
.meta{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--ink3)}
.kind{font-weight:600;color:var(--warn)}
.kind.task{color:var(--accent)}
.title{margin-top:6px;font-weight:600;word-break:break-all}
.detail{margin-top:4px;font-size:13px;color:var(--ink2);white-space:pre-wrap;word-break:break-all;max-height:8.5em;overflow:hidden}
.acts{display:flex;gap:8px;margin-top:12px}
button{font:inherit;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:10px 14px;min-height:44px;flex:1;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
button.danger{color:var(--bad);border-color:color-mix(in srgb,var(--bad) 40%,var(--line))}
button.stop{flex:none;min-height:32px;padding:4px 10px;font-size:13px;color:var(--bad)}
button:disabled{opacity:.5}
.empty{text-align:center;color:var(--ink3);padding:48px 16px;font-size:14px}
.note{font-size:12px;color:var(--ink3);text-align:center;margin-top:24px;line-height:1.7}
.toast{position:fixed;left:50%;bottom:calc(24px + env(safe-area-inset-bottom));transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:8px 14px;border-radius:20px;font-size:13px;opacity:0;transition:opacity .2s;pointer-events:none;max-width:90%}
.toast.on{opacity:.92}
</style>
</head>
<body>
<header><h1>等你处理</h1><span class="count" id="count" hidden></span><span class="state" id="state">连接中…</span></header>
<main id="main"></main>
<div class="toast" id="toast"></div>
<script>
(function () {
  var token = location.pathname.split("/").pop();
  var main = document.getElementById("main");
  var stateEl = document.getElementById("state");
  var countEl = document.getElementById("count");
  var toastEl = document.getElementById("toast");
  var busy = {};
  var dead = false;
  var KIND = { approval: "审批", task: "派活", diff: "合并", conclusion: "结论" };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function toast(t) {
    toastEl.textContent = t;
    toastEl.classList.add("on");
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { toastEl.classList.remove("on"); }, 2200);
  }
  function hm(ts) {
    var d = new Date(ts);
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }
  function api(path, body) {
    return fetch(path, {
      method: body ? "POST" : "GET",
      headers: body ? { Authorization: "Bearer " + token, "Content-Type": "application/json" } : { Authorization: "Bearer " + token },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) { var err = new Error(j.error || ("出错了（" + r.status + "）")); err.status = r.status; throw err; }
        return j;
      });
    });
  }
  function act(body, label) {
    var k = body.key || body.groupId;
    if (busy[k]) return;
    busy[k] = true;
    render.last && render(render.last);
    api("/api/act", body).then(function () { toast(label); return load(); })
      .catch(function (e) { toast(e.message); })
      .then(function () { delete busy[k]; render.last && render(render.last); });
  }
  function render(data) {
    render.last = data;
    main.textContent = "";
    var items = data.items.filter(function (x) { return x.kind === "approval" || x.kind === "task"; });
    var other = data.items.length - items.length;
    countEl.hidden = !items.length;
    countEl.textContent = String(items.length);
    var groups = data.groups.slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    groups.forEach(function (g) {
      var mine = items.filter(function (x) { return x.groupId === g.id; });
      if (!mine.length && !g.running) return;
      var head = el("div", "group");
      head.appendChild(el("b", null, g.name));
      if (g.frozen) head.appendChild(el("span", "tag", "已急停"));
      else {
        var stop = el("button", "stop", "急停");
        stop.disabled = !!busy[g.id];
        stop.onclick = function () {
          if (confirm("急停「" + g.name + "」？会打断所有成员、清空排队、拒绝待批的请求，并冻结这个群，之后要在电脑上解除。")) act({ groupId: g.id, action: "stop" }, "已急停");
        };
        head.appendChild(stop);
      }
      main.appendChild(head);
      mine.forEach(function (it) {
        var card = el("div", "item");
        var meta = el("div", "meta");
        meta.appendChild(el("span", "kind " + it.kind, KIND[it.kind] || it.kind));
        meta.appendChild(el("span", null, (it.memberName ? it.memberName + " · " : "") + "#" + it.topicName + " · " + hm(it.createdAt)));
        card.appendChild(meta);
        card.appendChild(el("div", "title", it.title));
        if (it.detail) card.appendChild(el("div", "detail", it.detail));
        var acts = el("div", "acts");
        var b = !!busy[it.key];
        if (it.kind === "approval") {
          var no = el("button", "danger", "拒绝"); no.disabled = b;
          no.onclick = function () { act({ key: it.key, action: "deny" }, "已拒绝"); };
          var yes = el("button", "primary", "批准"); yes.disabled = b;
          yes.onclick = function () { act({ key: it.key, action: "allow" }, "已批准"); };
          acts.appendChild(no); acts.appendChild(yes);
        } else {
          var rj = el("button", "danger", "不派"); rj.disabled = b;
          rj.onclick = function () { act({ key: it.key, action: "reject" }, "已撤回"); };
          var ok = el("button", "primary", "派出去"); ok.disabled = b;
          ok.onclick = function () { act({ key: it.key, action: "confirm" }, "已派出"); };
          acts.appendChild(rj); acts.appendChild(ok);
        }
        card.appendChild(acts);
        main.appendChild(card);
      });
    });
    if (!items.length) main.appendChild(el("div", "empty", "现在没有要你批的事"));
    var note = "这一页每几秒自动刷新；手机锁屏或切到后台时不会提醒。";
    if (other) note += "\n另有 " + other + " 件（合并改动、采纳结论）需要在电脑上看了再处理。";
    note += "\n链接 " + hm(data.expiresAt) + " 自动失效。";
    main.appendChild(el("div", "note", note));
  }
  function load() {
    if (dead) return Promise.resolve();
    return api("/api/inbox").then(function (d) {
      stateEl.textContent = "已连接";
      stateEl.className = "state";
      // 数据没变就不重画：整页重建会吞掉正好落在刷新瞬间的点按
      var sig = JSON.stringify(d);
      if (sig === load.sig) return;
      load.sig = sig;
      render(d);
    }).catch(function (e) {
      stateEl.textContent = e.status === 401 || e.status === 404 ? "链接已失效" : "连不上电脑";
      stateEl.className = "state bad";
      if (e.status === 401 || e.status === 404) {
        dead = true;
        main.textContent = "";
        main.appendChild(el("div", "empty", "链接已失效：在电脑上重新打开「手机审批」扫码。"));
      }
    });
  }
  load();
  setInterval(function () { if (!document.hidden) load(); }, 4000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
})();
</script>
</body>
</html>`;
