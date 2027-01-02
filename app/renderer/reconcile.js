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
    reimbChoice: null,
    msg: { kind: "", text: "" },
    busy: false,
    view: "full" // v0.2.23：full（个人报销·报销核对）/ payable（一人公司·应付）/ unreceived（一人公司·应收）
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
    if (window.__PDZSpace === "personal" || window.__PDZSpace === "company") st.space = window.__PDZSpace;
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
  function evidenceHtml(cv, dir) {
    if (!cv) return '<p class="ibx-empty">正在读流水佐证…</p>';
    var ev = cv.evidence, l = ev.latest, lag = ev.lag, cov = ev.coverage, mn = ev.manual;
    if (dir === "payable" || dir === "unreceived") {
      var dn = dir === "unreceived" ? "未收" : "待付";
      var dc = dir === "unreceived" ? mn.unreceived_count : mn.payable_count;
      var da = dir === "unreceived" ? mn.unreceived_amount : mn.payable_amount;
      mn = Object.assign({}, mn, { count: dc || 0, amount: da || 0 });
    }
    var levelCls = lag.level === "red" ? "red" : lag.level === "yellow" ? "yellow" : lag.level === "green" ? "green" : "gray";
    var h = '<div class="rcv-ev">';
    h += '<div class="rcv-evrow"><b>佐证</b><span>' +
      (l ? ("流水截至 " + esc(l.latest_trade_date) + " · 文件 " + esc(l.file_name) + " · 指纹 " + esc(ev.fingerprint8) + " · 导入 " + esc(fmtDate(l.imported_at))) : "还没导入流水（点「更新流水」选银行导出的 .xlsx / .csv）") +
      "</span></div>";
    h += '<div class="rcv-evrow"><b>覆盖</b><span>本次新增 ' + cov.added + " 条 · 累计 " + cov.total_rows + " 条 · 匹配 " + cov.matched_tickets + " 张费用票 · 未匹配支出 " + cov.unmatched_txs + " 条</span></div>";
    h += '<div class="rcv-evrow"><b>手填</b><span>手填' + (dir === "payable" ? "待付" : dir === "unreceived" ? "未收" : "") + " " + mn.count + " 条 ¥" + yuan(mn.amount) + "（全部待佐证）" + ((mn.yellow || mn.red) && !dir ? " · 其中超期未佐证 " + mn.red + " 条、到期未佐证 " + mn.yellow + " 条" : "") + "</span></div>";
    h += '<div class="rcv-evrow"><b>状态</b><span><span class="ibx-badge ' + levelCls + '">' + esc(lag.label) + "</span> " +
      (lag.days ? "（滞后 " + lag.days + " 个工作日）" : "") + " " + esc(lag.text) + "</span></div>";
    h += '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="rcv-pick"' + (st.busy ? " disabled" : "") + ">" +
      (l ? "我已重新导出 · 选新流水" : "更新流水") + "</button>" +
      '<button type="button" class="mini-btn" data-act="rcv-export"' + (st.busy || !ev.canExport ? " disabled" : "") +
      ' title="' + (ev.canExport ? "导出带流水佐证条的对账表" : "R39：缺流水佐证，不能导出") + '">导出对账表</button>' +
      '<span class="ibx-meta" style="margin:0;align-self:center">只认新文件内容：指纹没变会被拒绝（R40），没有「标记已更新」按钮</span></div>';
    h += watchBlock(cv);
    h += "</div>";
    return h;
  }

  /* R44：绑定网银导出目录 → 发现未导入的新流水（导入 / 忽略 / 自动导入） */
  function watchBlock(cv) {
    var ev = cv.evidence || {}, w = ev.watch || { dirs: [], auto: false };
    var un = ev.unimported || [];
    var dirs = w.dirs || [];
    var h = '<div class="rcv-watch">' +
      '<div class="rcv-evrow"><b>网银目录</b><span>' +
      (dirs.length
        ? dirs.map(function (d) {
            return '<span class="rcv-dir">' + esc(d) + ' <button type="button" class="mini-btn" data-act="rcv-watch-rm" data-dir="' + esc(d) + '"' + (st.busy ? " disabled" : "") + ">移除</button></span>";
          }).join(" ")
        : "还没绑定（可选：绑定浏览器下载目录或网银默认导出目录，自动发现新的流水文件）") +
      "</span></div>" +
      '<div class="ibx-acts"><button type="button" class="mini-btn" data-act="rcv-watch-add"' + (st.busy ? " disabled" : "") + ">绑定网银导出目录</button>" +
      '<button type="button" class="mini-btn" data-act="rcv-watch-auto" data-on="' + (w.auto ? "0" : "1") + '"' + (st.busy ? " disabled" : "") + ">自动导入：" + (w.auto ? "开" : "关") + "</button>" +
      '<span class="ibx-meta" style="margin:0;align-self:center">只发现「流水 / 明细 / 回单」命名的 .xlsx / .csv 新文件；指纹已导入过的不会重复提示</span></div>';
    if (un.length) {
      h += '<div class="rcv-unimp"><b>检测到 ' + un.length + " 个未导入的新流水文件（R44）— 报表仍按旧流水出，先导入或忽略</b>";
      un.forEach(function (f) {
        h += '<div class="rcv-unrow"><span class="rcv-uname">' + esc(f.name) + (f.importable ? "" : "（回单 PDF 不能当流水导入）") + "</span>" +
          (f.importable ? '<button type="button" class="mini-btn prt-go" data-act="rcv-watch-import" data-path="' + esc(f.path) + '"' + (st.busy ? " disabled" : "") + ">导入</button>" : "") +
          '<button type="button" class="mini-btn" data-act="rcv-watch-ignore" data-fp="' + esc(f.fingerprint) + '"' + (st.busy ? " disabled" : "") + ">忽略</button></div>";
      });
      h += "</div>";
    }
    h += "</div>";
    return h;
  }

  /* R47 金额不符：差异待核 +《往来差异说明单》 */
  function varianceHtml(cv, dir) {
    var vs = (cv.variances || []).filter(function (v) { return !dir || v.kind === dir; });
    if (!vs.length) return "";
    var types = ["取整", "抹零", "优惠", "少打", "多打", "其他"];
    var h = '<div class="rcv-sub">差异待核 · 手填金额与流水不符（R47：不自动改数、不转正，走差异说明）</div>';
    vs.forEach(function (v) {
      var saved = v.variance && v.variance.saved_at;
      var curType = saved ? v.variance.type : "";
      var mid = esc(v.manual_id);
      h += '<div class="rcv-var">' +
        '<div class="ibx-r1"><b>' + esc(v.counterparty) + "</b>" +
        '<span class="ibx-badge yellow">' + esc(v.direction) + " ¥" + yuan(v.abs_diff) + "</span>" +
        '<span class="amt">手填 ¥' + yuan(v.manual_amount) + " · 流水 ¥" + yuan(v.tx_amount) + "</span></div>" +
        '<div class="ibx-meta">' + esc(v.kind_name) + " · 流水 " + esc(v.tx_date) + " · " + esc(v.tx_counterparty || "—") +
        " · 流水号 " + esc(v.tx_flow_no || "—") +
        (v.small ? " · 差额 ≤ ¥1 或 ≤0.5%（属取整/抹零可标正常差异，留痕不留单）" : "") + "</div>" +
        '<div class="ibx-grid">' +
        '<div><label for="varType_' + mid + '">差异类型</label><select id="varType_' + mid + '"><option value="">请选择</option>' +
        types.map(function (t) { return '<option value="' + t + '"' + (t === curType ? " selected" : "") + ">" + t + "</option>"; }).join("") + "</select></div>" +
        '<div><label for="varReason_' + mid + '">差异原因</label><input id="varReason_' + mid + '" maxlength="200" value="' + esc(saved ? v.variance.reason : "") + '" placeholder="如 对方按整数抹零 / 银行扣了手续费"></div>' +
        '<div><label for="varRef_' + mid + '">依据单号</label><input id="varRef_' + mid + '" maxlength="60" value="' + esc(saved ? (v.variance.ref_no || "") : "") + '" placeholder="如 合同号 / 对账单号"></div>' +
        "</div>" +
        '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="rcv-var-pdf" data-mid="' + mid + '" data-tx="' + esc(v.tx_key) + '"' + (st.busy ? " disabled" : "") + ">" +
        (saved ? "保存并导出《往来差异说明单》PDF" : "导出《往来差异说明单》PDF") + "</button>" +
        (saved
          ? '<span class="ibx-meta" style="margin:0;align-self:center">已登记：' + esc(v.variance.type) + " · " + esc(v.variance.reason) + (v.variance.normal ? "（正常差异）" : "") + (v.variance.pdf_at ? " · 已出 PDF" : "") + "</span>"
          : '<span class="ibx-meta" style="margin:0;align-self:center">先选类型、填原因，再出 PDF；手填金额和状态都不会被改</span>') +
        "</div></div>";
    });
    return h;
  }

  function formHtml(dir) {
    var d = today();
    var un = dir === "unreceived";
    return '<div class="rcv-form"><div class="rcv-form-hd">手填一笔「' + (un ? "未收" : "待付") + '」<small>滞后才知道的往来可以先记，但只算「待佐证」，确认只由流水匹配完成（R43）</small></div>' +
      '<input type="hidden" id="rcvKind" value="' + (un ? "unreceived" : "payable") + '">' +
      '<div class="ibx-grid">' +
      '<div><label for="rcvParty">' + (un ? "客户名称（该收谁的）" : "供应商名称（该付给谁）") + '</label><input id="rcvParty" placeholder="' + (un ? "如 A客户" : "如 德邦物流") + '" maxlength="80"></div>' +
      '<div><label for="rcvAmt">金额（元）</label><input id="rcvAmt" inputmode="decimal" placeholder="如 1250.00"></div>' +
      '<div><label for="rcvSubject">事由 / 科目</label><input id="rcvSubject" placeholder="如 货款 / 运费" maxlength="40"></div>' +
      '<div><label for="rcvOcc">发生日期</label><input id="rcvOcc" type="date" value="' + d + '"></div>' +
      '<div><label for="rcvExp">预计收/付日期</label><input id="rcvExp" type="date" value="' + d + '"></div>' +
      '<div class="full"><label for="rcvBasis">依据备注</label><input id="rcvBasis" placeholder="如 合同约定 30 天账期 / 对方说月底前打款" maxlength="200"></div>' +
      "</div>" +
      '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="rcv-add"' + (st.busy ? " disabled" : "") + '>先记下（待佐证）</button>' +
      '<span class="ibx-meta" style="margin:0;align-self:center">手填不能自己改成「已确认」；导入新流水后按 金额＋对方＋日期窗口 自动转正</span></div></div>';
  }

  function manualTableHtml(cv, dir) {
    var rows = (cv.rows || []).filter(function (r) { return !dir || r.kind === dir; });
    var un = dir === "unreceived";
    if (!rows.length) return '<p class="ibx-empty">还没有' + (un ? "未收" : "待付") + '记录。上面先手填一笔（待佐证），或导入流水看对账结果。</p>';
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

  function companyHtml(dir) {
    var cv = st.company;
    var un = dir === "unreceived";
    var h = '<div class="ibx-bar">' + segHtml() + '<span class="ibx-meta" style="margin:0">' +
      (un ? "公司该收的钱：未收明细（含代收货款、代垫运费应收）· 银行流水佐证" : "公司该付的钱：待付明细（供应商月结、合同应付）· 银行流水佐证") +
      "</span></div>";
    if (st.msg.text) h += '<p class="ibx-msg ' + esc(st.msg.kind) + '">' + esc(st.msg.text) + "</p>";
    if (!cv) return h + '<p class="ibx-empty">正在读一人公司对账…</p>';
    (cv.alerts || []).forEach(function (a) {
      h += '<p class="rcv-alert ' + esc(a.level) + '"><b>' + esc(a.code) + "</b> " + esc(a.text) + "</p>";
    });
    h += evidenceHtml(cv, dir);
    if (!un) {
      h += '<div class="ibx-meta">已入账费用票 × 流水：<b>已平 ' + cv.paidTickets.length + " 张</b> · 待补票 " + cv.unpaidTickets.length +
        " 张；支出流水没找到对应票据 " + cv.missingTicketTxs.length + " 条</div>";
    }
    h += formHtml(dir);
    h += '<div class="rcv-sub">' + (un ? "未收明细" : "待付明细") + '（已确认与手填待佐证分开列，手填不冒充实账）</div>';
    h += manualTableHtml(cv, dir);
    h += varianceHtml(cv, dir);
    var rows = (cv.rows || []).filter(function (r) { return r.kind === dir; });
    var pendCount = rows.filter(function (r) { return r.status !== "已确认"; }).length;
    var confCount = rows.filter(function (r) { return r.status === "已确认"; }).length;
    var t = cv.totals;
    var conf = un ? t.confirmed_unreceived : t.confirmed_payable;
    var pend = un ? t.pending_unreceived : t.pending_payable;
    h += '<div class="rcv-foot">已确认小计 <b>¥' + yuan(conf) + "</b>（" + confCount + " 条） ｜ 手填小计（待佐证 " + pendCount +
      " 条） <b>¥" + yuan(pend) + "</b> ｜ 合计 <b>¥" + yuan((conf || 0) + (pend || 0)) + "</b></div>";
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

  /* 16.2 差旅金额差异：实付登记 + 差异待核 +《差旅报销差异说明单》 */
  function tripDiffHtml(tr) {
    var tid = esc(tr.id);
    var pd = tr.paid || null;
    var h = '<div class="rcv-var tr-diff">' +
      '<div class="ibx-meta" style="margin:0 0 6px">报销到账登记（16.2）：实付金额只用来和票面比差额，不改票面，也不改已入账票据</div>' +
      '<div class="ibx-grid">' +
      '<div><label for="trPaid_' + tid + '">实付金额（报销到账，元）</label><input id="trPaid_' + tid + '" inputmode="decimal" value="' + (pd ? yuan(pd.amount) : "") + '" placeholder="如 500.00"></div>' +
      '<div><label for="trReimb_' + tid + '">报销单号</label><input id="trReimb_' + tid + '" maxlength="40" value="' + esc(pd ? pd.reimb_no : "") + '" placeholder="如 BX-2026-12-001"></div>' +
      '<div><label for="trFlow_' + tid + '">支付流水号</label><input id="trFlow_' + tid + '" maxlength="60" value="' + esc(pd ? pd.pay_flow_no : "") + '" placeholder="如 银行 / 微信转账单号"></div>' +
      '<div><label for="trReceipt_' + tid + '">回单截图引用</label><input id="trReceipt_' + tid + '" maxlength="200" value="' + esc(pd ? pd.receipt_ref : "") + '" placeholder="如 回单_20261228.png"></div>' +
      "</div>" +
      '<div class="ibx-acts"><button type="button" class="mini-btn" data-act="tr-paid" data-tid="' + tid + '"' + (st.busy ? " disabled" : "") + ">保存实付登记</button>" +
      '<span class="ibx-meta" style="margin:0;align-self:center">票面 ¥' + yuan(tr.amount) + "（" + tr.ticket_count + " 张票）" + (pd ? " · 已登记实付 ¥" + yuan(pd.amount) : "") + "</span></div>";
    var df = tr.diff;
    if (df) {
      var saved = tr.variance && tr.variance.saved_at;
      if (!df.diff) {
        h += '<div class="ibx-meta" style="margin-top:6px"><span class="ibx-badge green">票面一致</span> 票面 ¥' + yuan(df.face_amount) + " ＝ 实付 ¥" + yuan(df.paid_amount) + "，没有差额，不用出差异说明。</div>";
      } else {
        var curType = saved ? tr.variance.type : "";
        var badge = df.direction === "少打" ? "yellow" : "red";
        h += '<div class="ibx-meta" style="margin-top:6px"><span class="ibx-badge ' + badge + '">' + esc(df.direction) + " ¥" + yuan(df.abs_diff) + "</span> 票面 ¥" + yuan(df.face_amount) +
          " − 实付 ¥" + yuan(df.paid_amount) + " = " + (df.diff > 0 ? "+" : "-") + "¥" + yuan(df.abs_diff) + " · " + esc(df.advice) +
          (df.small ? " · 差额 ≤ ¥1 或 ≤0.5%（取整/抹零可标正常差异，留痕不留单）" : "") + "</div>" +
          '<div class="ibx-grid">' +
          '<div><label for="trVarType_' + tid + '">差异类型</label><select id="trVarType_' + tid + '"><option value="">请选择</option>' +
          ["取整", "抹零", "优惠", "少打", "多打", "其他"].map(function (t) { return '<option value="' + t + '"' + (t === curType ? " selected" : "") + ">" + t + "</option>"; }).join("") + "</select></div>" +
          '<div><label for="trVarReason_' + tid + '">差异原因</label><input id="trVarReason_' + tid + '" maxlength="200" value="' + esc(saved ? tr.variance.reason : "") + '" placeholder="如 财务按整数抹零 / 少算了补贴"></div>' +
          '<div><label for="trVarRef_' + tid + '">依据单号</label><input id="trVarRef_' + tid + '" maxlength="60" value="' + esc(saved ? (tr.variance.ref_no || "") : "") + '" placeholder="如 审批单号 / 报销单号"></div>' +
          "</div>" +
          '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="tr-var-pdf" data-tid="' + tid + '"' + (st.busy ? " disabled" : "") + ">" +
          (saved ? "保存并导出《差旅差异说明单》PDF" : "导出《差旅差异说明单》PDF") + "</button>" +
          (saved
            ? '<span class="ibx-meta" style="margin:0;align-self:center">已登记：' + esc(tr.variance.type) + " · " + esc(tr.variance.reason) + (tr.variance.normal ? "（正常差异）" : "") + (tr.variance.pdf_at ? " · 已出 PDF" : "") + "</span>"
            : '<span class="ibx-meta" style="margin:0;align-self:center">先选类型、填原因，再出 PDF；票面金额与实付都不会被改</span>') +
          "</div>";
      }
    }
    h += "</div>";
    return h;
  }

  /* 16.1 未报销池（待报行程包，跨月未报累积）+ 跨期提示 */
  function poolHtml(pv) {
    var pool = pv.pool || { count: 0, amount: 0, overdue_count: 0, overdue_amount: 0, items: [], months: [] };
    var h = '<div class="rcv-pool">' +
      '<div class="ibx-r1"><b>未报销池：累计未报 ¥' + yuan(pool.amount) + '（' + pool.count + ' 笔）</b>' +
      (pool.overdue_count
        ? '<span class="ibx-badge yellow">跨月未报 ' + pool.overdue_count + " 笔 · ¥" + yuan(pool.overdue_amount) + "</span>"
        : '<span class="ibx-badge green">没有跨月未报</span>') +
      "</div>";
    (pool.months || []).forEach(function (m) {
      h += '<div class="ibx-meta" style="margin:2px 0">按发生月：' + esc(m.month || "未定") + " · " + m.count + " 笔 · ¥" + yuan(m.amount) + "</div>";
    });
    (pool.items || []).forEach(function (it) {
      h += '<div class="ibx-rule ' + (it.overdue ? "yellow" : "") + '"><i>' + esc(it.occur_month || "未定") + "</i>" +
        esc(it.start_date) + (it.end_date && it.end_date !== it.start_date ? " ~ " + esc(it.end_date) : "") + " " + esc(it.from_city) + "→" + esc(it.to_city) +
        " · " + it.ticket_count + " 张票 · ¥" + yuan(it.amount) +
        (it.overdue ? " · 跨月未报 " + it.overdue_months + " 个月" : " · 本月发生") +
        (it.standard_over ? " · 差旅标准超标待填理由" : "") + "</div>";
    });
    if (!(pool.items || []).length) {
      h += '<div class="ibx-meta">' + ((pv.counts && pv.counts.trips) ? "所有行程都已登记报销，未报池是空的。" : "还没有待报行程包：每加一段出差就进池，登记报销后出池。") + "</div>";
    }
    h += "</div>";
    (pv.cross_period || []).forEach(function (c) {
      h += '<p class="rcv-alert yellow"><b>' + esc(c.code) + "</b> " + esc(c.text) + "</p>";
    });
    return h;
  }

  /* 16.3 差旅标准（住宿/伙食上限）设置 */
  function standardFormHtml(pv) {
    var std = pv.standard || {};
    var has = std.hotel_night != null || std.meal_day != null;
    return '<div class="rcv-form rcv-std"><div class="rcv-form-hd">差旅标准（16.3）<small>按公司制度填住宿每晚上限、伙食补助每天上限；超标标黄 + 必填理由，手工确认通过；留空 = 不设</small></div>' +
      '<div class="ibx-grid">' +
      '<div><label for="stdHotel">住宿上限（元/晚）</label><input id="stdHotel" inputmode="decimal" value="' + (std.hotel_night != null ? yuan(std.hotel_night) : "") + '" placeholder="如 400；留空不设"></div>' +
      '<div><label for="stdMeal">伙食补助上限（元/天）</label><input id="stdMeal" inputmode="decimal" value="' + (std.meal_day != null ? yuan(std.meal_day) : "") + '" placeholder="如 30；留空不设"></div>' +
      "</div>" +
      '<div class="ibx-acts"><button type="button" class="mini-btn" data-act="std-save"' + (st.busy ? " disabled" : "") + ">保存差旅标准</button>" +
      '<span class="ibx-meta" style="margin:0;align-self:center">' +
      (has ? "当前：住宿 " + (std.hotel_night != null ? "¥" + yuan(std.hotel_night) + "/晚" : "不设") + " · 伙食 " + (std.meal_day != null ? "¥" + yuan(std.meal_day) + "/天" : "不设") : "还没设标准（不设就不检查超标）") +
      "</span></div></div>";
  }

  /* 16.1 报销登记 + 合并历史未报确认条 */
  function reimbChoiceHtml() {
    var c = st.reimbChoice;
    if (!c) return "";
    return '<div class="rcv-alert yellow rcv-choice"><b>16.1</b> ' + esc(c.prompt) +
      ' <button type="button" class="mini-btn prt-go" data-act="tr-reimb-merge"' + (st.busy ? " disabled" : "") + ">一起报</button>" +
      ' <button type="button" class="mini-btn" data-act="tr-reimb-self"' + (st.busy ? " disabled" : "") + ">只报本次</button>" +
      '<div class="ibx-meta" style="margin:4px 0 0">一起报：同一张报销单（' + esc(c.reimb_no) + " · 期间 " + esc(c.period) + "），各行程仍按自己的发生月归属（拆行）；只报本次：历史未报继续留在未报池。选择留痕。</div></div>";
  }

  function tripReimbHtml(tr) {
    var tid = esc(tr.id);
    var h = '<div class="rcv-reimb">';
    if (tr.reimbursed && tr.reimb) {
      h += '<div class="ibx-meta" style="margin:0 0 4px"><span class="ibx-badge green">已登记报销</span> 单号 ' + esc(tr.reimb.no) +
        " · 报销期间 " + esc(tr.reimb.period) + " · 提交 " + esc(fmtDate(tr.reimb.submitted_at)) +
        " · 归属按发生月 " + esc(tr.occur_month || "—") +
        (tr.reimb.choice === "merge" ? "（合并了 " + tr.reimb.merged_count + " 笔历史未报一起报）" : tr.reimb.choice === "self" ? "（只报本次，" + tr.reimb.history_count + " 笔历史未报仍留在池里）" : "") + "</div>" +
        '<div class="ibx-acts"><button type="button" class="mini-btn" data-act="tr-reimb-undo" data-tid="' + tid + '"' + (st.busy ? " disabled" : "") + ">撤销报销登记</button></div>";
    } else {
      h += '<div class="ibx-meta" style="margin:0 0 6px">报销登记（16.1）：填报销单号 + 报销期间；提交时若检测到更早的未报行程，会让你选「一起报」或「只报本次」。归属按发生月（' + esc(tr.occur_month || "—") + "），不按报销日。</div>" +
        '<div class="ibx-grid">' +
        '<div><label for="trRNo_' + tid + '">报销单号</label><input id="trRNo_' + tid + '" maxlength="40" placeholder="如 BX-2027-01-001"></div>' +
        '<div><label for="trRPeriod_' + tid + '">报销期间</label><input id="trRPeriod_' + tid + '" type="month" value="' + esc(today().slice(0, 7)) + '"></div>' +
        "</div>" +
        '<div class="ibx-acts"><button type="button" class="mini-btn" data-act="tr-reimb" data-tid="' + tid + '"' + (st.busy ? " disabled" : "") + ">提交报销登记</button>" +
        '<span class="ibx-meta" style="margin:0;align-self:center">在未报池里 · 登记后出池</span></div>';
    }
    h += "</div>";
    return h;
  }

  /* 16.3 超标标黄 + 必填理由 + 手工确认通过 */
  function tripStandardHtml(tr) {
    var s = tr.standard;
    if (!s || !s.configured) return "";
    var tid = esc(tr.id);
    var h = '<div class="rcv-var tr-std">';
    if (!s.over) {
      h += '<div class="ibx-meta" style="margin:0 0 4px"><span class="ibx-badge green">标准内</span> 住宿上限 ' +
        (s.hotel_limit != null ? "¥" + yuan(s.hotel_limit) + "/晚" : "不设") + " · 伙食补助 " +
        (s.meal_day_limit != null ? s.days + " 天 × ¥" + yuan(s.meal_day_limit) + " = ¥" + yuan(s.meal_limit) + "（行程内餐饮票 ¥" + yuan(s.meal_actual) + "）" : "不设") + "</div>";
    } else {
      var done = s.status === "confirmed";
      h += '<div class="ibx-meta" style="margin:0 0 4px"><span class="ibx-badge ' + (done ? "green" : "yellow") + '">' + (done ? "超标已确认" : "超标待填理由") + "</span></div>";
      (s.items || []).forEach(function (it) {
        if (it.kind === "hotel") {
          h += '<div class="ibx-rule yellow"><i>' + esc(it.code || "S01") + "</i>住宿超标：" + esc(it.seller || "住宿票") + " " + esc(it.date) + " ¥" + yuan(it.amount) + " 超上限 ¥" + yuan(it.limit) + "/晚（超 ¥" + yuan(it.over) + "）</div>";
        } else {
          h += '<div class="ibx-rule yellow"><i>' + esc(it.code || "S02") + "</i>伙食补助超标：" + it.days + " 天 × ¥" + yuan(it.per_day) + " = ¥" + yuan(it.limit) + "，行程内餐饮票 ¥" + yuan(it.actual) + "（超 ¥" + yuan(it.over) + "）</div>";
        }
      });
      if (done) {
        h += '<div class="ibx-meta" style="margin-top:4px">已手工确认通过 · 理由：' + esc(s.reason) + " · " + esc(fmtDate(s.confirmed_at)) + "</div>";
      } else {
        h += '<div class="ibx-grid"><div class="full"><label for="trStdReason_' + tid + '">超标理由（必填）</label><input id="trStdReason_' + tid + '" maxlength="200" value="' + esc(s.reason || "") + '" placeholder="如 宜昌考试季酒店涨价 / 客户临时改行程"></div></div>' +
          '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="tr-std-save" data-tid="' + tid + '"' + (st.busy ? " disabled" : "") + ">填理由并手工确认通过</button>" +
          '<span class="ibx-meta" style="margin:0;align-self:center">超标必填理由才能确认；不填理由就一直是「超标待填理由」</span></div>';
      }
    }
    h += "</div>";
    return h;
  }

  function personalHtml() {
    var pv = st.personal;
    var h = '<div class="ibx-bar">' + segHtml() + '<span class="ibx-meta" style="margin:0">不绑银行流水 · 不跑 R39–R47</span></div>';
    if (st.msg.text) h += '<p class="ibx-msg ' + esc(st.msg.kind) + '">' + esc(st.msg.text) + "</p>";
    h += '<div class="ibx-meta">核对口径：住宿日期落在交通票据日期区间 · 城市一致 · 缺返程 / 周末停留 / 当天往返提示 · 区间外票据提示。付款凭证（个人卡/微信/支付宝回单）可选，不强制。每段行程可登记实付金额，票面合计与实付不符 →《差旅报销差异说明单》。</div>';
    if (!pv) return h + '<p class="ibx-empty">正在读行程核对…</p>';
    h += reimbChoiceHtml();
    h += poolHtml(pv);
    h += standardFormHtml(pv);
    h += tripFormHtml();
    h += '<div class="rcv-sub">行程核对结果 · ' + pv.counts.trips + " 段行程（已对上 " + pv.counts.ok + " · 待核对 " + pv.counts.warn + "）" +
      (pv.counts.diff ? " · 金额有差异 " + pv.counts.diff + " 段" + (pv.counts.diff_pending ? "（待登记 " + pv.counts.diff_pending + "）" : "") : "") + "</div>";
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
      h += tripReimbHtml(tr);
      h += tripStandardHtml(tr);
      h += tripDiffHtml(tr);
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
    var isCo = st.space === "company";
    var dir = st.view === "unreceived" ? "unreceived" : "payable";
    var title = isCo ? (dir === "unreceived" ? "应收" : "应付") : "报销核对";
    var sub = isCo
      ? (dir === "unreceived"
        ? "一人公司（公账）· 公司该收的钱：未收 + 代收货款 + 代垫运费应收 · 手填只算待佐证，流水对上了才算已确认"
        : "一人公司（公账）· 公司该付的钱：待付 + 供应商月结 + 合同应付 · 手填只算待佐证，流水对上了才算已确认")
      : "个人报销：票据×行程 · 不绑银行流水、不跑 R39–R47";
    if (!st.profile) {
      el.innerHTML = '<div class="ibx"><div class="ibx-hd"><b>' + title + '</b><span>先完成配置向导</span></div>' +
        '<p class="ibx-empty">先把配置向导走完（至少要有一个主体），' + title + '才知道按哪本账核。</p></div>';
      return;
    }
    var body = isCo ? companyHtml(dir) : personalHtml();
    el.innerHTML = '<div class="ibx"><div class="ibx-hd"><b>' + title + '</b><span>' + sub + "</span></div>" + body + "</div>";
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

  /* ---------------- R44：绑定目录 / 发现新流水 ---------------- */
  async function doWatchAdd() {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileWatchAdd(); } catch (e) { r = { ok: false, error: "绑定目录出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.canceled) st.msg = { kind: "", text: "" };
    else if (r && r.ok) { st.company = r.company; var n = (r.company.evidence.unimported || []).length; st.msg = { kind: "ok", text: "已绑定网银导出目录：" + r.dir + (n ? "；发现 " + n + " 个未导入的新流水文件。" : "。没发现新的流水文件。") }; }
    else st.msg = { kind: "err", text: (r && r.error) || "绑定目录失败" };
    render(); notifyReport();
  }
  async function doWatchRemove(dir) {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileWatchRemove({ dir: dir }); } catch (e) { r = { ok: false, error: "移除目录出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) { st.company = r.company; st.msg = { kind: "ok", text: "已移除网银导出目录。" }; }
    else st.msg = { kind: "err", text: (r && r.error) || "移除目录失败" };
    render(); notifyReport();
  }
  async function doWatchAuto(on) {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileWatchAuto({ on: !!on }); } catch (e) { r = { ok: false, error: "设置自动导入出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) { st.company = r.company; st.msg = { kind: "ok", text: on ? "自动导入已开：绑定目录里出现新流水会自动导入。" : "自动导入已关：发现新流水只提示，由你点「导入」。" }; }
    else st.msg = { kind: "err", text: (r && r.error) || "设置失败" };
    render(); notifyReport();
  }
  async function doWatchImport(path) {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileWatchImport({ path: path }); } catch (e) { r = { ok: false, error: "导入新流水出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      var cn = (r.confirmed || []).length;
      st.company = r.company;
      st.msg = { kind: "ok", text: "已导入发现的新流水：新增 " + r.added + " 条" + (r.skipped ? "（跳过 " + r.skipped + " 行）" : "") + (cn ? "；" + cn + " 条手填记录匹配成功，自动转为「已确认」。" : "。") };
    } else st.msg = { kind: "err", text: (r && (r.code ? r.code + "：" + r.error : r.error)) || "导入失败" };
    render(); notifyReport();
  }
  async function doWatchIgnore(fp) {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileWatchIgnore({ fp: fp }); } catch (e) { r = { ok: false, error: "忽略出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) { st.company = r.company; st.msg = { kind: "", text: "已忽略这个文件（同样内容不会再提示；重新导出内容变了会再提示）。" }; }
    else st.msg = { kind: "err", text: (r && r.error) || "忽略失败" };
    render(); notifyReport();
  }

  /* ---------------- R47 金额不符：差异登记 +《往来差异说明单》PDF ---------------- */
  async function doVariancePdf(mid, txKey) {
    if (st.busy) return;
    var payload = { manual_id: mid, tx_key: txKey, type: val("varType_" + mid), reason: val("varReason_" + mid), ref_no: val("varRef_" + mid) };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileVarianceSave(payload); } catch (e) { r = { ok: false, error: "差异登记出错：" + ((e && e.message) || e) }; }
    if (!r || !r.ok) {
      st.busy = false; st.msg = { kind: "err", text: (r && r.error) || "差异登记失败" }; render(); return;
    }
    var p = null;
    try { p = await H.reconcileVariancePdf({ manual_id: mid }); } catch (e) { p = { ok: false, error: "出 PDF 出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (p && p.ok) {
      if (p.company) st.company = p.company; else st.company = r.company;
      st.msg = { kind: "ok", text: "已登记差异并导出《往来差异说明单》： " + p.path + (p.opened ? "（已打开）" : "") };
    } else {
      st.company = r.company;
      st.msg = { kind: "err", text: (p && p.error) || "差异说明单导出失败" };
    }
    render(); notifyReport();
  }

  /* ---------------- 16.2 差旅：实付登记 +《差旅报销差异说明单》 ---------------- */
  async function doTripPaid(tid) {
    if (st.busy) return;
    var payload = {
      trip_id: tid,
      amount_yuan: val("trPaid_" + tid),
      reimb_no: val("trReimb_" + tid),
      pay_flow_no: val("trFlow_" + tid),
      receipt_ref: val("trReceipt_" + tid)
    };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileTripPaid(payload); } catch (e) { r = { ok: false, error: "实付登记出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.personal = r.personal;
      var tv = ((r.personal || {}).trips || []).filter(function (x) { return x.id === tid; })[0];
      var tail = tv && tv.diff ? (tv.diff.diff ? "；" + tv.diff.direction + " ¥" + yuan(tv.diff.abs_diff) + "（票面 − 实付），见下方差异登记。" : "；票面和实付一致，没有差额。") : "。";
      st.msg = { kind: "ok", text: "实付已登记：¥" + yuan(r.paid.amount) + tail };
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "实付登记失败" };
    }
    render(); notifyReport();
  }

  async function doTripVarPdf(tid) {
    if (st.busy) return;
    var payload = {
      trip_id: tid, type: val("trVarType_" + tid), reason: val("trVarReason_" + tid), ref_no: val("trVarRef_" + tid),
      reimb_no: val("trReimb_" + tid), pay_flow_no: val("trFlow_" + tid), receipt_ref: val("trReceipt_" + tid)
    };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileTripVarSave(payload); } catch (e) { r = { ok: false, error: "差异登记出错：" + ((e && e.message) || e) }; }
    if (!r || !r.ok) {
      st.busy = false; st.msg = { kind: "err", text: (r && r.error) || "差异登记失败" }; render(); return;
    }
    var p = null;
    try { p = await H.reconcileTripVarPdf({ trip_id: tid }); } catch (e) { p = { ok: false, error: "出 PDF 出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (p && p.ok) {
      st.personal = p.personal || r.personal;
      st.msg = { kind: "ok", text: "已登记差异并导出《差旅差异说明单》： " + p.path + (p.opened ? "（已打开）" : "") };
    } else {
      st.personal = r.personal;
      st.msg = { kind: "err", text: (p && p.error) || "差异说明单导出失败" };
    }
    render(); notifyReport();
  }

  /* ---------------- 16.1 延迟报销：提交报销（合并历史未报）/ 撤销 ---------------- */
  async function doReimb(tid, choice) {
    if (st.busy) return;
    var payload;
    if (choice) {
      var c = st.reimbChoice || {};
      payload = { trip_id: c.trip_id, reimb_no: c.reimb_no, period: c.period, choice: choice };
    } else {
      payload = { trip_id: tid, reimb_no: val("trRNo_" + tid), period: val("trRPeriod_" + tid) };
    }
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileTripReimb(payload); } catch (e) { r = { ok: false, error: "提交报销出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.needChoice) {
      st.reimbChoice = r;
      st.msg = { kind: "", text: r.prompt };
      render();
      return;
    }
    st.reimbChoice = null;
    if (r && r.ok) {
      st.personal = r.personal;
      var tail = "";
      if (r.choice === "merge") {
        tail = "；同一张报销单合并 " + (r.merged || []).length + " 笔历史未报，按发生月拆行归属：" +
          (r.split || []).map(function (x) { return (x.month || "未定") + " ¥" + yuan(x.amount) + "（" + x.count + " 笔）"; }).join(" / ");
      } else if (r.choice === "self") {
        tail = "；只报本次，" + (r.history || []).length + " 笔历史未报仍留在未报池";
      }
      st.msg = { kind: "ok", text: "已登记报销：" + r.reimb.no + " · 报销期间 " + r.reimb.period + tail };
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "提交报销失败" };
    }
    render(); notifyReport();
  }

  async function doReimbUndo(tid) {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileTripReimbUndo({ trip_id: tid }); } catch (e) { r = { ok: false, error: "撤销报销出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.personal = r.personal;
      st.msg = { kind: "ok", text: "已撤销报销登记（同一张报销单 " + r.reimb_no + " 的行程一并撤销），行程回到未报池。" };
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "撤销报销失败" };
    }
    render(); notifyReport();
  }

  /* ---------------- 16.3 差旅标准：住宿/伙食上限 + 超标必填理由手工确认 ---------------- */
  async function doStdSave() {
    if (st.busy) return;
    var payload = { hotel_night: val("stdHotel"), meal_day: val("stdMeal") };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileStandardSave(payload); } catch (e) { r = { ok: false, error: "保存差旅标准出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.personal = r.personal;
      var s = r.standard || {};
      st.msg = { kind: "ok", text: "差旅标准已保存：住宿 " + (s.hotel_night != null ? "¥" + yuan(s.hotel_night) + "/晚" : "不设") + " · 伙食 " + (s.meal_day != null ? "¥" + yuan(s.meal_day) + "/天" : "不设") + "。" };
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "保存差旅标准失败" };
    }
    render(); notifyReport();
  }

  async function doTripStdSave(tid) {
    if (st.busy) return;
    var payload = { trip_id: tid, reason: val("trStdReason_" + tid) };
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcileTripStandardSave(payload); } catch (e) { r = { ok: false, error: "保存超标理由出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.personal = r.personal;
      st.msg = { kind: "ok", text: "超标已手工确认通过，理由已留痕；金额与票面都没改。" };
    } else {
      st.msg = { kind: "err", text: (r && r.error) || "保存超标理由失败" };
    }
    render(); notifyReport();
  }

  function bind() {
    var el = $("wsReconcile");
    if (!el || el.__pdzBound) return;
    el.__pdzBound = true;
    el.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
      if (!btn || btn.disabled) return;
      var act = btn.getAttribute("data-act");
      if (act === "rcv-space") {
        var ck = btn.getAttribute("data-space");
        if (window.PDZShell) { window.PDZShell.switchTo(ck); return; } // v0.2.22：空间切换统一走顶部门牌
        st.space = ck; st.msg = { kind: "", text: "" }; st.reimbChoice = null; render();
      }
      else if (act === "rcv-add") doManual();
      else if (act === "tr-add") doTrip();
      else if (act === "rcv-pick") doPick();
      else if (act === "rcv-export") doExport();
      else if (act === "rcv-watch-add") doWatchAdd();
      else if (act === "rcv-watch-rm") doWatchRemove(btn.getAttribute("data-dir"));
      else if (act === "rcv-watch-auto") doWatchAuto(btn.getAttribute("data-on") === "1");
      else if (act === "rcv-watch-import") doWatchImport(btn.getAttribute("data-path"));
      else if (act === "rcv-watch-ignore") doWatchIgnore(btn.getAttribute("data-fp"));
      else if (act === "rcv-var-pdf") doVariancePdf(btn.getAttribute("data-mid"), btn.getAttribute("data-tx"));
      else if (act === "tr-paid") doTripPaid(btn.getAttribute("data-tid"));
      else if (act === "tr-var-pdf") doTripVarPdf(btn.getAttribute("data-tid"));
      else if (act === "tr-reimb") doReimb(btn.getAttribute("data-tid"), "");
      else if (act === "tr-reimb-merge") doReimb("", "merge");
      else if (act === "tr-reimb-self") doReimb("", "self");
      else if (act === "tr-reimb-undo") doReimbUndo(btn.getAttribute("data-tid"));
      else if (act === "std-save") doStdSave();
      else if (act === "tr-std-save") doTripStdSave(btn.getAttribute("data-tid"));
    });
    el.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && ev.target && ev.target.tagName === "INPUT") {
        if (st.space === "company" && /^rcv/.test(ev.target.id)) { ev.preventDefault(); doManual(); }
        else if (st.space === "personal") {
          var id = String(ev.target.id || "");
          if (/^tr(Start|End|From|To|Trans|Purpose)$/.test(id)) { ev.preventDefault(); doTrip(); }
          else if (/^tr(Paid|Reimb|Flow|Receipt)_/.test(id)) { ev.preventDefault(); doTripPaid(id.replace(/^tr[A-Za-z]+_/, "")); }
          else if (/^trVar(Type|Reason|Ref)_/.test(id)) { ev.preventDefault(); doTripVarPdf(id.replace(/^trVar[A-Za-z]+_/, "")); }
          else if (/^trR(No|Period)_/.test(id)) { ev.preventDefault(); doReimb(id.replace(/^trR[A-Za-z]+_/, ""), ""); }
          else if (/^trStdReason_/.test(id)) { ev.preventDefault(); doTripStdSave(id.replace(/^trStdReason_/, "")); }
          else if (/^std(Hotel|Meal)$/.test(id)) { ev.preventDefault(); doStdSave(); }
        }
      }
    });
  }

  function setSpace(k) {
    if (k !== "personal" && k !== "company") return;
    if (st.space === k) return;
    st.space = k; st.reimbChoice = null; st.msg = { kind: "", text: "" };
    render();
    if (H.reconcileGet) load().then(render);
  }

  // v0.2.23：一人公司对账拆成 应付 / 应收 两个板块（同一套流水佐证，按方向分开看）
  function setView(v) {
    if (v !== "full" && v !== "payable" && v !== "unreceived") return;
    if (v !== "full" && st.space !== "company") { st.space = "company"; }
    if (v === "full" && st.space === "personal" && st.view === "full") return;
    if (st.view === v) return;
    st.view = v; st.msg = { kind: "", text: "" };
    render();
    if (H.reconcileGet) load().then(render);
  }

  window.PDZReconcile = {
    enter: function () { bind(); return enter(); },
    setSpace: setSpace,
    setView: setView,
    onInboxChanged: function () { return load().then(render); },
    _state: st
  };
})();
