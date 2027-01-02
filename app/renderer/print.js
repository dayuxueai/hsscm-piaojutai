/* 票搭子 v0.2 · 打印管家（渲染层）
   已入账票据按「空间 + 批次(月份)」拼成 A4 横向 2×2 拼版 PDF（真实票据、票面宽不缩、左上留粘贴位、票面下不印备注/角标，仅排版）。
   依赖：window.piaodazi（printBatches/printImpose/profileGet）。 */
(function () {
  "use strict";
  var H = window.piaodazi || null;
  if (!H || !H.printBatches) return;

  var st = {
    loaded: false,
    batches: [],      // 全部批次（两扇门）
    mine: [],         // v0.2.22：只算当前这扇门的批次
    space: (window.__PDZSpace === "company" ? "company" : "personal"),
    profile: null,
    sel: "",
    busy: false,
    msg: { kind: "", text: "" },
    last: null // 上一次拼版结果
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function yuan(cents) {
    var n = Number(cents) || 0, neg = n < 0, a = Math.abs(n);
    return (neg ? "-" : "") + Math.floor(a / 100) + "." + String(a % 100).padStart(2, "0");
  }
  function keyOf(b) { return b.space + "|" + b.month; }

  async function refresh() {
    try {
      var r = await H.printBatches();
      st.batches = (r && r.batches) || [];
      st.loaded = true;
    } catch (e) {
      st.batches = [];
      st.loaded = true;
    }
    // v0.2.22 分家：打印管家只管当前这扇门的批次
    st.mine = st.batches.filter(function (b) { return b.space === st.space; });
    if (!st.mine.some(function (b) { return keyOf(b) === st.sel; })) {
      st.sel = st.mine.length ? keyOf(st.mine[0]) : "";
    }
  }

  async function enter() {
    if (!st.profile) {
      try {
        var pr = await H.profileGet();
        if (pr && pr.ok && pr.profile) st.profile = pr.profile;
      } catch (e) {}
    }
    if (window.__PDZSpace === "personal" || window.__PDZSpace === "company") st.space = window.__PDZSpace;
    await refresh();
    render();
  }

  function setSpace(k) {
    if (k !== "personal" && k !== "company") return;
    if (st.space === k) return;
    st.space = k; st.sel = ""; st.last = null; st.msg = { kind: "", text: "" };
    refresh().then(render);
  }

  function curBatch() {
    var k = st.sel;
    for (var i = 0; i < st.mine.length; i++) if (keyOf(st.mine[i]) === k) return st.mine[i];
    return null;
  }

  function resultHtml() {
    var r = st.last;
    if (!r) return "";
    if (!r.ok) {
      var errs = (r.errors && r.errors.length ? r.errors : [r.error || "拼版失败"]);
      var h = '<p class="ibx-msg err">' + esc(errs.join("；")) + "</p>";
      if (r.skipped && r.skipped.length) {
        h += '<div class="ibx-meta">没拼进去的：' + r.skipped.map(function (s) { return esc(s.seq + " " + s.name + "（" + s.reason + "）"); }).join("；") + "</div>";
      }
      return h;
    }
    var h2 = '<p class="ibx-msg ok">已生成拼版：' + esc(r.path) + "<br>共 " + r.pages + " 页，贴上 " + r.placed.length + " 张" +
      (r.opened ? "" : "（已存盘，没自动打开）") +
      "<br>打印时：打印方式选「实际大小 / 100%」，页边距用默认不用改。</p>";
    h2 += '<div class="ibx-meta">' + r.placed.map(function (p) {
      return esc(p.seq + " " + p.purpose + " ¥" + p.amount + "（" + p.w_mm + "×" + p.h_mm + "mm，第 " + p.page + " 页第 " + p.cell + " 格）");
    }).join("　") + "</div>";
    if (r.skipped && r.skipped.length) {
      h2 += '<p class="ibx-msg err">有 ' + r.skipped.length + " 张没拼进去：" + r.skipped.map(function (s) {
        return esc(s.seq + " " + s.name + " —— " + s.reason);
      }).join("；") + "</p>";
    }
    if (r.warnings && r.warnings.length) {
      h2 += '<div class="ibx-meta">提示：' + r.warnings.map(esc).join("；") + "</div>";
    }
    return h2;
  }

  function render() {
    var el = $("wsPrint");
    if (!el) return;
    var h = "";
    var invW = (st.profile && st.profile.print && st.profile.print.invoice && st.profile.print.invoice.width_mm) || 115;
    h += '<div class="ibx-hd"><b>打印管家</b><span>A4 横向 · 2×2 拼版 · 票面 ' + invW + "mm 宽不缩 · 左上留粘贴位（纯留白）</span></div>";

    if (!st.profile) {
      h += '<p class="ibx-empty">先把配置向导走完（至少一个有统一社会信用代码的主体），才能拼版打印。</p>';
      el.innerHTML = '<div class="ibx">' + h + "</div>";
      return;
    }
    if (!st.loaded) {
      h += '<p class="ibx-empty">正在读已入账的票据…</p>';
      el.innerHTML = '<div class="ibx">' + h + "</div>";
      return;
    }
    if (!st.mine.length) {
      h += '<p class="ibx-empty">还没有已入账的票据。先在「票据箱」里把票确认入账（绿色过四道关会自动入账），再回来拼版打印。</p>';
      el.innerHTML = '<div class="ibx">' + h + "</div>";
      return;
    }

    var cur = curBatch();
    var opts = st.mine.map(function (b) {
      var k = keyOf(b);
      var label = b.spaceName + " · " + b.month + " · " + b.count + " 张 · ¥" + yuan(b.amount) + (b.missing ? "（" + b.missing + " 张缺原件）" : "");
      return '<option value="' + esc(k) + '"' + (k === st.sel ? " selected" : "") + ">" + esc(label) + "</option>";
    }).join("");

    h += '<div class="ibx-bar"><label class="prt-lb" for="prtBucket">选批次</label><select id="prtBucket" class="prt-sel">' + opts + "</select>" +
      '<button type="button" class="mini-btn prt-go" id="prtGo" data-act="prt-go"' + (st.busy ? " disabled" : "") + ">" + (st.busy ? "正在拼版…" : "生成拼版 PDF 并打开") + "</button></div>";

    if (cur) {
      h += '<div class="ibx-meta">这一批：' + esc(cur.spaceName) + " · " + esc(cur.month) + " · 已入账 " + cur.count + " 张、合计 ¥" + yuan(cur.amount) +
        "；能打印 " + cur.printable + " 张" + (cur.missing ? "，" + cur.missing + " 张缺原始文件会跳过" : "") + "。</div>";
      h += '<div class="ibx-meta">拼出来是：每页 4 格（每格版面 136×91mm，印出来约 126.8×84.8mm），票面锚每格右下、宽 ' + invW + "mm（印出约 " + (Math.round(invW * 0.9323 * 10) / 10) + "mm；放不进的票按比例缩并提示），左上角 12×15mm 留白当粘贴位（纸上不印），票面下方不印任何备注/角标（只排版、单纯打印）。</div>";
      h += '<div class="ibx-meta"><b>打印提醒</b>：WPS 等打印对话框里<b>「纸张方向」选「横向」</b>、「打印方式」选「实际大小 / 100%」；「页边距」保持<b>默认</b>不用改。版面已按这台打印机的实测可打印区补偿过（纸的右侧/下侧约 16.7mm 打不到、整页会被缩到 93.2%），四格仍沿纸中线 148.5 / 105mm 对称，沿虚线裁开四份等大。选「纵向」会被 WPS 转 90° 重排导致贴边；别选「适合纸张 / 缩小以适应」。</div>';
    }
    if (st.msg.text) h += '<p class="ibx-msg ' + esc(st.msg.kind) + '">' + esc(st.msg.text) + "</p>";
    h += resultHtml();
    el.innerHTML = '<div class="ibx">' + h + "</div>";
  }

  async function go() {
    if (st.busy) return;
    var cur = curBatch();
    if (!cur) { st.msg = { kind: "err", text: "先选一个批次" }; render(); return; }
    st.busy = true; st.msg = { kind: "", text: "" }; st.last = null; render();
    var r = null;
    try { r = await H.printImpose({ space: cur.space, month: cur.month }); } catch (e) { r = { ok: false, error: "拼版时出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    st.last = r || { ok: false, error: "拼版没有返回结果" };
    render();
  }

  function bind() {
    var el = $("wsPrint");
    if (!el || el.__pdzBound) return;
    el.__pdzBound = true;
    el.addEventListener("click", function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-act="prt-go"]') : null;
      if (!t) return;
      ev.preventDefault();
      go();
    });
    el.addEventListener("change", function (ev) {
      if (ev.target && ev.target.id === "prtBucket") {
        st.sel = ev.target.value;
        st.last = null; st.msg = { kind: "", text: "" };
        render();
      }
    });
  }

  window.PDZPrint = {
    enter: function () { bind(); return enter(); },
    setSpace: setSpace,
    // 票据箱有变动时由 inbox.js 调：重新读批次并重画（不动用户当前选中的批次）
    onInboxChanged: function () { return enter(); },
    refresh: refresh,
    _state: st
  };
})();
