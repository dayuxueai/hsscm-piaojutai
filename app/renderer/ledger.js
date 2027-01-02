/* 票搭子 v0.2 · 账本（渲染层）
   已入账票据的台账：按空间分开看（不混两本账），批次内序号 ①.. 与明细表同号（打印拼版不印任何序号/备注）；
   可导出《费用明细表》xlsx。依赖：window.piaodazi（ledgerList / ledgerExport / profileGet）。 */
(function () {
  "use strict";
  var H = window.piaodazi || null;
  if (!H || !H.ledgerList) return;

  var SPACES = ["personal", "company"];
  var st = {
    profile: null,
    space: "",
    month: "all",
    data: null,
    msg: { kind: "", text: "" },
    busy: false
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
  function spaceName(k) { return k === "company" ? "一人公司" : "个人报销"; }

  function enabledSpaces() {
    var sp = (st.profile && st.profile.spaces) || {};
    var out = SPACES.filter(function (k) { return sp[k] && sp[k].enabled; });
    return out;
  }

  function pickSpace() {
    var en = enabledSpaces();
    if (!en.length) return SPACES[0];
    if (st.space && en.indexOf(st.space) >= 0) return st.space;
    // 优先选有已入账票据的那扇门
    var counts = {};
    var arr = ((st.data && st.data.spaces) || []);
    arr.forEach(function (s) { counts[s.space] = s.count; });
    for (var i = 0; i < en.length; i++) if (counts[en[i]] > 0) return en[i];
    return en[0];
  }

  async function load() {
    var r = null;
    try { r = await H.ledgerList({ space: st.space, month: st.month }); } catch (e) { r = { ok: false, error: "读账本出错：" + ((e && e.message) || e) }; }
    if (r && r.ok === false) {
      st.data = { ok: false, rows: [], summary: null, months: [], spaces: [], errors: r.errors || [], error: r.error || "" };
      return;
    }
    st.data = r || { ok: false, rows: [], summary: null, months: [], spaces: [] };
    // 当前月份不在下拉里了（换空间/没这批票）→ 回到全部
    if (st.month !== "all" && !(st.data.months || []).some(function (m) { return m.month === st.month; })) {
      st.month = "all";
      return load();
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
    if (!st.space) st.space = pickSpace();
    // 先按当前空间取一遍（也可能只拿到计数），再定空间
    await load();
    var ns = pickSpace();
    if (ns !== st.space) { st.space = ns; await load(); }
    render();
  }

  function tableHtml(rows) {
    var h = '<div class="led-tbl-wrap"><table class="led-tbl"><thead><tr>' +
      '<th style="width:42px">序号</th><th style="width:92px">开票日期</th><th style="width:76px">票种</th>' +
      '<th style="width:104px">用途</th><th>备注</th><th style="width:96px;text-align:right">价税合计</th>' +
      '<th style="width:88px">报销期间</th></tr></thead><tbody>';
    var lastBatch = null;
    rows.forEach(function (r) {
      if (r.batch !== lastBatch) {
        lastBatch = r.batch;
        var cnt = 0, amt = 0;
        rows.forEach(function (x) { if (x.batch === r.batch) { cnt++; amt += Number(x.amount_total) || 0; } });
        h += '<tr class="led-grp"><td colspan="7">批次 ' + esc(r.batch === "未定" ? "未定（开票日期没填）" : r.batch) + " · " + cnt + " 张 · ¥" + yuan(amt) + "</td></tr>";
      }
      var tags = "";
      if (r.book_mode && r.book_mode.indexOf("黄") === 0) tags += '<span class="tag" title="' + esc("黄票确认入账：" + (r.override_note || "")) + '">黄·确认</span>';
      if (!r.has_file) tags += '<span class="tag tag-gray">缺原件</span>';
      h += "<tr>" +
        '<td class="seq">' + esc(r.seq) + "</td>" +
        '<td class="muted">' + esc(r.invoice_date || "—") + "</td>" +
        "<td>" + esc(r.ticket_type || "—") + "</td>" +
        "<td>" + esc(r.purpose || "—") + tags + "</td>" +
        '<td class="muted">' + esc(r.note || "—") + "</td>" +
        '<td class="num">¥' + yuan(r.amount_total) + "</td>" +
        '<td class="muted" title="' + esc(r.reimb_batch ? "报销批次 " + r.reimb_batch + " · 报销单号 " + r.reimb_no : "还没登记报销") + '">' + esc(r.reimb_period || "—") + "</td>" +
        "</tr>";
    });
    h += "</tbody></table></div>";
    return h;
  }

  function render() {
    var el = $("wsLedger");
    if (!el) return;
    var h = '<div class="ibx-hd"><b>账目</b><span>公司自己的账：已入账票据台账 · 批次内序号与明细表同号 · 月度报表从这里进</span></div>';

    if (!st.profile) {
      h += '<p class="ibx-empty">先把配置向导走完（至少要有一个主体），账本才知道按哪个主体归账。</p>';
      el.innerHTML = '<div class="ibx">' + h + "</div>";
      return;
    }
    var en = enabledSpaces();
    var counts = {};
    ((st.data && st.data.spaces) || []).forEach(function (s) { counts[s.space] = s; });

    // 空间切换（只显示已启用的门；没启用的门给灰的说明）
    var seg = '<div class="led-seg">';
    SPACES.forEach(function (k) {
      var on = k === st.space;
      var dis = en.indexOf(k) < 0;
      var c = counts[k];
      seg += '<button type="button" data-act="led-space" data-space="' + k + '"' + (on ? ' class="on"' : "") + (dis ? " disabled" : "") + ' title="' + (dis ? "这个空间在配置里没启用" : "") + '">' +
        esc(spaceName(k)) + (c ? "（" + c.count + "）" : "") + "</button>";
    });
    seg += "</div>";

    var months = (st.data && st.data.months) || [];
    var mopts = '<option value="all"' + (st.month === "all" ? " selected" : "") + ">全部批次</option>" +
      months.map(function (m) {
        return '<option value="' + esc(m.month) + '"' + (st.month === m.month ? " selected" : "") + ">" + esc(m.month === "未定" ? "未定" : m.month) + "（" + m.count + " 张 · ¥" + yuan(m.amount) + "）</option>";
      }).join("");

    h += '<div class="ibx-bar">' + seg +
      '<label class="prt-lb" for="ledMonth">批次</label><select id="ledMonth" class="prt-sel">' + mopts + "</select>" +
      '<button type="button" class="mini-btn prt-go" id="ledExport" data-act="led-export"' + (st.busy ? " disabled" : "") + ">" + (st.busy ? "正在导出…" : "导出 Excel 明细表") + "</button>" +
      (st.space === "company" ? '<button type="button" class="mini-btn" data-act="led-report">月度报表 →</button>' : "") + "</div>";

    if (st.msg.text) h += '<p class="ibx-msg ' + esc(st.msg.kind) + '">' + esc(st.msg.text) + "</p>";

    if (!st.data) {
      h += '<p class="ibx-empty">正在读账本…</p>';
      el.innerHTML = '<div class="ibx">' + h + "</div>";
      return;
    }
    if (st.data.ok === false) {
      h += '<p class="ibx-msg err">' + esc(st.data.error || ((st.data.errors || []).map(function (x) { return x.message; }).join("；")) || "账本读不出来") + "</p>";
      el.innerHTML = '<div class="ibx">' + h + "</div>";
      return;
    }
    var rows = st.data.rows || [];
    if (!rows.length) {
      h += '<p class="ibx-empty">' + (st.month !== "all" ? "这个批次还没" : "「" + esc(spaceName(st.space)) + "」还没") +
        "有已入账的票据。先在上面「票据箱」里把票确认入账（绿色过四道关会自动入账），账本里就会自动出现。" + (st.month !== "all" ? "" : "") + "</p>";
      el.innerHTML = '<div class="ibx">' + h + "</div>";
      return;
    }

    var s = st.data.summary;
    var sumLine = "共 <b>" + s.count + "</b> 张 · 价税合计 <b>¥" + yuan(s.total) + "</b>（不含税 ¥" + yuan(s.net) + " · 税额 ¥" + yuan(s.tax) + "）";
    if (s.netMissing || s.taxMissing) sumLine += "；有 " + Math.max(s.netMissing, s.taxMissing) + " 张没填不含税/税额（汇总只加填了的）";
    if (s.override) sumLine += "；黄票确认入账 " + s.override + " 张（原因记在备注旁）";
    if (s.noFile) sumLine += "；缺原件 " + s.noFile + " 张（拼版会跳过）";
    h += '<div class="ibx-meta">' + sumLine + "</div>";

    if (s.byPurpose && s.byPurpose.length) {
      h += '<div class="ibx-meta">按用途：' + s.byPurpose.map(function (p) {
        return esc(p.purpose) + " ¥" + yuan(p.amount) + "（" + p.count + " 张）";
      }).join("　·　") + "</div>";
    }
    h += tableHtml(rows);
    el.innerHTML = '<div class="ibx">' + h + "</div>";
  }

  async function doExport() {
    if (st.busy) return;
    if (!st.space) { st.msg = { kind: "err", text: "先选要导出哪个空间" }; render(); return; }
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.ledgerExport({ space: st.space, month: st.month }); } catch (e) { r = { ok: false, error: "导出出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.msg = { kind: "ok", text: "已导出 " + r.rows + " 行、合计 ¥" + yuan(r.total) + "：" + r.path + (r.opened ? "（已用 Excel 打开）" : "（已存盘，没自动打开）") };
    } else {
      st.msg = { kind: "err", text: (r && (r.error || (r.errors || []).map(function (x) { return x.message; }).join("；"))) || "导出失败" };
    }
    render();
  }

  function bind() {
    var el = $("wsLedger");
    if (!el || el.__pdzBound) return;
    el.__pdzBound = true;
    el.addEventListener("click", function (ev) {
      var sp = ev.target && ev.target.closest ? ev.target.closest('[data-act="led-space"]') : null;
      if (sp) {
        ev.preventDefault();
        if (sp.disabled) return;
        var k = sp.getAttribute("data-space");
        if (window.PDZShell) { window.PDZShell.switchTo(k); return; } // v0.2.22：空间切换统一走顶部门牌
        st.space = k;
        st.month = "all"; st.msg = { kind: "", text: "" };
        load().then(render);
        return;
      }
      var rep = ev.target && ev.target.closest ? ev.target.closest('[data-act="led-report"]') : null;
      if (rep) { ev.preventDefault(); if (window.PDZShell && window.PDZShell.tab) window.PDZShell.tab("report"); return; }
      var ex = ev.target && ev.target.closest ? ev.target.closest('[data-act="led-export"]') : null;
      if (ex) { ev.preventDefault(); doExport(); }
    });
    el.addEventListener("change", function (ev) {
      if (ev.target && ev.target.id === "ledMonth") {
        st.month = ev.target.value; st.msg = { kind: "", text: "" };
        load().then(render);
      }
    });
  }

  function setSpace(k) {
    if (k !== "personal" && k !== "company") return;
    if (st.space === k) return;
    st.space = k; st.month = "all"; st.msg = { kind: "", text: "" };
    load().then(render);
  }

  window.PDZLedger = {
    enter: function () { bind(); return enter(); },
    setSpace: setSpace,
    onInboxChanged: function () { return load().then(render); },
    _state: st
  };
})();
