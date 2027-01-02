/* 票搭子 v0.2 · 票据箱（渲染层）
   投递文件 / 手填 → 四道关 → 三色出口：绿直接入账、黄待认领、红处理清单。
   依赖：window.__pdz（showView/fitWindow）、window.piaodazi（inboxList/inboxNew/inboxSave/inboxDecide/inboxOpen/folderScanPick/folderScanRun/onScanProgress/profileGet）。 */
(function () {
  "use strict";
  var H = window.piaodazi || null;
  var B = window.__pdz || null;
  if (!H || !B || !H.inboxList) return;

  var st = {
    tickets: [],
    counts: {},
    profile: null,
    space: (window.__PDZSpace === "company" ? "company" : "personal"), // v0.2.22：一扇门只看自己这本账
    filter: "all",
    editingId: null,
    confirmId: null,
    msg: { kind: "", text: "" },
    busy: false,
    scan: null // v0.2.19 批量投递：{busy, folder, items, stats, checked:Set(file), importing}
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function trim(s) { return String(s == null ? "" : s).replace(/^\s+|\s+$/g, ""); }
  function yuan(cents) {
    if (cents == null || cents === "") return "";
    var n = Number(cents);
    if (!isFinite(n)) return "";
    var neg = n < 0, a = Math.abs(n);
    return (neg ? "-" : "") + Math.floor(a / 100) + "." + String(a % 100).padStart(2, "0");
  }
  var SP_ORDER = ["personal", "company"];
  function spaceName(k) { return k === "personal" ? "个人报销" : k === "company" ? "一人公司" : ""; }
  function colorWord(c) { return c === "green" ? "绿" : c === "yellow" ? "黄" : c === "red" ? "红" : "未判"; }
  // 票据归属这扇门：已判定的按 space；还没录要素的空白票（space 为空）算当前这扇门刚投进来的
  function inSpace(t) { return !t.space || t.space === st.space; }
  function curEntity() {
    var sp = (st.profile && st.profile.spaces && st.profile.spaces[st.space]) || null;
    return (sp && sp.entity) || {};
  }

  function msg(kind, text) { st.msg = { kind: kind || "", text: text || "" }; }

  /* ---------------- 取数 ---------------- */
  function countOf(list) {
    var c = { all: 0, green: 0, yellow: 0, red: 0, booked: 0, returned: 0, rejected: 0, staged: 0 };
    list.forEach(function (t) {
      if (t.status === "booked") { c.booked++; c.green++; }
      else if (t.status === "returned") c.returned++;
      else if (t.status === "rejected") c.rejected++;
      else { c.staged++; if (t.color === "red") c.red++; else if (t.color === "yellow") c.yellow++; else c.green++; }
      c.all++;
    });
    return c;
  }
  async function refresh() {
    var r = null;
    try { r = await H.inboxList(); } catch (e) { r = { ok: false, tickets: [] }; }
    st.tickets = (r && r.tickets) || [];
    // v0.2.22 空间隔离：计数只算当前这扇门的票
    st.counts = countOf(st.tickets.filter(inSpace));
    if (st.editingId && !st.tickets.some(function (t) { return t.id === st.editingId; })) st.editingId = null;
    if (st.confirmId && !st.tickets.some(function (t) { return t.id === st.confirmId; })) st.confirmId = null;
    // 票据箱变了（投递/入账/退回/剔除）→ 通知下面的打印管家重读批次，不然它还显示旧数
    if (window.PDZLedger && window.PDZLedger.onInboxChanged) { try { window.PDZLedger.onInboxChanged(); } catch (e) {} }
    if (window.PDZPrint && window.PDZPrint.onInboxChanged) { try { window.PDZPrint.onInboxChanged(); } catch (e) {} }
    if (window.PDZReconcile && window.PDZReconcile.onInboxChanged) { try { window.PDZReconcile.onInboxChanged(); } catch (e) {} }
    if (window.PDZReport && window.PDZReport.onInboxChanged) { try { window.PDZReport.onInboxChanged(); } catch (e) {} }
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

  // 门牌切换时由壳调：换空间 = 清筛选/关着编辑器和过筛面板，重读本空间这本账
  function setSpace(k) {
    if (k !== "personal" && k !== "company") return;
    if (st.space === k) return;
    st.space = k;
    st.filter = "all";
    st.editingId = null;
    st.confirmId = null;
    st.scan = null;
    st.msg = { kind: "", text: "" };
    refresh().then(render);
  }

  /* ---------------- 选项 ---------------- */
  function enabledSpaces() {
    var p = st.profile || {}, out = [];
    ["personal", "company"].forEach(function (k) {
      if (p.spaces && p.spaces[k] && p.spaces[k].enabled) out.push(k);
    });
    return out;
  }
  function purposeChoices() {
    var p = st.profile || {}, seen = {}, out = [];
    enabledSpaces().forEach(function (k) {
      var sp = p.spaces[k] || {};
      var own = (sp.purposes && sp.purposes.length ? sp.purposes : []);
      (sp.top_purposes || []).forEach(function (t) { if (!seen[t]) { seen[t] = 1; out.push(t); } });
      own.forEach(function (t) { if (!seen[t]) { seen[t] = 1; out.push(t); } });
    });
    return out;
  }
  function ticketTypes() {
    var p = st.profile || {};
    return (p.ticket_types && p.ticket_types.length) ? p.ticket_types : ["其他票据"];
  }
  function maxChars(space) {
    var p = st.profile || {};
    var sp = space && p.spaces && p.spaces[space] ? p.spaces[space] : null;
    var n = Number(((sp && sp.note && sp.note.max_chars) || (p.note && p.note.max_chars) || 80));
    return n >= 10 && n <= 200 ? n : 80;
  }

  /* ---------------- 编辑表单 ---------------- */
  function editorHtml(t) {
    if (!st.profile) {
      return '<div class="ibx-editor"><h4>还不能录票</h4><p class="sub">先把配置向导走完（至少一个有统一社会信用代码的主体），票据才有地方归。</p>' +
        '<div class="ibx-acts"><button type="button" class="mini-btn" data-act="wiz-open">去配置向导</button>' +
        '<button type="button" class="mini-btn" data-act="inbox-cancel">关闭</button></div></div>';
    }
    var f = t.fields || {};
    var types = ticketTypes();
    var typeOpts = ['<option value="">— 选票种 —</option>'].concat(types.map(function (x) {
      return '<option value="' + esc(x) + '"' + (f.ticket_type === x ? " selected" : "") + '>' + esc(x) + '</option>';
    })).join("");
    if (f.ticket_type && types.indexOf(f.ticket_type) < 0) typeOpts += '<option value="' + esc(f.ticket_type) + '" selected>' + esc(f.ticket_type) + '</option>';

    var purs = purposeChoices();
    var purOpts = ['<option value="">— 选用途 —</option>'].concat(purs.map(function (x) {
      return '<option value="' + esc(x) + '"' + (f.purpose === x ? " selected" : "") + '>' + esc(x) + '</option>';
    })).join("");
    if (f.purpose && purs.indexOf(f.purpose) < 0) purOpts += '<option value="' + esc(f.purpose) + '" selected>' + esc(f.purpose) + '（不在清单）</option>';

    // v0.2.22 双空间分家：抬头固定为当前这扇门的主体，不再跨门选择；空白票自动带入抬头
    var ent = curEntity();
    var entName = ent.name || "";
    var entTax = String(ent.tax_id || "").toUpperCase();
    var buyerOpts = '<option value="' + st.space + '" selected>' + esc(spaceName(st.space)) + ' · ' + esc(entName || "（未填主体）") + '</option>';
    var prefName = f.buyer_name || entName;
    var prefTax = f.buyer_tax || entTax;

    var maxN = maxChars(st.space);
    var statusOpts = ["正常", "作废", "红冲"].map(function (x) {
      return '<option value="' + x + '"' + ((f.status || "正常") === x ? " selected" : "") + '>' + x + '</option>';
    }).join("");

    var fileNote = t.file
      ? '原始文件：' + esc(t.file.name) + '（' + Math.max(1, Math.round((t.file.size || 0) / 1024)) + ' KB）'
      : "没有挂原始文件（手填票）。有照片/PDF 的话建议投递文件，别手填。";

    return '<div class="ibx-editor" id="ibxEditor">' +
      '<h4>' + (t.file ? "录票 / 改票" : "手填一张票") + '　<span class="ibx-badge">' + esc(t.id) + '</span></h4>' +
      '<p class="sub">' + fileNote + '　这些字程序不会自己认，照票面抄；填错的地方四道关会指出来。</p>' +
      '<div class="ibx-grid">' +
        '<div><label>票种 *</label><select data-f="ticket_type">' + typeOpts + '</select></div>' +
        '<div><label>开票日期</label><input data-f="invoice_date" placeholder="2027-01-05" maxlength="10" value="' + esc(f.invoice_date || "") + '"></div>' +
        '<div><label>发票号码</label><input data-f="invoice_no" placeholder="数电票 20 位 / 纸质票 8 位" maxlength="30" value="' + esc(f.invoice_no || "") + '"></div>' +
        '<div><label>价税合计（元）*</label><input data-f="amount_total" inputmode="decimal" placeholder="128.00" maxlength="14" value="' + esc(yuan(f.amount_total)) + '"></div>' +
        '<div><label>销方名称</label><input data-f="seller_name" placeholder="卖东西给你的一方" maxlength="60" value="' + esc(f.seller_name || "") + '"></div>' +
        '<div><label>用途 *</label><select data-f="purpose">' + purOpts + '</select></div>' +
        '<div class="full"><label>购方主体（抬头固定在「' + esc(spaceName(st.space)) + '」这扇门）</label><select id="ibxBuyerSel">' + buyerOpts + '</select></div>' +
        '<div><label>购方名称</label><input data-f="buyer_name" placeholder="发票抬头" maxlength="60" value="' + esc(prefName) + '"></div>' +
        '<div><label>购方税号 *</label><input data-f="buyer_tax" placeholder="18 位" maxlength="18" value="' + esc(prefTax) + '"></div>' +
        '<div class="full"><label>备注 = 详情（银行回单摘要，最多 ' + maxN + ' 字）</label><input data-f="note" id="ibxNote" maxlength="' + maxN + '" placeholder="用途-对象-期间（例：餐费-客户张总一行3人-12月）" value="' + esc(f.note || "") + '"><small id="ibxNoteCnt">' + String(f.note || "").length + ' / ' + maxN + ' 字</small></div>' +
      '</div>' +
      '<details class="ibx-more"><summary>更多（选填，不填也能判）</summary><div class="ibx-grid">' +
        '<div><label>销方税号</label><input data-f="seller_tax" placeholder="选填" maxlength="20" value="' + esc(f.seller_tax || "") + '"></div>' +
        '<div><label>不含税金额（选填）</label><input data-f="amount_net" inputmode="decimal" placeholder="0.00" maxlength="14" value="' + esc(yuan(f.amount_net)) + '"></div>' +
        '<div><label>税额（选填）</label><input data-f="tax" inputmode="decimal" placeholder="0.00" maxlength="14" value="' + esc(yuan(f.tax)) + '"></div>' +
        '<div><label>票面状态</label><select data-f="status">' + statusOpts + '</select></div>' +
        '<div class="full"><label>项目 / 税目（选填）</label><input data-f="item" placeholder="餐饮服务 / *运输服务*客运服务费" maxlength="60" value="' + esc(f.item || "") + '"></div>' +
      '</div></details>' +
      '<div class="ibx-acts">' +
        '<button type="button" class="mini-btn ibx-save-btn" data-act="inbox-save">保存并判定</button>' +
        '<button type="button" class="mini-btn" data-act="inbox-cancel">取消</button>' +
        (t.file ? '<button type="button" class="mini-btn" data-act="inbox-open" data-id="' + esc(t.id) + '">打开原件</button>' : "") +
      '</div>' +
      '</div>';
  }

  function collectFields() {
    var box = $("ibxEditor");
    if (!box) return {};
    var out = {};
    Array.prototype.forEach.call(box.querySelectorAll("[data-f]"), function (el) {
      out[el.getAttribute("data-f")] = el.value;
    });
    return out;
  }

  /* ---------------- 列表 ---------------- */
  function rulesHtml(rules) {
    if (!rules || !rules.length) return "";
    return '<div class="ibx-rules">' + rules.map(function (r) {
      return '<div class="ibx-rule ' + esc(r.level) + '"><i>' + (r.level === "red" ? "红" : r.level === "yellow" ? "黄" : "·") + '</i>' + esc(r.code) + ' · ' + esc(r.msg) + '</div>';
    }).join("") + '</div>';
  }

  function rowHtml(t) {
    var f = t.fields || {};
    var cls = t.status === "booked" ? "green" : t.status === "returned" || t.status === "rejected" ? "off" : (t.color || "");
    var badge, badgeCls;
    if (t.status === "booked") { badge = "已入账"; badgeCls = "green"; }
    else if (t.status === "returned") { badge = "已退回"; badgeCls = ""; }
    else if (t.status === "rejected") { badge = "已剔除"; badgeCls = ""; }
    else { badge = colorWord(t.color) + " · " + (t.color === "green" ? "可入账" : t.color === "yellow" ? "待认领" : t.color === "red" ? "处理清单" : "待填"); badgeCls = t.color || ""; }

    var title = [f.seller_name || "（销方未填）", f.ticket_type || "（票种未填）"].join(" · ");
    var meta = [];
    if (t.space) meta.push(spaceName(t.space));
    if (f.invoice_date) meta.push("开票 " + f.invoice_date);
    if (f.invoice_no) meta.push("票号 " + f.invoice_no);
    if (f.purpose) meta.push("用途 " + f.purpose);
    if (f.note) meta.push("备注 " + f.note);
    if (t.file) meta.push("原件 " + t.file.name);
    if (t.status === "booked" && t.booked_at) meta.push("入账 " + String(t.booked_at).slice(0, 16).replace("T", " "));
    if (t.override) meta.push("黄票确认入账：" + t.override.note);

    var h = '<div class="ibx-row ' + cls + '" data-id="' + esc(t.id) + '">' +
      '<div class="ibx-r1"><b>' + esc(title) + '</b>' +
        '<span class="ibx-badge ' + badgeCls + '">' + esc(badge) + '</span>' +
        '<span class="amt">¥' + esc(yuan(f.amount_total) || "—") + '</span></div>' +
      '<div class="ibx-meta">' + esc(t.id) + (meta.length ? " ｜ " + esc(meta.join(" ｜ ")) : "") + '</div>' +
      rulesHtml(t.status === "booked" ? (t.rules || []) : (t.rules || []));

    if (st.editingId !== t.id) {
      var acts = [];
      if (t.status === "staged") {
        acts.push('<button type="button" class="mini-btn" data-act="inbox-edit" data-id="' + esc(t.id) + '">' + (t.color === "red" ? "去改" : "去补填") + '</button>');
        if (t.color === "green" || t.color === "yellow") acts.push('<button type="button" class="mini-btn" data-act="inbox-book" data-id="' + esc(t.id) + '">确认入账</button>');
        acts.push('<button type="button" class="mini-btn" data-act="inbox-return" data-id="' + esc(t.id) + '">退回重开</button>');
        acts.push('<button type="button" class="mini-btn danger" data-act="inbox-reject" data-id="' + esc(t.id) + '">剔除</button>');
      } else if (t.status === "booked") {
        if (t.file) acts.push('<button type="button" class="mini-btn" data-act="inbox-open" data-id="' + esc(t.id) + '">打开原件</button>');
      } else {
        acts.push('<button type="button" class="mini-btn" data-act="inbox-reopen" data-id="' + esc(t.id) + '">放回待认领</button>');
        if (t.file) acts.push('<button type="button" class="mini-btn" data-act="inbox-open" data-id="' + esc(t.id) + '">打开原件</button>');
      }
      if (acts.length) h += '<div class="ibx-acts">' + acts.join("") + '</div>';
    }

    if (st.confirmId === t.id && st.editingId !== t.id) {
      var needNote = t.color === "yellow";
      h += '<div class="ibx-editor" style="margin-top:8px;padding:10px 12px 8px">' +
        '<p class="sub" style="margin:0 0 6px">' + (needNote
          ? "这张票还有黄灯告警（" + esc((t.rules || []).filter(function (r) { return r.level === "yellow"; }).map(function (r) { return r.code; }).join("、")) + "）。确认没问题可以入账，但要写一句原因留痕。"
          : "红灯告警必须改掉；绿灯直接入账。") + '</p>' +
        (needNote ? '<div class="ibx-grid"><div class="full"><input id="ibxOvNote" maxlength="80" placeholder="为什么可以直接入账（必填，留痕）"></div></div>' : "") +
        '<div class="ibx-acts"><button type="button" class="mini-btn" data-act="inbox-book-yes" data-id="' + esc(t.id) + '" style="background:#24425F;color:#fff;border-color:#24425F;padding:5px 12px">确定入账</button>' +
        '<button type="button" class="mini-btn" data-act="inbox-book-no">取消</button></div></div>';
    }

    if (st.editingId === t.id) h += editorHtml(t);

    h += '</div>';
    return h;
  }

  function visible() {
    return st.tickets.filter(function (t) {
      if (!inSpace(t)) return false; // v0.2.22：两扇门的票不混着看
      switch (st.filter) {
        case "yellow": return t.status === "staged" && t.color === "yellow";
        case "red": return t.status === "staged" && t.color === "red";
        case "booked": return t.status === "booked";
        case "void": return t.status === "returned" || t.status === "rejected";
        default: return true;
      }
    });
  }

  function order(a, b) {
    var rank = function (t) {
      if (t.status === "staged") return t.color === "red" ? 0 : t.color === "yellow" ? 1 : 2;
      if (t.status === "booked") return 3;
      return 4;
    };
    var d = rank(a) - rank(b);
    if (d) return d;
    return String(b.created_at || "").localeCompare(String(a.created_at || ""));
  }

  function render() {
    var slot = $("wsInbox");
    if (!slot) return;
    if (!st.profile) {
      slot.innerHTML = '<div class="ibx"><div class="ibx-hd"><b>票据箱</b><span>投递 → 四道关 → 三色出口</span></div>' +
        '<p class="ibx-empty">还没有配置：先走完配置向导（至少一个主体），票据箱才能按主体认票、按空间归票。</p></div>';
      return;
    }
    var c = st.counts || {};
    var list = visible().sort(order);

    var filters = [
      ["all", "全部 " + (c.all || 0)],
      ["yellow", "待认领（黄）" + (c.yellow || 0)],
      ["red", "处理清单（红）" + (c.red || 0)],
      ["booked", "已入账（绿）" + (c.booked || 0)],
      ["void", "退回/剔除 " + ((c.returned || 0) + (c.rejected || 0))]
    ];

    var h = '<div class="ibx">' +
      '<div class="ibx-hd"><b>票据箱</b><span>' + esc(spaceName(st.space)) + ' · 投递 → 四道关 → 三色出口</span></div>' +
      '<div class="ibx-bar">' +
        '<button type="button" class="btn-ok ibx-scan-btn' + (st.scan && st.scan.busy ? " busy" : "") + '" id="ibxScanBtn" data-act="inbox-scan" style="padding:8px 16px;font-size:12.5px"' + (st.busy || (st.scan && st.scan.busy) ? " disabled" : "") + '>' +
          (st.scan && st.scan.busy ? '<span class="pdz-spin"></span>正在过筛' + (st.scan.progress ? " " + st.scan.progress.done + "/" + st.scan.progress.total : "…") : "投递票据（选文件夹自动过筛）") +
        '</button>' +
        '<button type="button" class="btn-ghost" data-act="inbox-new" style="padding:7px 13px;font-size:12.5px"' + (st.busy ? " disabled" : "") + '>手填一张（没文件）</button>' +
        '<div class="ibx-filters">' + filters.map(function (f) {
          return '<button type="button" class="ibx-f' + (st.filter === f[0] ? " on" : "") + '" data-act="inbox-filter" data-f="' + f[0] + '">' + esc(f[1]) + '</button>';
        }).join("") + '</div>' +
      '</div>' +
      '<p class="ibx-msg ' + esc(st.msg.kind) + '" id="ibxMsg">' + esc(st.msg.text) + '</p>';

    if (st.scan) h += scanHtml();

    if (!list.length) {
      h += '<p class="ibx-empty">' + (c.all ? "这个分类里没有票。" : "票据箱是空的。点「投递票据」把发票 PDF / 照片选进来（可多选）。程序不会自动认票面，选完照票面抄要素；四道关会根据你填的要素判色：绿直接入账、黄待认领、红进处理清单。") + '</p>';
    } else {
      h += '<div class="ibx-list">' + list.map(rowHtml).join("") + '</div>';
    }
    h += '</div>';
    slot.innerHTML = h;
    B.fitWindow();
  }

  /* ---------------- 动作 ---------------- */
  async function doDeliverFiles(paths) {
    if (st.busy) return;
    st.busy = true; render();
    var r = null;
    try { r = await H.inboxImportPaths(paths, st.space); } catch (e) { r = { ok: false, error: "投递失败（" + ((e && e.message) || e) + "）" }; }
    st.busy = false;
    if (!r || !r.ok) { msg("err", (r && (r.error || ((r.errors || []).map(function (x) { return x.message; }).join("；"))) || "投递失败")); render(); return; }
    var parts = [];
    if (r.added && r.added.length) parts.push("新增 " + r.added.length + " 张");
    if (r.merged && r.merged.length) parts.push("合并重复文件 " + r.merged.length + " 个（已在这张票上：" + r.merged.map(function (m) { return m.name + "→" + m.existing; }).join("、") + "）");
    if (r.skipped && r.skipped.length) parts.push("跳过 " + r.skipped.length + " 个（" + r.skipped.map(function (s) { return s.name + "：" + s.reason; }).join("；") + "）");
    msg("ok", "投递完成：" + (parts.join("；") || "没有新文件"));
    st.filter = "all";
    if (r.added && r.added.length) st.editingId = r.added[0].id;
    await refresh();
    render();
  }

  async function doNew() {
    var r = null;
    try { r = await H.inboxNew(st.space); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { msg("err", (r && r.error) || "建不了手填票"); render(); return; }
    msg("", "已新建一张手填票，把票面要素填上。");
    st.filter = "all";
    st.editingId = r.ticket.id;
    await refresh();
    render();
  }

  /* ---------------- v0.2.19 批量投递（选文件夹自动过筛） ---------------- */
  function scanHtml() {
    var s = st.scan;
    if (!s) return "";
    if (s.busy) return "";
    var c = s.stats || {};
    var h = '<div class="ibx-scan">';
    h += '<div class="ibx-scan-hd"><b>过筛结果</b><span>' + esc(s.folder || "") + '</span><button type="button" class="head-link" data-act="inbox-scan-close" style="margin-left:auto">关闭</button></div>';
    var dirTxt = "";
    if (c.by_direction && (c.by_direction.in || c.by_direction.out)) {
      dirTxt = "（进项 " + (c.by_direction.in || 0) + "、销项 " + (c.by_direction.out || 0) + "）";
    }
    h += '<p class="ibx-scan-sum">共过筛 ' + (c.total || 0) + ' 个文件：<b>票据 ' + (c.invoices || 0) + '</b>（主体对上 ' + (c.matched || 0) + dirTxt + '、对不上 ' + (c.mismatched || 0) + '）、非票据 ' + (c.not_invoice || 0) + '、读不出文字 ' + (c.unreadable || 0) + ((c.errors || 0) ? ('、出错 ' + c.errors) : '') + '</p>';
    var types = Object.keys(c.by_type || {});
    if (types.length) h += '<p class="ibx-scan-sum">票种归类：' + types.map(function (t) { return esc(t) + " " + c.by_type[t]; }).join("、") + '</p>';
    h += '<div class="ibx-scan-list" id="ibxScanList">';
    var otherSpace = { personal: 0, company: 0 };
    (s.items || []).forEach(function (it) {
      if (it.status === "invoice") {
        // v0.2.22 分家：过筛出来的票按主体归门，另一扇门的票不在本门里勾选投递
        if (it.subject && it.subject !== st.space) { otherSpace[it.subject] = (otherSpace[it.subject] || 0) + 1; return; }
        var f = it.fields || {};
        var dirLabel = it.direction === "out" ? "销项（我们开出的票）" : "进项（我们收到的票）";
        var subj = it.subject ? (dirLabel) : "税号/名称不在配置主体里";
        var cls = it.subject ? "ok" : "warn";
        h += '<div class="ibx-scan-row ' + cls + '">' +
          '<input type="checkbox"' + (it.subject ? " checked" : "") + ' data-file="' + esc(it.file) + '" style="margin-top:2px">' +
          '<div><span class="v">' + (it.subject ? "✓ " : "⚠ ") + esc(f.ticket_type || "票据") + (f.amount_total ? " · ¥" + esc(f.amount_total) : "") + (f.invoice_no ? " · 发票号 " + esc(f.invoice_no) : "") + (f.invoice_date ? " · " + esc(f.invoice_date) : "") + '</span>' +
          '<span class="fn"><a class="fn-link" role="button" tabindex="0" data-act="inbox-scan-pv" data-file="' + esc(it.file) + '" title="点这里看原票">' + esc(it.name) + '</a> · ' + esc(subj) + (it.plate ? " · " + esc(it.plate) : "") + '</span></div></div>';
      } else if (it.status === "unreadable") {
        h += '<div class="ibx-scan-row info"><span>△ <a class="fn-link" role="button" tabindex="0" data-act="inbox-scan-pv" data-file="' + esc(it.file) + '" title="点这里看原票">' + esc(it.name) + '</a>：读不出文字（' + esc(it.error || "可能是扫描件") + '），可以再点「投递票据」单独选它（也支持只选一个文件），或用「手填一张」。</span></div>';
      } else if (it.status === "not_invoice") {
        h += '<div class="ibx-scan-row info"><span>✕ ' + esc(it.name) + '：不像票据，没算进去。</span></div>';
      } else {
        h += '<div class="ibx-scan-row info"><span>✕ ' + esc(it.name) + '：' + esc(it.error || "读不了") + '</span></div>';
      }
    });
    h += '</div>';
    SP_ORDER.forEach(function (k) {
      if (k === st.space || !otherSpace[k]) return;
      h += '<p class="ibx-scan-sum" id="ibxScanOther">另有 ' + otherSpace[k] + ' 张属于「' + esc(spaceName(k)) + '」——切到「' + esc(spaceName(k)) + '」那扇门再投，不会串门。</p>';
    });
    var nSel = 0;
    (s.items || []).forEach(function (it) { if (it.status === "invoice" && it.subject) nSel++; });
    h += '<div class="apply-actions" style="margin-top:10px">' +
      '<button type="button" class="btn-ok" id="ibxScanImportBtn" data-act="inbox-scan-import"' + (s.importing ? " disabled" : "") + '>' + (s.importing ? "投递中…" : "增加票据") + '</button>' +
      '<span class="ibx-scan-tip">勾选框默认勾上「主体对上」的票；想全要就自己把 ⚠ 的也勾上，不想要的取消勾。</span>' +
      '</div></div>';
    return h;
  }

  /* v0.2.20 统一投递入口：选文件直接收下（原「选文件」流程），选文件夹自动过筛 */
  async function doDeliver() {
    if (st.busy || (st.scan && st.scan.busy)) return;
    st.scan = { busy: true, progress: null };
    render();
    var p = null;
    try { p = await H.folderScanPick(); } catch (e) { p = { ok: false, error: e.message }; }
    if (p && p.canceled) { st.scan = null; render(); return; }
    if (!p || !p.ok) { st.scan = null; msg("err", (p && p.error) || "选不了文件或文件夹"); render(); return; }
    if (!p.isDir) { st.scan = null; await doDeliverFiles(p.paths || []); return; }
    var dir = (p.paths && p.paths[0]) || "";
    msg("", "正在过筛「" + dir + "」，图片多的文件夹要等一会儿…");
    render();
    var r = null;
    try { r = await H.folderScanRun(p.paths); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { st.scan = null; msg("err", (r && r.error) || "过筛失败"); render(); return; }
    st.scan = r;
    msg("", "过筛完成：勾选后一键投进票据箱，要素自动预填，你再逐张核对。");
    render();
  }

  /* 过筛进度：只更新按钮文案，不整页重渲染 */
  if (H.onScanProgress) H.onScanProgress(function (d) {
    if (!st.scan || !st.scan.busy || !d) return;
    st.scan.progress = d;
    var btn = document.getElementById("ibxScanBtn");
    if (btn) btn.innerHTML = '<span class="pdz-spin"></span>正在过筛 ' + d.done + "/" + d.total + (d.name ? " · " + d.name : "");
  });

  async function doScanImport() {
    var s = st.scan;
    if (!s) return;
    var checked = Array.prototype.slice.call(document.querySelectorAll('#ibxScanList input[type="checkbox"]:checked'))
      .map(function (cb) { return cb.getAttribute("data-file"); }).filter(Boolean);
    if (!checked.length) { msg("err", "先勾选要投递的票。"); render(); return; }
    s.importing = true;
    render();
    var r = null;
    try { r = await H.inboxImportPaths(checked, st.space); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { if (s) s.importing = false; msg("err", (r && r.error) || "投递失败"); render(); return; }
    // 按文件名把过筛出的要素预填到新票上（只填有值的字段）
    var byName = {};
    (s.items || []).forEach(function (it) { if (it.fields) byName[it.name] = it.fields; });
    var filled = 0;
    var added = r.added || [];
    for (var i = 0; i < added.length; i++) {
      var t = added[i];
      var f = byName[t.file && t.file.name];
      if (!f) continue;
      var fields = {};
      Object.keys(f).forEach(function (k) { if (f[k]) fields[k] = f[k]; });
      try { await H.inboxSave({ id: t.id, fields: fields }); filled++; } catch (e2) {}
    }
    st.scan = null;
    st.filter = "all";
    await refresh();
    msg("ok", "批量投递完成：进票据箱 " + added.length + " 张、要素自动预填 " + filled + " 张（绿的直接入账，黄/红按提示核对）。" + ((r.skipped || []).length ? " 跳过 " + r.skipped.length + " 个（重复/超限）。" : ""));
    render();
  }


  async function doSave() {
    if (!st.editingId) return;
    var fields = collectFields();
    var r = null;
    try { r = await H.inboxSave({ id: st.editingId, fields: fields }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { msg("err", (r && (r.error || ((r.errors || []).map(function (x) { return x.message; }).join("；")))) || "保存失败"); render(); return; }
    var t = r.ticket;
    st.editingId = null;
    await refresh();
    if (r.autoBooked) {
      msg("ok", t.id + " 判绿：四道关没有告警，已直接入账（" + spaceName(t.space) + "）。");
    } else {
      var ws = (t.rules || []).filter(function (x) { return x.level === t.color; }).map(function (x) { return x.code; });
      msg(t.color === "red" ? "err" : "", t.id + " 已保存，判" + colorWord(t.color) + "：" + (t.color === "red" ? "处理清单" : t.color === "yellow" ? "待认领" : "可入账") + "（" + ws.join("、") + "）");
    }
    render();
  }

  async function decide(id, action, note) {
    var r = null;
    try { r = await H.inboxDecide({ id: id, action: action, note: note || "" }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { msg("err", (r && r.error) || "操作没成功"); render(); return; }
    st.confirmId = null;
    var words = { book: "已入账", return: "已退回（不进单，留档）", reject: "已剔除（留档，可放回）", reopen: "已放回待认领，重新判定" };
    msg("ok", r.ticket.id + " " + (words[action] || action));
    await refresh();
    render();
  }

  async function openFile(id) {
    var r = null;
    try { r = await H.inboxOpen(id); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (r && !r.ok) { msg("err", r.error || "打不开原件"); render(); }
  }

  /* ---------------- v0.2.24 过筛列表点文件名 → 弹窗看原票 ---------------- */
  var pvSeq = 0, pvPdfP = null;
  function pvClose() {
    pvSeq++;
    var m = $("ibxPv");
    if (m && m.parentNode) m.parentNode.removeChild(m);
    document.removeEventListener("keydown", pvKey, true);
  }
  function pvKey(ev) { if (ev.key === "Escape") { ev.preventDefault(); pvClose(); } }
  function pvLoadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error("加载不了 " + src)); };
      document.head.appendChild(s);
    });
  }
  function pvLoadPdfjs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (pvPdfP) return pvPdfP;
    pvPdfP = (async function () {
      if (!window.pdfjsWorker) await pvLoadScript("../vendor/pdfjs/pdf.worker.js");
      if (!window.pdfjsLib) await pvLoadScript("../vendor/pdfjs/pdf.js");
      if (!window.pdfjsLib) throw new Error("pdf.js 没加载上");
      return window.pdfjsLib;
    })();
    pvPdfP.catch(function () { pvPdfP = null; });
    return pvPdfP;
  }
  async function pvOpen(file) {
    if (!file) return;
    pvClose();
    var my = ++pvSeq;
    var mask = document.createElement("div");
    mask.id = "ibxPv";
    mask.className = "ibx-pv-mask";
    mask.innerHTML = '<div class="ibx-pv" role="dialog" aria-modal="true">' +
      '<div class="ibx-pv-hd"><b id="ibxPvName">原票预览</b>' +
      '<span class="ibx-pv-tools"><button type="button" class="btn-ghost" data-act="inbox-pv-sys" data-file="' + esc(file) + '">用系统程序打开</button>' +
      '<button type="button" class="btn-ghost" id="ibxPvClose" data-act="inbox-pv-close">关闭</button></span></div>' +
      '<div class="ibx-pv-bd" id="ibxPvBd"><p class="ibx-pv-tip">正在打开原票…</p></div></div>';
    document.body.appendChild(mask);
    document.addEventListener("keydown", pvKey, true);
    mask.addEventListener("mousedown", function (ev) { if (ev.target === mask) pvClose(); });
    var r = null;
    try { r = await H.folderScanPreview(file); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (my !== pvSeq || !$("ibxPv")) return;
    var nm = $("ibxPvName"), bd = $("ibxPvBd");
    if (nm) nm.textContent = (r && r.name) || "原票预览";
    if (!r || !r.ok) {
      if (bd) bd.innerHTML = '<p class="ibx-pv-err">' + esc((r && r.error) || "打不开这个文件") + '。可以点右上角「用系统程序打开」看原件。</p>';
      return;
    }
    if (r.kind === "image") {
      if (bd) bd.innerHTML = '<img class="ibx-pv-img" alt="原票" src="data:' + esc(r.mime || "image/png") + ';base64,' + r.b64 + '">';
      return;
    }
    if (bd) bd.innerHTML = '<p class="ibx-pv-tip">正在打开 PDF 原票…</p>';
    try {
      var lib = await pvLoadPdfjs();
      if (my !== pvSeq || !$("ibxPv")) return;
      var bin = atob(r.b64), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var doc = await lib.getDocument({ data: bytes, isEvalSupported: false }).promise;
      if (my !== pvSeq || !$("ibxPv")) return;
      var maxP = Math.min(doc.numPages, 4);
      bd.innerHTML = "";
      for (var p = 1; p <= maxP; p++) {
        if (my !== pvSeq) return;
        var page = await doc.getPage(p);
        var w0 = page.getViewport({ scale: 1 }).width || 640;
        var scale = Math.min(2.2, Math.max(0.6, 640 / w0));
        var vp = page.getViewport({ scale: scale });
        var cv = document.createElement("canvas");
        cv.className = "ibx-pv-page";
        var dpr = window.devicePixelRatio || 1;
        cv.width = Math.floor(vp.width * dpr);
        cv.height = Math.floor(vp.height * dpr);
        cv.style.width = Math.floor(vp.width) + "px";
        cv.style.height = Math.floor(vp.height) + "px";
        var ctx = cv.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
        }
        bd.appendChild(cv);
      }
      if (doc.numPages > maxP) {
        var more = document.createElement("p");
        more.className = "ibx-pv-tip";
        more.textContent = "这份 PDF 共 " + doc.numPages + " 页，这里只预览前 " + maxP + " 页；看全份点右上角「用系统程序打开」。";
        bd.appendChild(more);
      }
    } catch (e) {
      if (my !== pvSeq || !$("ibxPv")) return;
      if (bd) bd.innerHTML = '<p class="ibx-pv-err">PDF 没画出来（' + esc(String((e && e.message) || e).slice(0, 80)) + '）。可以点右上角「用系统程序打开」看原件。</p>';
    }
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener("click", function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
    if (!el) return;
    var act = el.getAttribute("data-act") || "";
    if (act.indexOf("inbox-") !== 0) return;
    var id = el.getAttribute("data-id") || "";

    if (act === "inbox-scan") { ev.preventDefault(); doDeliver(); return; }
    if (act === "inbox-scan-pv") { ev.preventDefault(); pvOpen(el.getAttribute("data-file") || ""); return; }
    if (act === "inbox-pv-close") { ev.preventDefault(); pvClose(); return; }
    if (act === "inbox-pv-sys") { ev.preventDefault(); var pvF = el.getAttribute("data-file") || ""; if (pvF && H.folderScanOpen) H.folderScanOpen(pvF); return; }
    if (act === "inbox-scan-close") { ev.preventDefault(); st.scan = null; render(); return; }
    if (act === "inbox-scan-import") { ev.preventDefault(); doScanImport(); return; }
    if (act === "inbox-new") { ev.preventDefault(); doNew(); return; }
    if (act === "inbox-filter") { ev.preventDefault(); st.filter = el.getAttribute("data-f") || "all"; st.editingId = null; st.confirmId = null; render(); return; }
    if (act === "inbox-edit") { ev.preventDefault(); st.editingId = id; st.confirmId = null; st.msg = { kind: "", text: "" }; render(); return; }
    if (act === "inbox-cancel") { ev.preventDefault(); st.editingId = null; st.confirmId = null; render(); return; }
    if (act === "inbox-save") { ev.preventDefault(); doSave(); return; }
    if (act === "inbox-book") { ev.preventDefault(); st.confirmId = id; st.editingId = null; render(); return; }
    if (act === "inbox-book-no") { ev.preventDefault(); st.confirmId = null; render(); return; }
    if (act === "inbox-book-yes") {
      ev.preventDefault();
      var noteEl = $("ibxOvNote");
      decide(id, "book", noteEl ? noteEl.value : "");
      return;
    }
    if (act === "inbox-return") { ev.preventDefault(); decide(id, "return"); return; }
    if (act === "inbox-reject") { ev.preventDefault(); decide(id, "reject"); return; }
    if (act === "inbox-reopen") { ev.preventDefault(); decide(id, "reopen"); return; }
    if (act === "inbox-open") { ev.preventDefault(); openFile(id); return; }
  });

  document.addEventListener("keydown", function (ev) {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    var t = ev.target;
    if (!t || !t.getAttribute || t.getAttribute("data-act") !== "inbox-scan-pv") return;
    ev.preventDefault();
    pvOpen(t.getAttribute("data-file") || "");
  });

  document.addEventListener("change", function (ev) {
    var t = ev.target;
    if (!t || !t.id) return;
    if (t.id === "ibxBuyerSel") {
      var k = t.value;
      var box = $("ibxEditor");
      if (!box) return;
      var sp = (st.profile && st.profile.spaces && st.profile.spaces[k]) || null;
      if (!sp) return;
      var e = sp.entity || {};
      var nEl = box.querySelector('[data-f="buyer_name"]');
      var tEl = box.querySelector('[data-f="buyer_tax"]');
      if (nEl) nEl.value = e.name || "";
      if (tEl) tEl.value = String(e.tax_id || "").toUpperCase();
    }
  });

  document.addEventListener("input", function (ev) {
    var t = ev.target;
    if (!t || !t.id) return;
    if (t.id === "ibxNote") {
      var cnt = $("ibxNoteCnt");
      if (cnt) cnt.textContent = String(t.value || "").length + " / " + (t.getAttribute("maxlength") || 80) + " 字";
    }
  });

  window.PDZInbox = { enter: enter, setSpace: setSpace, refresh: async function () { await refresh(); render(); }, state: function () { return st; } };
})();
