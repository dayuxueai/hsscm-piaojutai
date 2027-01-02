/* 票搭子 v0.2 · 报表（渲染层）
   月度汇总 + 费用分类占比（整页只 1 个图）；两个空间分开看、不混账。
   一人公司：顶部流水佐证条 + 三级提醒 + 未收/待付两列（已由流水确认 / 手工填报·待佐证）；
   个人报销：无流水佐证条，按 报销单批次 / 行程 / 票据 汇总。依赖：window.piaodazi.reportGet / reportExport。 */
(function () {
  "use strict";
  var H = window.piaodazi || null;
  if (!H || !H.reportGet) return;

  var SPACES = ["personal", "company"];
  var PIE = ["#24425F", "#C8892E", "#1B6FD6", "#7C93AB", "#E0AE5A", "#9AA7B4", "#5E7C9B"];
  var st = {
    profile: null,
    space: "",
    month: "all",
    data: null,
    msg: { kind: "", text: "" },
    busy: false,
    picked: false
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
  function spaceName(k) { return k === "company" ? "一人公司" : "个人报销"; }
  function fmtDate(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function enabledSpaces() {
    var sp = (st.profile && st.profile.spaces) || {};
    return SPACES.filter(function (k) { return sp[k] && sp[k].enabled; });
  }

  async function load(space) {
    var sp = space || st.space || "personal";
    var r = null;
    try { r = await H.reportGet({ space: sp, month: st.month }); }
    catch (e) { r = { ok: false, error: "读报表出错：" + ((e && e.message) || e) }; }
    if (r && r.ok === false) {
      st.data = { ok: false, error: r.error || "", errors: r.errors || [] };
      return;
    }
    st.data = r || { ok: false, error: "报表读不出来" };
    st.space = sp;
    if (st.month !== "all" && !(st.data.months || []).some(function (m) { return m.month === st.month; })) {
      st.month = "all";
      return load(sp);
    }
  }

  async function enter() {
    if (!st.profile) {
      try { var pr = await H.profileGet(); if (pr && pr.ok && pr.profile) st.profile = pr.profile; } catch (e) {}
    }
    var en = enabledSpaces();
    if (window.__PDZSpace === "personal" || window.__PDZSpace === "company") st.space = window.__PDZSpace;
    if (!st.space) st.space = en.length ? en[0] : "personal";
    await load(st.space);
    // 第一次进来：当前空间没票、另一扇门有票 → 自动切到有票的那扇（v0.2.22：双门分家后不再自动串门）
    if (!window.PDZShell && !st.picked && !st.month && st.data && st.data.ok && st.data.summary && !st.data.summary.count) {
      var hasManual = st.data.company && st.data.company.totals && ((st.data.company.totals.confirmed_count || 0) + (st.data.company.totals.pending_count || 0)) > 0;
      if (!hasManual && en.length > 1) {
        var other = en.filter(function (k) { return k !== st.space; })[0];
        var before = st.space;
        await load(other);
        if (st.data && st.data.ok && st.data.summary && !st.data.summary.count) await load(before);
      }
    }
    render();
  }

  /* ---------------- 图表：费用分类占比（整页唯一 1 个图） ---------------- */
  function arcPath(cx, cy, ro, ri, a0, a1) {
    var large = (a1 - a0) > 180 ? 1 : 0;
    function pt(r, deg) {
      var rad = (deg - 90) * Math.PI / 180;
      return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
    }
    var p0 = pt(ro, a0), p1 = pt(ro, a1), p2 = pt(ri, a1), p3 = pt(ri, a0);
    return "M" + p0[0].toFixed(2) + "," + p0[1].toFixed(2) +
      " A" + ro + "," + ro + " 0 " + large + " 1 " + p1[0].toFixed(2) + "," + p1[1].toFixed(2) +
      " L" + p2[0].toFixed(2) + "," + p2[1].toFixed(2) +
      " A" + ri + "," + ri + " 0 " + large + " 0 " + p3[0].toFixed(2) + "," + p3[1].toFixed(2) + " Z";
  }

  function chartHtml(d) {
    var s = d.summary;
    var list = (d.byPurpose || []).slice(0, 5).map(function (p) {
      return { name: p.purpose, amount: p.amount, count: p.count, share: p.share };
    });
    if ((d.byPurpose || []).length > 5) {
      var rest = 0, rc = 0;
      d.byPurpose.slice(5).forEach(function (p) { rest += p.amount; rc += p.count; });
      list.push({ name: "其他 " + (d.byPurpose.length - 5) + " 类", amount: rest, count: rc, share: Math.round(rest * 1000 / (s.total || 1)) / 10 });
    }
    if (!list.length || !s.total) {
      return '<div class="rep-chart"><p class="ibx-empty" style="margin:0">还没有已入账票据，费用分类占比要等票入账后才出图。</p></div>';
    }
    var SIZE = 164, cx = 82, cy = 82, ro = 72, ri = 48;
    var svg = '<svg width="' + SIZE + '" height="' + SIZE + '" viewBox="0 0 ' + SIZE + " " + SIZE + '" aria-label="费用分类占比">';
    if (list.length === 1) {
      svg += '<circle cx="' + cx + '" cy="' + cy + '" r="' + ro + '" fill="' + PIE[0] + '"/>' +
        '<circle cx="' + cx + '" cy="' + cy + '" r="' + ri + '" fill="#FFFFFF"/>';
    } else {
      var acc = 0;
      list.forEach(function (it, i) {
        var span = (Number(it.amount) || 0) * 360 / s.total;
        if (span <= 0) return;
        var a0 = acc, a1 = acc + span;
        // 避免相邻切片间出现白缝：后一片往前咬 0.4 度
        svg += '<path d="' + arcPath(cx, cy, ro, ri, a0, Math.min(360, a1 + 0.4)) + '" fill="' + PIE[i % PIE.length] + '"/>';
        acc = a1;
      });
    }
    svg += '<text x="' + cx + '" y="' + (cy - 6) + '" text-anchor="middle" font-size="10.5" fill="#8A93A0">合计</text>' +
      '<text x="' + cx + '" y="' + (cy + 13) + '" text-anchor="middle" font-size="13" font-weight="600" fill="#1D3550">¥' + esc(yuan(s.total)) + "</text></svg>";

    var legend = list.map(function (it, i) {
      return '<div class="rep-lg"><i style="background:' + PIE[i % PIE.length] + '"></i>' +
        "<span>" + esc(it.name) + "</span>" +
        "<small>" + it.share.toFixed(1) + "%</small>" +
        "<em>¥" + yuan(it.amount) + "</em></div>";
    }).join("");

    return '<div class="rep-chart">' + svg + '<div class="rep-legend">' + legend +
      '<p class="ibx-meta" style="margin:4px 0 0">按「用途」分类的金额占比，前 5 类单列，其余合并为「其他」。</p></div></div>';
  }

  /* ---------------- 一人公司：流水佐证条 + 两列 ---------------- */
  function companyHtml(d) {
    var c = d.company;
    if (!c) return "";
    var h = "";
    (c.alerts || []).forEach(function (a) {
      h += '<p class="rcv-alert ' + esc(a.level) + '"><b>' + esc(a.code) + "</b> " + esc(a.text) + "</p>";
    });
    var ev = c.evidence || {}, l = ev.latest || {}, lag = ev.lag || {}, mn = ev.manual || {}, cov = ev.coverage || {};
    var levelCls = lag.level === "red" ? "red" : lag.level === "yellow" ? "yellow" : lag.level === "green" ? "green" : "gray";
    h += '<div class="rcv-ev">' +
      '<div class="rcv-evrow"><b>佐证</b><span>' +
      (l.latest_trade_date ? ("流水截至 " + esc(l.latest_trade_date) + " · 文件 " + esc(l.file_name) + " · 指纹 " + esc(ev.fingerprint8) + " · 导入 " + esc(fmtDate(l.imported_at))) : "还没导入流水：未收/待付只能手填，全部是「待佐证」") +
      "</span></div>" +
      '<div class="rcv-evrow"><b>覆盖</b><span>本次新增 ' + (cov.added || 0) + " 条 · 累计 " + (cov.total_rows || 0) + " 条 · 匹配 " + (cov.matched_tickets || 0) + " 张费用票 · 未匹配支出 " + (cov.unmatched_txs || 0) + " 条</span></div>" +
      '<div class="rcv-evrow"><b>手填</b><span>手填 ' + (mn.count || 0) + " 条 ¥" + yuan(mn.amount || 0) + "（全部待佐证）" +
      (mn.yellow || mn.red ? " · 其中超期未佐证 " + (mn.red || 0) + " 条、到期未佐证 " + (mn.yellow || 0) + " 条" : "") + "</span></div>" +
      '<div class="rcv-evrow"><b>状态</b><span><span class="ibx-badge ' + levelCls + '">' + esc(lag.label || "") + "</span> " +
      (lag.days ? "（滞后 " + lag.days + " 个工作日）" : "") + " " + esc(lag.text || "") + "</span></div>" +
      '<div class="ibx-acts"><button type="button" class="mini-btn prt-go" data-act="rep-pick"' + (st.busy ? " disabled" : "") + ">去更新流水</button>" +
      '<span class="ibx-meta" style="margin:0;align-self:center">只认新文件内容：指纹没变会被拒绝（R40），没有「标记已更新」按钮</span></div>' +
      "</div>";

    var t = c.totals || {};
    h += '<div class="rep-two">' +
      '<div class="rep-col conf"><h5>未收 / 待付 · 已由流水确认</h5><b>¥' + yuan(t.confirmed || 0) + "</b><small>" + (t.confirmed_count || 0) + " 笔 · 只能由流水匹配确认</small></div>" +
      '<div class="rep-col ' + ((t.pending_count || 0) ? "warn" : "") + '"><h5>未收 / 待付 · 手工填报·待佐证</h5><b>¥' + yuan(t.pending || 0) + "</b><small>" + (t.pending_count || 0) + " 笔 · 不冒充实账，等流水佐证</small></div>" +
      '<div class="rep-col"><h5>已入账费用票 × 支出流水</h5><b>已平 ' + c.paidCount + " 张</b><small>待补票 " + c.unpaidCount + " 张 · 未匹配支出 " + c.missingTxCount + " 条</small></div>" +
      "</div>";
    return h;
  }

  /* ---------------- 个人报销：按报销单批次 / 行程 / 票据 ---------------- */
  function personalHtml(d) {
    var p = d.personal;
    if (!p) return "";
    var cn = p.counts || {};
    var pool = p.pool || { count: 0, amount: 0, overdue_count: 0, overdue_amount: 0 };
    var m = d.byMonth || [];
    var range = m.length ? (m[0].month + (m.length > 1 ? " ~ " + m[m.length - 1].month : "")) : "—";
    var h = '<div class="rep-two">' +
      '<div class="rep-col"><h5>报销单批次（归发生月）</h5><b>' + m.length + " 个批次</b><small>" + esc(range) + "</small></div>" +
      '<div class="rep-col' + ((cn.warn || 0) ? " warn" : "") + '"><h5>行程</h5><b>' + (cn.trips || 0) + " 段</b><small>通过 " + (cn.ok || 0) + " 段 · 有提示 " + (cn.warn || 0) + " 段</small></div>" +
      '<div class="rep-col' + ((cn.outside || 0) ? " warn" : "") + '"><h5>区间外票据</h5><b>' + (cn.outside || 0) + " 张</b><small>票据日期不在任何行程区间</small></div>" +
      '<div class="rep-col' + (pool.overdue_count ? " warn" : "") + '"><h5>未报销池</h5><b>¥' + yuan(pool.amount || 0) + "（" + (pool.count || 0) + " 笔）</b><small>" +
      (pool.overdue_count ? "跨月未报 " + pool.overdue_count + " 笔 · ¥" + yuan(pool.overdue_amount || 0) : "没有跨月未报") + "</small></div>" +
      "</div>";
    (p.crossPeriod || []).forEach(function (c) {
      h += '<p class="rcv-alert yellow"><b>' + esc(c.code) + "</b> " + esc(c.text) + "</p>";
    });
    if (p.trips && p.trips.length) {
      h += '<div class="led-tbl-wrap"><table class="led-tbl"><thead><tr>' +
        '<th style="width:42%">行程</th><th style="width:12%">票据</th><th style="width:16%;text-align:right">金额</th><th>核对结果 / 报销</th></tr></thead><tbody>';
      p.trips.forEach(function (tr) {
        var issues = (tr.issues || []).map(function (i) { return i.code + " " + i.text; }).join("；");
        var rb = tr.reimbursed ? "已报 " + esc(tr.reimb_period) + " · " + esc(tr.reimb_no) : "未报销（在未报池）";
        var std = tr.standard_status === "over" ? " · 差旅标准超标待填理由" : tr.standard_status === "confirmed" ? " · 超标已确认" : "";
        h += "<tr>" +
          "<td><b>" + esc(tr.start_date) + (tr.end_date && tr.end_date !== tr.start_date ? " ~ " + esc(tr.end_date) : "") + "</b> " + esc(tr.from_city) + "→" + esc(tr.to_city) + "</td>" +
          '<td class="muted">' + tr.ticket_count + " 张</td>" +
          '<td class="num">¥' + yuan(tr.amount || 0) + "</td>" +
          "<td>" + (tr.level === "green" ? '<span class="ibx-badge green">通过</span>' : '<span class="ibx-badge yellow">有提示</span> <span class="muted">' + esc(issues) + "</span>") +
          ' <span class="muted">' + rb + esc(std) + "</span></td>" +
          "</tr>";
      });
      h += "</tbody></table></div>";
    } else {
      h += '<p class="ibx-meta">还没记行程。个人报销没有银行流水，靠「票据＋行程」核对漏报、错报；去「对账」页记一段行程，这里会自动汇总。</p>';
    }
    return h;
  }

  /* ---------------- 表格 ---------------- */
  function monthTableHtml(d) {
    var rows = d.byMonth || [];
    if (!rows.length) return "";
    var h = '<div class="rcv-sub">月度汇总</div><div class="led-tbl-wrap"><table class="led-tbl"><thead><tr>' +
      '<th style="width:20%">月份</th><th style="width:12%">张数</th><th style="width:20%;text-align:right">价税合计</th>' +
      '<th style="width:12%;text-align:right">占比</th><th style="width:18%;text-align:right">不含税</th><th style="text-align:right">税额</th></tr></thead><tbody>';
    rows.forEach(function (m) {
      h += "<tr" + (m.month === "未定" ? ' class="rep-warnrow"' : "") + ">" +
        "<td>" + esc(m.month === "未定" ? "未定（开票日期没填）" : m.month) + "</td>" +
        '<td class="muted">' + m.count + "</td>" +
        '<td class="num">¥' + yuan(m.total) + "</td>" +
        '<td class="num muted">' + m.share.toFixed(1) + "%</td>" +
        '<td class="num muted">¥' + yuan(m.net) + "</td>" +
        '<td class="num muted">¥' + yuan(m.tax) + "</td></tr>";
    });
    var s = d.summary;
    h += '<tr class="led-grp"><td>合计</td><td>' + s.count + "</td><td style=\"text-align:right\">¥" + yuan(s.total) +
      '</td><td style="text-align:right">100.0%</td><td style="text-align:right">¥' + yuan(s.net) +
      '</td><td style="text-align:right">¥' + yuan(s.tax) + "</td></tr></tbody></table></div>";
    return h;
  }

  function purposeTableHtml(d) {
    var rows = d.byPurpose || [];
    if (!rows.length) return "";
    var h = '<div class="rcv-sub">费用分类（用途 = 科目）</div><div class="led-tbl-wrap"><table class="led-tbl"><thead><tr>' +
      '<th>用途（科目）</th><th style="width:14%">张数</th><th style="width:22%;text-align:right">金额</th><th style="width:14%;text-align:right">占比</th></tr></thead><tbody>';
    rows.forEach(function (p) {
      h += "<tr><td>" + esc(p.purpose) + '</td><td class="muted">' + p.count + '</td><td class="num">¥' + yuan(p.amount) +
        '</td><td class="num muted">' + p.share.toFixed(1) + "%</td></tr>";
    });
    h += "</tbody></table></div>";
    return h;
  }

  function smallTablesHtml(d) {
    var h = '<div class="rep-grid2">';
    if ((d.byType || []).length) {
      h += '<div><div class="rcv-sub">按票种</div><div class="led-tbl-wrap"><table class="led-tbl"><thead><tr>' +
        '<th>票种</th><th style="width:18%">张数</th><th style="width:36%;text-align:right">金额</th></tr></thead><tbody>';
      d.byType.forEach(function (t) {
        h += "<tr><td>" + esc(t.type) + '</td><td class="muted">' + t.count + '</td><td class="num">¥' + yuan(t.amount) + "</td></tr>";
      });
      h += "</tbody></table></div></div>";
    }
    if ((d.topSellers || []).length) {
      h += '<div><div class="rcv-sub">主要销方（前 8）</div><div class="led-tbl-wrap"><table class="led-tbl"><thead><tr>' +
        '<th>销方</th><th style="width:18%">张数</th><th style="width:36%;text-align:right">金额</th></tr></thead><tbody>';
      d.topSellers.forEach(function (t) {
        h += '<tr><td title="' + esc(t.seller) + '">' + esc(t.seller) + '</td><td class="muted">' + t.count + '</td><td class="num">¥' + yuan(t.amount) + "</td></tr>";
      });
      h += "</tbody></table></div></div>";
    }
    h += "</div>";
    return h;
  }

  /* ---------------- 主渲染 ---------------- */
  function render() {
    var el = $("wsReport");
    if (!el) return;
    var h = '<div class="ibx"><div class="ibx-hd"><b>报表</b><span>月度汇总 + 费用分类占比（整页只 1 个图）· 两个空间分开看、不混账</span></div>';

    if (!st.profile) {
      h += '<p class="ibx-empty">先把配置向导走完（至少要有一个主体），报表才知道按哪个空间统计。</p></div>';
      el.innerHTML = h;
      return;
    }
    var en = enabledSpaces();
    var seg = '<div class="led-seg">';
    SPACES.forEach(function (k) {
      var on = k === st.space, dis = en.indexOf(k) < 0;
      seg += '<button type="button" data-act="rep-space" data-space="' + k + '"' + (on ? ' class="on"' : "") + (dis ? " disabled" : "") +
        ' title="' + (dis ? "这个空间在配置里没启用" : "") + '">' + esc(spaceName(k)) + "</button>";
    });
    seg += "</div>";

    var months = (st.data && st.data.months) || [];
    var mopts = '<option value="all"' + (st.month === "all" ? " selected" : "") + ">全部批次</option>" +
      months.map(function (m) {
        return '<option value="' + esc(m.month) + '"' + (st.month === m.month ? " selected" : "") + ">" +
          esc(m.month === "未定" ? "未定" : m.month) + "（" + m.count + " 张 · ¥" + yuan(m.amount) + "）</option>";
      }).join("");

    h += '<div class="ibx-bar">' + seg +
      (window.PDZShell && st.space === "company" ? '<button type="button" class="mini-btn" data-act="rep-back-ledger">← 回账目</button>' : "") +
      '<label class="prt-lb" for="repMonth">区间</label><select id="repMonth" class="prt-sel">' + mopts + "</select>" +
      '<button type="button" class="mini-btn prt-go" data-act="rep-export"' + (st.busy ? " disabled" : "") + ">" +
      (st.busy ? "正在导出…" : "导出报表 Excel") + "</button></div>";

    if (st.msg.text) h += '<p class="ibx-msg ' + esc(st.msg.kind) + '">' + esc(st.msg.text) + "</p>";

    if (!st.data) { h += '<p class="ibx-empty">正在算报表…</p></div>'; el.innerHTML = h; return; }
    if (st.data.ok === false) {
      var err = st.data.error || (st.data.errors || []).map(function (x) { return x.message; }).join("；") || "报表读不出来";
      h += '<p class="ibx-msg err">' + esc(err) + "</p></div>";
      el.innerHTML = h; return;
    }
    var d = st.data;
    var s = d.summary;

    if (d.space === "company") h += companyHtml(d);
    if (d.space === "personal") h += personalHtml(d);

    if (!s.count) {
      h += '<p class="ibx-empty">' + (st.month !== "all" ? "这个批次还没" : "「" + esc(d.spaceName) + "」还没") +
        "有已入账的票据" + (d.space === "company" && d.company && ((d.company.totals.confirmed_count || 0) + (d.company.totals.pending_count || 0)) ? "（上面是未收/待付往来）" : "") +
        "。先在上面「票据箱」里把票确认入账，报表会自动出来。</p></div>";
      el.innerHTML = h; return;
    }

    // KPI：全页数字；一人公司滞后黄/红时加「未更新」角标；绑定目录里有未导入新流水时加「新流水未导入」角标（R44）
    var stale = d.space === "company" && d.company && d.company.stale;
    var unimp = d.space === "company" && d.company && d.company.unimported;
    var badge = (stale ? '<span class="rep-badge ' + (d.company.evidence.lag.level === "red" ? "red" : "yellow") + '">未更新</span>' : "") +
      (unimp ? '<span class="rep-badge yellow">新流水未导入</span>' : "");
    h += '<div class="rep-kpis">' +
      '<div class="rep-kpi"><span>已入账票据</span><b>' + s.count + " 张</b><small>" +
      (s.override ? "黄票确认 " + s.override + " 张" : "全部绿关自动入账") +
      (s.noFile ? " · 缺原件 " + s.noFile + " 张" : "") + "</small></div>" +
      '<div class="rep-kpi"><span>价税合计' + badge + '</span><b>' + (stale ? "¥" + yuan(s.total) : "¥" + yuan(s.total)) + "</b><small>单张平均 ¥" + yuan(s.avg) + "</small></div>" +
      '<div class="rep-kpi"><span>不含税</span><b>¥' + yuan(s.net) + "</b><small>" +
      (s.netMissing ? "有 " + s.netMissing + " 张没填不含税，只加填了的" : "按票面不含税金额加总") + "</small></div>" +
      '<div class="rep-kpi"><span>税额</span><b>¥' + yuan(s.tax) + "</b><small>" +
      (s.taxMissing ? "有 " + s.taxMissing + " 张没填税额，只加填了的" : "按票面税额加总") + "</small></div>" +
      "</div>";

    h += '<div class="rcv-sub">费用分类占比</div>' + chartHtml(d);
    h += monthTableHtml(d);
    h += purposeTableHtml(d);
    h += smallTablesHtml(d);

    h += '<p class="ibx-meta" style="margin-top:10px">' +
      (d.space === "company"
        ? "未收/待付的手填部分只算「待佐证」，确认以最新银行流水为准；报表数字来自已入账票据。"
        : "个人报销没有银行流水，不适用流水佐证条；票据按「报销单批次 / 行程 / 票据」汇总核对。") +
      "</p></div>";
    el.innerHTML = h;
  }

  /* ---------------- 动作 ---------------- */
  async function doExport() {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reportExport({ space: st.space, month: st.month }); }
    catch (e) { r = { ok: false, error: "导出出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.msg = { kind: "ok", text: "已导出报表（" + r.count + " 张已入账票据，合计 ¥" + yuan(r.total) + "）：" + r.path + (r.opened ? "（已用 Excel 打开）" : "（已存盘，没自动打开）") };
    } else {
      st.msg = { kind: "err", text: (r && (r.error || (r.errors || []).map(function (x) { return x.message; }).join("；"))) || "导出失败" };
    }
    render();
  }

  async function doPick() {
    if (st.busy) return;
    st.busy = true; st.msg = { kind: "", text: "" }; render();
    var r = null;
    try { r = await H.reconcilePick(); } catch (e) { r = { ok: false, error: "更新流水出错：" + ((e && e.message) || e) }; }
    st.busy = false;
    if (r && r.ok) {
      st.msg = { kind: "ok", text: "流水已更新：新增 " + (r.added || 0) + " 条" + ((r.confirmed || []).length ? "，转正 " + r.confirmed.length + " 条手填记录" : "") };
      await load(st.space);
    } else if (r && r.canceled) {
      st.msg = { kind: "", text: "" };
    } else {
      st.msg = { kind: "err", text: (r && (r.error || (r.errors || []).map(function (x) { return x.message; }).join("；"))) || "更新流水失败" };
    }
    render();
  }

  function bind() {
    var el = $("wsReport");
    if (!el || el.__pdzBound) return;
    el.__pdzBound = true;
    el.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
      if (!btn || btn.disabled) return;
      var act = btn.getAttribute("data-act");
      if (act === "rep-space") {
        ev.preventDefault();
        var rk = btn.getAttribute("data-space");
        if (window.PDZShell) { window.PDZShell.switchTo(rk); return; } // v0.2.22：空间切换统一走顶部门牌
        st.picked = true;
        st.space = rk;
        st.month = "all"; st.msg = { kind: "", text: "" };
        load(st.space).then(render);
      } else if (act === "rep-back-ledger") { ev.preventDefault(); if (window.PDZShell && window.PDZShell.tab) window.PDZShell.tab("ledger"); }
      else if (act === "rep-export") { ev.preventDefault(); doExport(); }
      else if (act === "rep-pick") { ev.preventDefault(); doPick(); }
    });
    el.addEventListener("change", function (ev) {
      if (ev.target && ev.target.id === "repMonth") {
        st.month = ev.target.value; st.msg = { kind: "", text: "" };
        load(st.space).then(render);
      }
    });
  }

  function setSpace(k) {
    if (k !== "personal" && k !== "company") return;
    if (st.space === k) return;
    st.space = k; st.month = "all"; st.msg = { kind: "", text: "" }; st.picked = true;
    load(k).then(render);
  }

  window.PDZReport = {
    enter: function () { bind(); return enter(); },
    setSpace: setSpace,
    onInboxChanged: function () { return load(st.space).then(render); },
    onDataChanged: function () { return load(st.space).then(render); },
    _state: st
  };
})();
