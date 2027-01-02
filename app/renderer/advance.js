/* 票搭子 v0.2.23 · 垫付报销（渲染层）
   一人公司（公账）的单独板块：老板垫付 / 员工垫付 / 备用金 → 提交报销 → 登记已付（核销）。
   与账目用途「垫付资金」同源（其他应付款-报销人）。
   依赖：window.piaodazi（advanceList / advanceAdd / advanceSubmit / advancePay / advanceRemove / profileGet）。 */
(function () {
  "use strict";
  var H = window.piaodazi || null;
  if (!H || !H.advanceList) return;

  var KINDS = ["老板垫付", "员工垫付", "备用金"];
  var st = {
    profile: null,
    data: null,      // { ok, items, summary }
    msg: { kind: "", text: "" },
    busy: false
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
  function today() {
    var d = new Date(), p = function (x) { return String(x).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  function fmtTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var p = function (x) { return String(x).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function val(id) { var el = $(id); return el ? String(el.value || "").trim() : ""; }

  async function load() {
    var r = null;
    try { r = await H.advanceList(); } catch (e) { r = { ok: false, error: "读垫付数据出错：" + ((e && e.message) || e) }; }
    if (r && r.ok) st.data = r;
    else st.data = { ok: false, error: (r && (r.error || ((r.errors || []).map(function (x) { return x.message; }).join("；")))) || "垫付数据读不出来", items: [], summary: { pending_count: 0, pending_amount: 0, submitted_count: 0, submitted_amount: 0, paid_count: 0, paid_amount: 0, unpaid_count: 0, unpaid_amount: 0 } };
  }

  async function enter() {
    if (!st.profile) {
      try { var pr = await H.profileGet(); if (pr && pr.ok && pr.profile) st.profile = pr.profile; } catch (e) {}
    }
    await load();
    render();
  }

  function formHtml() {
    var kindOpts = KINDS.map(function (k) { return '<option value="' + esc(k) + '">' + esc(k) + "</option>"; }).join("");
    return '<div class="rcv-form">' +
      '<div class="rcv-form-hd">记一笔垫付<small>钱是谁先替公司掏的：先记下（待报销），提交报销拿到报销单号，公司打款后登记「已付」核销</small></div>' +
      '<div class="ibx-grid">' +
      '<div><label for="advPerson">谁垫的</label><input id="advPerson" maxlength="20" value="老板" placeholder="如 老板 / 张三"></div>' +
      '<div><label for="advKind">类型</label><select id="advKind">' + kindOpts + "</select></div>" +
      '<div class="full"><label for="advSubject">事由</label><input id="advSubject" maxlength="80" placeholder="这笔钱替公司办了什么：如 11 月德邦运费 / 客户接送油费"></div>' +
      '<div><label for="advAmt">金额（元）</label><input id="advAmt" inputmode="decimal" placeholder="如 1280.00"></div>' +
      '<div><label for="advDate">垫付日期</label><input id="advDate" type="date" value="' + today() + '"></div>' +
      '<div class="full"><label for="advNote">备注（选填）</label><input id="advNote" maxlength="200" placeholder="如 运单号 / 票据几张 / 给谁转的"></div>' +
      "</div>" +
      '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="adv-add"' + (st.busy ? " disabled" : "") + ">记下（待报销）</button>" +
      '<span class="ibx-meta" style="margin:0;align-self:center">只在本机记；金额不改账目、不自动进应付，提交报销后按需在「应付」里记待付</span></div>' +
      "</div>";
  }

  function badge(status, name) {
    var cls = status === "paid" ? "green" : status === "submitted" ? "yellow" : "";
    return '<span class="ibx-badge ' + cls + '">' + esc(name || "") + "</span>";
  }

  function itemHtml(it) {
    var id = esc(it.id);
    var h = '<div class="rcv-var"><div class="ibx-r1">' +
      "<b>" + esc(it.subject || "（没写事由）") + "</b>" +
      badge(it.status, it.status_name) +
      '<span class="amt">¥' + yuan(it.amount) + "</span></div>" +
      '<div class="ibx-meta">' + esc(it.id) + " · " + esc(it.kind || "老板垫付") + " · 垫付人 " + esc(it.person || "老板") +
      " · 垫付日期 " + esc(it.occurred_date || "—") + (it.note ? " · 备注：" + esc(it.note) : "") + "</div>";
    if (it.status === "pending") {
      h += '<div class="ibx-grid"><div><label for="advRNo_' + id + '">报销单号（可不填，留空自动生成）</label>' +
        '<input id="advRNo_' + id + '" maxlength="40" placeholder="如 BX-2701-0001"></div></div>' +
        '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="adv-submit" data-id="' + id + '"' + (st.busy ? " disabled" : "") + ">提交报销</button>" +
        '<button type="button" class="mini-btn" data-act="adv-remove" data-id="' + id + '"' + (st.busy ? " disabled" : "") + ">删除</button>" +
        '<span class="ibx-meta" style="margin:0;align-self:center">提交后状态变「已报待付」，公司打款后登记已付</span></div>';
    } else if (it.status === "submitted") {
      h += '<div class="ibx-meta">已提交报销：单号 <b>' + esc(it.reimb_no || "—") + "</b> · " + esc(fmtTime(it.submitted_at)) + "（公司还没打款）</div>" +
        '<div class="ibx-grid">' +
        '<div><label for="advPayDate_' + id + '">打款日期</label><input id="advPayDate_' + id + '" type="date" value="' + today() + '"></div>' +
        '<div><label for="advPayFlow_' + id + '">打款流水号 / 备注（选填）</label><input id="advPayFlow_' + id + '" maxlength="80" placeholder="如 民生流水号 / 微信转账单号"></div>' +
        "</div>" +
        '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="adv-pay" data-id="' + id + '"' + (st.busy ? " disabled" : "") + ">登记已付（核销）</button>" +
        '<span class="ibx-meta" style="margin:0;align-self:center">登记即核销，不再改动</span></div>';
    } else {
      h += '<div class="ibx-meta"><span class="ibx-badge green">已核销</span> 报销单号 ' + esc(it.reimb_no || "—") +
        " · 打款日期 " + esc(it.paid_date || "—") + (it.paid_flow ? " · 流水 " + esc(it.paid_flow) : "") + "</div>";
    }
    h += "</div>";
    return h;
  }

  function render() {
    var el = $("wsAdvance");
    if (!el) return;
    var h = '<div class="ibx"><div class="ibx-hd"><b>垫付报销</b><span>老板 / 员工先替公司掏的钱 · 记在这里 → 提交报销 → 登记已付 · 与账目用途「垫付资金」同源</span></div>';
    if (!st.profile) {
      h += '<p class="ibx-empty">先把配置向导走完（至少有一个主体），垫付报销才知道报给哪家公司。</p></div>';
      el.innerHTML = h;
      return;
    }
    if (st.msg.text) h += '<p class="ibx-msg ' + esc(st.msg.kind) + '">' + esc(st.msg.text) + "</p>";
    if (!st.data) { h += '<p class="ibx-empty">正在读垫付数据…</p></div>'; el.innerHTML = h; return; }
    if (st.data.ok === false) {
      h += '<p class="ibx-msg err">' + esc(st.data.error) + "</p></div>";
      el.innerHTML = h;
      return;
    }
    var s = st.data.summary || {};
    h += '<div class="ibx-meta">待报销 <b>' + (s.pending_count || 0) + "</b> 笔 ¥" + yuan(s.pending_amount || 0) +
      "　·　已报待付 <b>" + (s.submitted_count || 0) + "</b> 笔 ¥" + yuan(s.submitted_amount || 0) +
      "　·　已付（核销） <b>" + (s.paid_count || 0) + "</b> 笔 ¥" + yuan(s.paid_amount || 0) +
      "　｜　还没拿回来的合计 <b>¥" + yuan(s.unpaid_amount || 0) + "</b>（" + (s.unpaid_count || 0) + " 笔）</div>";
    h += formHtml();
    var items = st.data.items || [];
    if (!items.length) {
      h += '<p class="ibx-empty">还没有垫付记录。老板替公司付了运费、油费、办公费……先在上面记一笔（待报销），报的时候提交、打款后登记已付。</p>';
    } else {
      h += '<div class="rcv-sub">垫付明细（待报销 → 已报待付 → 已付·核销）</div>';
      items.forEach(function (it) { h += itemHtml(it); });
    }
    h += "</div>";
    el.innerHTML = h;
  }

  async function refresh() { await load(); render(); }

  function notifyWork() {
    if (window.PDZWork && window.PDZWork.refresh) { try { window.PDZWork.refresh(); } catch (e) {} }
  }

  async function doAdd() {
    if (st.busy) return;
    var payload = {
      person: val("advPerson"), kind: val("advKind"), subject: val("advSubject"),
      amount_yuan: val("advAmt"), occurred_date: val("advDate"), note: val("advNote")
    };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.advanceAdd(payload); } catch (e) { r = { ok: false, error: "保存出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.msg = { kind: "ok", text: "已记下：" + r.item.id + " · " + r.item.subject + " ¥" + yuan(r.item.amount) + "，状态「待报销」" };
      await load();
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "记下失败" };
    }
    render(); notifyWork();
  }

  async function doSubmit(id) {
    if (st.busy) return;
    var payload = { id: id, reimb_no: val("advRNo_" + id) };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.advanceSubmit(payload); } catch (e) { r = { ok: false, error: "提交出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.msg = { kind: "ok", text: "已提交报销：" + r.item.id + " · 报销单号 " + r.item.reimb_no + "，状态「已报待付」" };
      await load();
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "提交失败" };
    }
    render(); notifyWork();
  }

  async function doPay(id) {
    if (st.busy) return;
    var payload = { id: id, paid_date: val("advPayDate_" + id), paid_flow: val("advPayFlow_" + id) };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.advancePay(payload); } catch (e) { r = { ok: false, error: "登记已付出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.msg = { kind: "ok", text: "已登记已付（核销）：" + r.item.id + " · 打款日期 " + r.item.paid_date + (r.item.paid_flow ? " · 流水 " + r.item.paid_flow : "") };
      await load();
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "登记已付失败" };
    }
    render(); notifyWork();
  }

  async function doRemove(id) {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.advanceRemove({ id: id }); } catch (e) { r = { ok: false, error: "删除出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.msg = { kind: "ok", text: "已删除待报销垫付：" + id };
      await load();
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "删除失败" };
    }
    render(); notifyWork();
  }

  function bind() {
    var el = $("wsAdvance");
    if (!el || el.__pdzBound) return;
    el.__pdzBound = true;
    el.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
      if (!btn || btn.disabled) return;
      var act = btn.getAttribute("data-act");
      if (act === "adv-add") doAdd();
      else if (act === "adv-submit") doSubmit(btn.getAttribute("data-id"));
      else if (act === "adv-pay") doPay(btn.getAttribute("data-id"));
      else if (act === "adv-remove") doRemove(btn.getAttribute("data-id"));
    });
    el.addEventListener("keydown", function (ev) {
      if (ev.key !== "Enter" || !ev.target || ev.target.tagName !== "INPUT") return;
      var id = String(ev.target.id || "");
      if (/^adv(Person|Subject|Amt|Note|Date|Kind)$/.test(id)) { ev.preventDefault(); doAdd(); }
      else if (/^advRNo_/.test(id)) { ev.preventDefault(); doSubmit(id.replace(/^advRNo_/, "")); }
      else if (/^advPay(Date|Flow)_/.test(id)) { ev.preventDefault(); doPay(id.replace(/^advPay[A-Za-z]+_/, "")); }
    });
  }

  function setSpace(k) {
    if (k !== "company") return;
    if (H.advanceList) load().then(render);
  }

  window.PDZAdvance = {
    enter: function () { bind(); return enter(); },
    setSpace: setSpace,
    refresh: refresh,
    _state: st
  };
})();
