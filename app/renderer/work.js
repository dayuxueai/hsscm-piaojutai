/* 票搭子 v0.2.23 · 一人公司工作台（渲染层）
   公账空间进门第一屏：先看两笔钱（应付 / 应收）+ 垫付待报 + 票据待认领，再一键进各板块。
   只读汇总，不改数据；切门/切回来都会重新取数。依赖：inboxList / reconcileGet / advanceList / profileGet。 */
(function () {
  "use strict";
  var H = window.piaodazi || null;
  if (!H || !H.inboxList || !H.reconcileGet) return;

  var st = {
    profile: null,
    data: null,   // { inbox, rec, adv }
    busy: false,
    msg: { kind: "", text: "" }
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function yuan(cents) {
    var n = Number(cents) || 0, neg = n < 0, a = Math.abs(n), s = String(Math.floor(a / 100));
    s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "-" : "") + s + "." + String(a % 100).padStart(2, "0");
  }
  function inCompany(t) { return t.space === "company" || !t.space; }

  function inboxTally(tickets) {
    var c = { booked: 0, yellow: 0, red: 0, returned: 0, rejected: 0 };
    (tickets || []).filter(inCompany).forEach(function (t) {
      if (t.status === "booked") c.booked++;
      else if (t.status === "staged") { if (t.color === "red") c.red++; else if (t.color === "yellow") c.yellow++; else c.booked++; }
      else if (t.status === "returned") c.returned++;
      else if (t.status === "rejected") c.rejected++;
    });
    return c;
  }

  async function load() {
    var out = { inbox: null, rec: null, adv: null };
    var jobs = [
      H.inboxList().catch(function (e) { return { ok: false, error: (e && e.message) || String(e) }; }),
      H.reconcileGet().catch(function (e) { return { ok: false, error: (e && e.message) || String(e) }; }),
      (H.advanceList ? H.advanceList() : Promise.resolve({ ok: true, items: [], summary: null })).catch(function (e) { return { ok: false, error: (e && e.message) || String(e) }; })
    ];
    var rs = await Promise.all(jobs);
    out.inbox = rs[0]; out.rec = rs[1]; out.adv = rs[2];
    st.data = out;
  }

  async function enter() {
    if (!st.profile) {
      try { var pr = await H.profileGet(); if (pr && pr.ok && pr.profile) st.profile = pr.profile; } catch (e) {}
    }
    await load();
    render();
  }

  function render() {
    var el = $("wsWork");
    if (!el) return;
    var h = '<div class="ibx"><div class="ibx-hd"><b>工作台</b><span>一人公司（公账）· 先看两笔钱和该办的事，再进各板块：垫付报销 / 账目 / 应付 / 应收</span></div>';
    if (!st.profile) {
      h += '<p class="ibx-empty">先把配置向导走完（至少有一个主体），工作台才知道按哪家公司归账。</p></div>';
      el.innerHTML = h;
      return;
    }
    if (!st.data) { h += '<p class="ibx-empty">正在汇总…</p></div>'; el.innerHTML = h; return; }

    var d = st.data;
    var cv = (d.rec && d.rec.ok && d.rec.company) || null;
    var t = cv && cv.totals ? cv.totals : { confirmed_payable: 0, pending_payable: 0, confirmed_unreceived: 0, pending_unreceived: 0 };
    var rows = (cv && cv.rows) || [];
    var payPend = rows.filter(function (r) { return r.kind === "payable" && r.status === "待佐证"; }).length;
    var payConf = rows.filter(function (r) { return r.kind === "payable" && r.status === "已确认"; }).length;
    var recvPend = rows.filter(function (r) { return r.kind === "unreceived" && r.status === "待佐证"; }).length;
    var recvConf = rows.filter(function (r) { return r.kind === "unreceived" && r.status === "已确认"; }).length;

    var ic = inboxTally((d.inbox && d.inbox.tickets) || []);
    var adv = (d.adv && d.adv.ok && d.adv.summary) || { pending_count: 0, pending_amount: 0, submitted_count: 0, submitted_amount: 0, unpaid_count: 0, unpaid_amount: 0 };

    var payTotal = (Number(t.confirmed_payable) || 0) + (Number(t.pending_payable) || 0);
    var recvTotal = (Number(t.confirmed_unreceived) || 0) + (Number(t.pending_unreceived) || 0);

    h += '<div class="rep-kpis">' +
      '<div class="rep-kpi"><span>应付（待付）</span><b>¥' + yuan(payTotal) + '</b><small>已确认 ¥' + yuan(t.confirmed_payable || 0) + "（" + payConf + " 条）· 手填待佐证 ¥" + yuan(t.pending_payable || 0) + "（" + payPend + " 条）</small></div>" +
      '<div class="rep-kpi"><span>应收（未收）</span><b>¥' + yuan(recvTotal) + '</b><small>已确认 ¥' + yuan(t.confirmed_unreceived || 0) + "（" + recvConf + " 条）· 手填待佐证 ¥" + yuan(t.pending_unreceived || 0) + "（" + recvPend + " 条）</small></div>" +
      '<div class="rep-kpi"><span>垫付待报</span><b>¥' + yuan(adv.unpaid_amount || 0) + '</b><small>待报销 ' + (adv.pending_count || 0) + " 笔 · 已报待付 " + (adv.submitted_count || 0) + " 笔</small></div>" +
      '<div class="rep-kpi"><span>票据待认领</span><b>' + ic.yellow + ' 条</b><small>处理清单 ' + ic.red + " 条 · 已入账 " + ic.booked + " 张</small></div>" +
      "</div>";

    // 待办：按急的排，最多 4 条
    var todo = [];
    if (ic.red) todo.push({ cls: "red", code: "票据", text: "票据箱有 " + ic.red + " 条在处理清单（红）：得改/退回/剔除", tab: "inbox" });
    if (ic.yellow) todo.push({ cls: "yellow", code: "票据", text: "票据箱有 " + ic.yellow + " 条待认领（黄）：补填，或确认无误后入账", tab: "inbox" });
    (cv && cv.alerts ? cv.alerts : []).forEach(function (a) {
      if (a.level === "red" || a.level === "yellow") todo.push({ cls: a.level, code: a.code, text: a.text, tab: "payable" });
    });
    if (adv.unpaid_count) todo.push({ cls: "", code: "垫付", text: "垫付报销还没拿回来 " + adv.unpaid_count + " 笔 ¥" + yuan(adv.unpaid_amount || 0), tab: "advance" });
    h += '<div class="rcv-sub">待办</div>';
    if (!todo.length) {
      h += '<p class="ibx-empty">眼下没有要处理的事：票据都过完关了、应收应付没有超期、垫付也都拿回来了。</p>';
    } else {
      todo.slice(0, 4).forEach(function (x) {
        h += '<div class="ibx-rule ' + esc(x.cls) + '"><i>' + esc(x.code) + "</i>" + esc(x.text) +
          ' <button type="button" class="mini-btn" data-act="wk-go" data-tab="' + esc(x.tab) + '">去处理</button></div>';
      });
    }

    h += '<div class="rcv-sub">进板块</div>' +
      '<div class="ibx-acts">' +
      '<button type="button" class="mini-btn prt-go" data-act="wk-go" data-tab="inbox">投递票据</button>' +
      '<button type="button" class="mini-btn" data-act="wk-go" data-tab="advance">垫付报销</button>' +
      '<button type="button" class="mini-btn" data-act="wk-go" data-tab="ledger">账目</button>' +
      '<button type="button" class="mini-btn" data-act="wk-go" data-tab="payable">应付</button>' +
      '<button type="button" class="mini-btn" data-act="wk-go" data-tab="receivable">应收</button>' +
      '<button type="button" class="mini-btn" data-act="wk-go" data-tab="report">月度报表</button>' +
      '<span class="ibx-meta" style="margin:0;align-self:center">两笔钱来自「应付 / 应收」的流水佐证；垫付来自「垫付报销」</span></div>';

    // 往来小清单（只列未结清的，最多 6 条）
    var open = rows.filter(function (r) { return r.status === "待佐证"; }).slice(0, 6);
    if (open.length) {
      h += '<div class="rcv-sub">还没佐证的手填往来（' + rows.filter(function (r) { return r.status === "待佐证"; }).length + " 条）</div>";
      open.forEach(function (r) {
        h += '<div class="ibx-rule ' + (r.alert && r.alert.level === "red" ? "red" : r.alert && r.alert.level === "yellow" ? "yellow" : "") + '"><i>' +
          esc(r.kind_name || (r.kind === "unreceived" ? "未收" : "待付")) + "</i>" + esc(r.counterparty) +
          (r.subject ? " · " + esc(r.subject) : "") + " · ¥" + yuan(r.amount) + " · 预计 " + esc(r.expected_date || "—") + "</div>";
      });
    }

    h += "</div>";
    el.innerHTML = h;
  }

  function bind() {
    var el = $("wsWork");
    if (!el || el.__pdzBound) return;
    el.__pdzBound = true;
    el.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
      if (!btn || btn.disabled) return;
      if (btn.getAttribute("data-act") === "wk-go") {
        var tb = btn.getAttribute("data-tab");
        if (window.PDZShell && window.PDZShell.tab) { window.PDZShell.tab(tb); return; }
      }
    });
  }

  async function refresh() { await load(); render(); }

  function setSpace(k) {
    if (k !== "company") return;
    if (H.inboxList) load().then(render);
  }

  window.PDZWork = {
    enter: function () { bind(); return enter(); },
    setSpace: setSpace,
    refresh: refresh,
    onInboxChanged: refresh,
    onDataChanged: refresh,
    _state: st
  };
})();
