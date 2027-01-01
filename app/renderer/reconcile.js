/* 票搭子 v0.2 · 对账（渲染层）
   一人公司：流水佐证条 + 手填待佐证 + 两列分离；个人报销：票据×行程核对。
   两空间分开看，不混账；一人公司没有「我已更新」按钮（R40）。
   依赖：window.piaodazi（reconcileGet / reconcileManual / reconcileTrip / reconcilePick / reconcileExport / profileGet）。 */
(function () {
  "use strict";
  var H = window.piaodazi || null;
  if (!H || !H.reconcileGet) return;

  var SPACES = ["personal", "company"];
  var st = {
    profile: null,
    space: "",
    company: null,
    personal: null,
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
  function fmtDate(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var p = function (x) { return String(x).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function today() {
    var d = new Date(), p = function (x) { return String(x).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  function enabledSpaces() {
    var sp = (st.profile && st.profile.spaces) || {};
    return SPACES.filter(function (k) { return sp[k] && sp[k].enabled; });
  }
  function pickSpace() {
    var en = enabledSpaces();
    if (!en.length) return SPACES[0];
    if (st.space && en.indexOf(st.space) >= 0) return st.space;
    return en.indexOf("company") >= 0 ? "company" : en[0];
  }

  async function load() {
    var r = null;
    try { r = await H.reconcileGet(); }
    catch (e) { r = { ok: false, error: "读对账数据出错：" + ((e && e.message) || e) }; }
    if (r && r.ok) {
      st.company = r.company;
      st.personal = r.personal;
    } else {
      st.msg = { kind: "err", text: (r && (r.error || (r.errors || []).map(function (x) { return x.message; }).join("；"))) || "对账数据读不出来" };
    }
  }
  async function enter() {
    if (!st.profile) {
      try { var pr = await H.profileGet(); if (pr && pr.ok && pr.profile) st.profile = pr.profile; } catch (e) {}
    }
    if (!st.space) st.space = pickSpace();
    await load();
    render();
  }

  function segHtml() {
    var en = enabledSpaces();
    var h = '<div class="led-seg">';
    SPACES.forEach(function (k) {
      var on = k === st.space, dis = en.indexOf(k) < 0;
      h += '<button type="button" data-act="rcv-space" data-space="' + k + '"' + (on ? ' class="on"' : "") + (dis ? " disabled" : "") +
        ' title="' + (dis ? "这个空间在配置里没启用" : "") + '">' + esc(spaceName(k)) + "</button>";
    });
    return h + "</div>";
  }

  /* ---------------- 一人公司 ---------------- */
  function evidenceHtml(cv) {
    if (!cv) return '<p class="ibx-empty">正在读流水佐证…</p>';
    var ev = cv.evidence, l = ev.latest, lag = ev.lag, cov = ev.coverage, mn = ev.manual;
    var levelCls = lag.level === "red" ? "red" : lag.level === "yellow" ? "yellow" : lag.level === "green" ? "green" : "gray";
    var h = '<div class="rcv-ev">';
    h += '<div class="rcv-evrow"><b>佐证</b><span>' +
      (l ? ("流水截至 " + esc(l.latest_trade_date) + " · 文件 " + esc(l.file_name) + " · 指纹 " + esc(ev.fingerprint8) + " · 导入 " + esc(fmtDate(l.imported_at))) : "还没导入流水（点「更新流水」选银行导出的 .xlsx / .csv）") +
      "</span></div>";
    h += '<div class="rcv-evrow"><b>覆盖</b><span>本次新增 ' + cov.added + " 条 · 累计 " + cov.total_rows + " 条 · 匹配 " + cov.matched_tickets + " 张费用票 · 未匹配支出 " + cov.unmatched_txs + " 条</span></div>";
    h += '<div class="rcv-evrow"><b>手填</b><span>手填 ' + mn.count + " 条 ¥" + yuan(mn.amount) + "（全部待佐证）" + (mn.yellow || mn.red ? " · 其中超期未佐证 " + mn.red + " 条、到期未佐证 " + mn.yellow + " 条" : "") + "</span></div>";
    h += '<div class="rcv-evrow"><b>状态</b><span><span class="ibx-badge ' + levelCls + '">' + esc(lag.label) + "</span> " +
      (lag.days ? "（滞后 " + lag.days + " 个工作日）" : "") + " " + esc(lag.text) + "</span></div>";
    h += '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="rcv-pick"' + (st.busy ? " disabled" : "") + ">" +
      (l ? "我已重新导出 · 选新流水" : "更新流水") + "</button>" +
      '<button type="button" class="mini-btn" data-act="rcv-export"' + (st.busy || !ev.canExport ? " disabled" : "") +
      ' title="' + (ev.canExport ? "导出带流水佐证条的对账表" : "R39：缺流水佐证，不能导出") + '">导出对账表</button>' +
      '<span class="ibx-meta" style="margin:0;align-self:center">只认新文件内容：指纹没变会被拒绝（R40），没有「标记已更新」按钮</span></div>';
    h += "</div>";
    return h;
  }

  function formHtml() {
    var d = today();
    return '<div class="rcv-form"><div class="rcv-form-hd">手填一笔「未收 / 待付」<small>滞后才知道的往来可以先记，但只算「待佐证」，确认只由流水匹配完成（R43）</small></div>' +
      '<div class="ibx-grid">' +
      '<div><label for="rcvKind">方向</label><select id="rcvKind"><option value="unreceived">未收（该收的钱）</option><option value="payable">待付（该付的钱）</option></select></div>' +
      '<div><label for="rcvParty">对方名称</label><input id="rcvParty" placeholder="客户或供应商名称" maxlength="80"></div>' +
      '<div><label for="rcvAmt">金额（元）</label><input id="rcvAmt" inputmode="decimal" placeholder="如 1250.00"></div>' +
      '<div><label for="rcvSubject">事由 / 科目</label><input id="rcvSubject" placeholder="如 货款 / 运费" maxlength="40"></div>' +
      '<div><label for="rcvOcc">发生日期</label><input id="rcvOcc" type="date" value="' + d + '"></div>' +
      '<div><label for="rcvExp">预计收/付日期</label><input id="rcvExp" type="date" value="' + d + '"></div>' +
      '<div class="full"><label for="rcvBasis">依据备注</label><input id="rcvBasis" placeholder="如 合同约定 30 天账期 / 对方说月底前打款" maxlength="200"></div>' +
      "</div>" +
      '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="rcv-add"' + (st.busy ? " disabled" : "") + '>先记下（待佐证）</button>' +
      '<span class="ibx-meta" style="margin:0;align-self:center">手填不能自己改成「已确认」；导入新流水后按 金额＋对方＋日期窗口 自动转正</span></div></div>';
  }

  function manualTableHtml(cv) {
    var rows = cv.rows || [];
    if (!rows.length) return '<p class="ibx-empty">还没有未收/待付记录。上面先手填一笔（待佐证），或导入流水看费用票有没有对上。</p>';
    var h = '<div class="led-tbl-wrap"><table class="led-tbl rcv-tbl"><thead><tr>' +
      '<th style="width:32%">对方 / 事由</th><th style="width:18%;text-align:right">金额</th>' +
      '<th style="width:20%">来源 / 状态</th><th>发生 · 预计 · 依据</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      var badge = r.status === "已确认"
        ? '<span class="ibx-badge green">已确认</span>'
        : '<span class="ibx-badge ' + (r.alert && r.alert.level === "red" ? "red" : r.alert && r.alert.level === "yellow" ? "yellow" : "") + '">待佐证</span>';
      var detail = r.status === "已确认"
        ? "流水 " + esc(r.matched_tx_date || "") + " 已匹配 · 原手填 " + esc(fmtDate(r.manual_at))
        : esc(r.basis || "") + (r.alert && r.alert.text && r.alert.text !== "待佐证" ? "<br><span class='rcv-warn-txt'>" + esc(r.alert.text) + "</span>" : "");
      h += "<tr>" +
        "<td><b>" + esc(r.counterparty) + "</b>" + (r.subject ? '<br><span class="muted">' + esc(r.subject) + "</span>" : "") + "</td>" +
        '<td class="num">¥' + yuan(r.amount) + "</td>" +
        "<td>" + esc(r.kind_name) + "<br>" + badge + "</td>" +
        '<td class="muted">' + esc(r.occurred_date || "—") + " · 预计 " + esc(r.expected_date || "—") + "<br>" + detail + "</td>" +
        "</tr>";
    });
    h += "</tbody></table></div>";
    return h;
  }

  function companyHtml() {
    var cv = st.company;
    var h = '<div class="ibx-bar">' + segHtml() + '<span class="ibx-meta" style="margin:0">两本账分开，不混流水</span></div>';
    if (st.msg.text) h += '<p class="ibx-msg ' + esc(st.msg.kind) + '">' + esc(st.msg.text) + "</p>";
    if (!cv) return h + '<p class="ibx-empty">正在读一人公司对账…</p>';
    (cv.alerts || []).forEach(function (a) {
      h += '<p class="rcv-alert ' + esc(a.level) + '"><b>' + esc(a.code) + "</b> " + esc(a.text) + "</p>";
    });
    h += evidenceHtml(cv);
    h += '<div class="ibx-meta">已入账费用票 × 流水：<b>已平 ' + cv.paidTickets.length + " 张</b> · 待补票 " + cv.unpaidTickets.length +
      " 张；支出流水没找到对应票据 " + cv.missingTicketTxs.length + " 条</div>";
    h += formHtml();
    h += '<div class="rcv-sub">未收 / 待付明细（已确认与手填待佐证分开列，手填不冒充实账）</div>';
    h += manualTableHtml(cv);
    var t = cv.totals;
    h += '<div class="rcv-foot">已确认小计 <b>¥' + yuan(t.confirmed) + "</b> ｜ 手填小计（待佐证 " + t.pending_count +
      " 条） <b>¥" + yuan(t.pending) + "</b> ｜ 合计 <b>¥" + yuan(t.grand) + "</b></div>";
    return h;
  }

  /* ---------------- 个人报销：票据 × 行程 ---------------- */
  function tripFormHtml() {
    var d = today();
    return '<div class="rcv-form"><div class="rcv-form-hd">记一段行程<small>个人报销没有银行流水，靠票据＋行程核对，看有没有漏报、错报、延迟报销</small></div>' +
      '<div class="ibx-grid">' +
      '<div><label for="trStart">出发日期</label><input id="trStart" type="date" value="' + d + '"></div>' +
      '<div><label for="trEnd">返回日期</label><input id="trEnd" type="date" value="' + d + '"></div>' +
      '<div><label for="trFrom">出发城市</label><input id="trFrom" placeholder="如 武汉" maxlength="30"></div>' +
      '<div><label for="trTo">到达城市</label><input id="trTo" placeholder="如 宜昌" maxlength="30"></div>' +
      '<div><label for="trTrans">交通方式</label><input id="trTrans" placeholder="如 高铁 / 自驾" maxlength="30"></div>' +
      '<div><label for="trPurpose">事由</label><input id="trPurpose" placeholder="如 出差拜访客户" maxlength="60"></div>' +
      "</div>" +
      '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="tr-add"' + (st.busy ? " disabled" : "") + ">添加行程并核对</button></div></div>";
  }

  function personalHtml() {
    var pv = st.personal;
    var h = '<div class="ibx-bar">' + segHtml() + '<span class="ibx-meta" style="margin:0">不绑银行流水 · 不跑 R39–R47</span></div>';
    if (st.msg.text) h += '<p class="ibx-msg ' + esc(st.msg.kind) + '">' + esc(st.msg.text) + "</p>";
    h += '<div class="ibx-meta">核对口径：住宿日期落在交通票据日期区间 · 城市一致 · 缺返程 / 周末停留 / 当天往返提示 · 区间外票据提示。付款凭证（个人卡/微信/支付宝回单）可选，不强制。</div>';
    if (!pv) return h + '<p class="ibx-empty">正在读行程核对…</p>';
    h += tripFormHtml();
    h += '<div class="rcv-sub">行程核对结果 · ' + pv.counts.trips + " 段行程（已对上 " + pv.counts.ok + " · 待核对 " + pv.counts.warn + "）</div>";
    if (!pv.trips.length) h += '<p class="ibx-empty">还没有行程。先加一段出差起止，再对照已入账的差旅票。</p>';
    (pv.trips || []).forEach(function (tr) {
      var bd = tr.level === "green" ? "green" : "yellow";
      h += '<div class="rcv-trip"><div class="ibx-r1"><b>' + esc(tr.start_date) + " → " + esc(tr.end_date) + "　" + esc(tr.from_city) + " → " + esc(tr.to_city) + "</b>" +
        '<span class="ibx-badge ' + bd + '">' + (tr.level === "green" ? "已对上" : "待核对") + "</span>" +
        '<span class="amt">¥' + yuan(tr.amount) + "</span></div>";
      h += '<div class="ibx-meta">关联已入账票据 ' + tr.ticket_count + " 张" + (tr.transport ? " · " + esc(tr.transport) : "") + (tr.purpose ? " · " + esc(tr.purpose) : "") + "</div>";
      (tr.issues || []).forEach(function (is) {
        h += '<div class="ibx-rule ' + (is.level === "red" ? "red" : "yellow") + '"><i>' + esc(is.code) + "</i>" + esc(is.text) + "</div>";
      });
      h += "</div>";
    });
    var outside = (pv.tickets || []).filter(function (x) { return x.issues && x.issues.length; });
    if (outside.length) {
      h += '<div class="rcv-sub">不在行程区间内的差旅票（' + outside.length + " 张）</div>";
      outside.forEach(function (x) {
        h += '<div class="ibx-rule yellow"><i>' + esc(x.issues[0].code) + "</i>" + esc(x.date || "无日期") + " · " + esc(x.seller || x.id) +
          " · ¥" + yuan(x.amount) + " — " + esc(x.issues[0].text) + "</div>";
      });
    }
    return h;
  }

  function render() {
    var el = $("wsReconcile");
    if (!el) return;
    if (!st.profile) {
      el.innerHTML = '<div class="ibx"><div class="ibx-hd"><b>对账</b><span>先完成配置向导</span></div>' +
        '<p class="ibx-empty">先把配置向导走完（至少要有一个主体），对账才知道按哪本账核。</p></div>';
      return;
    }
    var body = st.space === "company" ? companyHtml() : personalHtml();
    el.innerHTML = '<div class="ibx"><div class="ibx-hd"><b>对账</b><span>一人公司：流水佐证与未收/待付 · 个人报销：票据×行程 · 两空间分开看、不混账</span></div>' + body + "</div>";
  }

  function val(id) { var el = $(id); return el ? String(el.value || "").trim() : ""; }

  function notifyReport() {
    if (window.PDZReport && window.PDZReport.onDataChanged) { try { window.PDZReport.onDataChanged(); } catch (e) {} }
  }

  async function doManual() {
    if (st.busy) return;
    var payload = {
      kind: val("rcvKind"),
      counterparty: val("rcvParty"),
      amount_yuan: val("rcvAmt"),
      subject: val("rcvSubject"),
      occurred_date: val("rcvOcc"),
      expected_date: val("rcvExp"),
      basis: val("rcvBasis")
    };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileManual(payload); } catch (e) { r = { ok: false, error: "手填保存出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      var cn = (r.confirmed || []).length;
      st.company = r.company;
      st.msg = { kind: cn ? "ok" : "", text: cn ? ("已记下（待佐证）；新流水匹配成功，" + cn + " 条自动转为「已确认」。") : "已记下，状态为「待佐证」；只有新流水匹配成功才会转正。" };
    } else {
      st.msg = { kind: "err", text: (r && (r.error || (r.code ? r.code + "：" + r.error : ""))) || "手填失败" };
    }
    render();
    notifyReport();
  }

  async function doTrip() {
    if (st.busy) return;
    var payload = {
      start_date: val("trStart"), end_date: val("trEnd"),
      from_city: val("trFrom"), to_city: val("trTo"),
      transport: val("trTrans"), purpose: val("trPurpose")
    };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileTrip(payload); } catch (e) { r = { ok: false, error: "行程保存出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.personal = r.personal;
      st.msg = { kind: "ok", text: "行程已记下，核对结果在下面。" };
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "行程保存失败" };
    }
    render();
    notifyReport();
  }

  async function doPick() {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcilePick(); } catch (e) { r = { ok: false, error: "导入流水出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.canceled) {
      st.msg = { kind: "", text: "" };
    } else if (r && r.ok) {
      var cn = (r.confirmed || []).length;
      st.company = r.company;
      st.msg = { kind: "ok", text: "新增 " + r.added + " 条流水" + (r.skipped ? "（跳过 " + r.skipped + " 行）" : "") +
        (cn ? "；" + cn + " 条手填记录匹配成功，自动转为「已确认」。" : "。") };
    } else {
      st.msg = { kind: "err", text: (r && (r.code ? r.code + "：" + r.error : r.error)) || "流水导入失败" };
    }
    render();
    notifyReport();
  }

  async function doExport() {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileExport({}); } catch (e) { r = { ok: false, error: "导出出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) st.msg = { kind: "ok", text: "已导出带流水佐证条的对账表：" + r.path + (r.opened ? "（已用 Excel 打开）" : "") };
    else st.msg = { kind: "err", text: (r && r.error) || "导出失败" };
    render();
  }

  function bind() {
    var el = $("wsReconcile");
    if (!el || el.__pdzBound) return;
    el.__pdzBound = true;
    el.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
      if (!btn || btn.disabled) return;
      var act = btn.getAttribute("data-act");
      if (act === "rcv-space") { st.space = btn.getAttribute("data-space"); st.msg = { kind: "", text: "" }; render(); }
      else if (act === "rcv-add") doManual();
      else if (act === "tr-add") doTrip();
      else if (act === "rcv-pick") doPick();
      else if (act === "rcv-export") doExport();
    });
    el.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && ev.target && ev.target.tagName === "INPUT") {
        if (st.space === "company" && /^rcv/.test(ev.target.id)) { ev.preventDefault(); doManual(); }
        else if (st.space === "personal" && /^tr/.test(ev.target.id)) { ev.preventDefault(); doTrip(); }
      }
    });
  }

  window.PDZReconcile = {
    enter: function () { bind(); return enter(); },
    onInboxChanged: function () { return load().then(render); },
    _state: st
  };
})();
