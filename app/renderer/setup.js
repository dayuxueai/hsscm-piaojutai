/* 票搭子 v0.2 · 配置向导（首次启动向导 5 步）+ 工作台配置区 + 打印页入口（渲染层）
   依赖：index.html 暴露的 window.__pdz（showView/fitWindow）；preload 暴露的 window.piaodazi（profile* / printDoc）。 */
(function () {
  "use strict";
  var H = window.piaodazi || null;
  var B = window.__pdz || null;
  if (!H || !B || !H.profileGet) return;

  var PS = null;   // 通用预设（主进程下发）
  var DEF = null;  // 默认配置骨架
  var cur = { profile: null };
  var wiz = { active: false, p: null, step: 1 };
  var dismissed = false;
  var taxTimer = {};

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function trim(s) { return String(s == null ? "" : s).replace(/^\s+|\s+$/g, ""); }
  function wmsg(id, kind, text) {
    var el = $(id);
    if (!el) return;
    el.className = "wiz-msg" + (kind ? " " + kind : "");
    el.textContent = text || "";
  }
  function fmtErrors(list) {
    return (list || []).map(function (e) { return (e && (e.message || e.error)) || String(e); }).join("；");
  }
  function setFoot(text) {
    var el = $("wsFootNote");
    if (el) el.textContent = text || "";
  }
  function firstEnabled() {
    return (wiz.p && wiz.p.spaces.company.enabled) ? "company" : "personal";
  }

  /* ---------------- 配置结构兜底（老配置/导入包缺字段时补齐，不丢已有内容） ---------------- */
  function ensureShape(p) {
    p.spaces = p.spaces || {};
    PS.SPACE_KEYS.forEach(function (k) {
      var sp = p.spaces[k] || (p.spaces[k] = {});
      if (typeof sp.enabled !== "boolean") sp.enabled = false;
      sp.entity = sp.entity || {};
      var e = sp.entity;
      ["name", "tax_id", "address", "phone", "legal_rep"].forEach(function (f) {
        if (typeof e[f] !== "string") e[f] = e[f] == null ? "" : String(e[f]);
      });
      if (!Array.isArray(e.banks)) e.banks = [];
      if (!Array.isArray(sp.duty)) sp.duty = [];
      if (!Array.isArray(sp.purposes) || !sp.purposes.length) sp.purposes = (PS.PURPOSE_POOL || []).slice();
      if (!Array.isArray(sp.top_purposes)) sp.top_purposes = [];
      sp.note = sp.note || {};
      if (!(Number(sp.note.max_chars) >= 10 && Number(sp.note.max_chars) <= 200)) sp.note.max_chars = 80;
    });
    if (!Array.isArray(p.ticket_types) || !p.ticket_types.length) p.ticket_types = (PS.TICKET_TYPES || []).slice();
    p.note = p.note || {};
    if (!(Number(p.note.max_chars) >= 10 && Number(p.note.max_chars) <= 200)) p.note.max_chars = 80;
    if (!p.print) p.print = clone(DEF.print);
    if (!p.label) p.label = "我的配置";
    return p;
  }

  /* ---------------- 进入工作台：读配置；没有配置就按 R49 拉起首次启动向导 ---------------- */
  async function enter() {
    if (!PS) {
      try {
        var pr = await H.profilePresets();
        if (pr && pr.ok) { PS = pr.presets; DEF = pr.defaultProfile; }
      } catch (e) {}
    }
    if (!PS || !DEF) return;
    var r = null;
    try { r = await H.profileGet(); } catch (e) { r = null; }
    try { if (typeof refreshBackupBtn === "function") refreshBackupBtn(); } catch (e9) {}
    if (r && r.ok && r.profile) {
      cur.profile = r.profile;
      renderWsConfig();
      return;
    }
    cur.profile = null;
    renderWsConfig();
    if (r && r.ok === false && !wiz.active && !dismissed) {
      openWizard(null);
      wmsg("wizMsg1", "err", "本机配置读不出来：" + fmtErrors(r.errors) + "。可以从通用预设重新开始，或导入一份配置包。");
      return;
    }
    if (!wiz.active && !dismissed) openWizard(null);
  }

  /* ---------------- 向导：打开 / 切步 ---------------- */
  function openWizard(profile, startStep) {
    if (!PS || !DEF) return;
    var p = profile ? clone(profile) : clone(DEF);
    if (!profile) { p.profile_id = "user"; p.label = "我的配置"; p.updated_at = ""; }
    ensureShape(p);
    wiz.p = p;
    wiz.step = Math.max(1, Math.min(5, startStep || 1));
    wiz.active = true;
    $("wizTitle").textContent = profile ? "配置向导（修改）" : "首次启动向导";
    var ex = $("wizExisting");
    if (cur.profile) {
      ex.hidden = false;
      $("wizExistingText").textContent = "「" + (cur.profile.label || "未命名") + "」" +
        (cur.profile.updated_at ? " · 更新于 " + String(cur.profile.updated_at).slice(0, 16).replace("T", " ") : "");
    } else {
      ex.hidden = true;
    }
    ["wizMsg1", "wizMsg2", "wizMsg3", "wizMsg4", "wizMsg5"].forEach(function (id) { wmsg(id, "", ""); });
    B.showView("setup");
    renderStep();
  }

  function renderStep() {
    var s = wiz.step;
    for (var i = 1; i <= 5; i++) $("wizStep" + i).hidden = i !== s;
    var dots = $("wizSteps").children;
    for (var j = 0; j < dots.length; j++) dots[j].className = (j + 1 < s) ? "done" : (j + 1 === s ? "on" : "");
    $("wizBack").hidden = s === 1;
    $("wizNext").hidden = s === 1;
    $("wizNext").textContent = s === 5 ? "完成并保存" : "下一步";
    if (s === 2) renderStep2();
    if (s === 3) { renderEntities(); wireSmartDrop(); }
    if (s === 4) renderStep4();
    if (s === 5) renderStep5();
    B.fitWindow();
  }
  function gotoStep(n) { wiz.step = Math.max(1, Math.min(5, n)); renderStep(); }

  /* ---------------- 第 2 步：认门 ---------------- */
  function renderStep2() {
    PS.SPACE_KEYS.forEach(function (k) {
      var on = !!wiz.p.spaces[k].enabled;
      var cb = $("sg-" + k), card = $("sgCard-" + k);
      if (cb) cb.checked = on;
      if (card) card.className = "sg-card" + (on ? " on" : "");
    });
  }
  function validateStep2() {
    if (!wiz.p.spaces.personal.enabled && !wiz.p.spaces.company.enabled) {
      wmsg("wizMsg2", "err", "两扇门至少开一扇；两扇都不用就不必填了。");
      return false;
    }
    return true;
  }

  /* ---------------- 第 3 步：主体建档 ---------------- */
  function bankRowHtml(k, i, b) {
    b = b || {};
    return '<div class="bank-row">' +
      '<input data-bank="bank" data-space="' + k + '" data-idx="' + i + '" placeholder="开户行名称" maxlength="60" value="' + esc(b.bank || "") + '">' +
      '<input data-bank="account" data-space="' + k + '" data-idx="' + i + '" placeholder="账号" maxlength="40" value="' + esc(b.account || "") + '">' +
      '<button type="button" class="mini-btn del" data-act="wiz-bank-del" data-space="' + k + '" data-idx="' + i + '">删掉</button>' +
      '</div>';
  }

  function renderEntities() {
    var h = "";

    PS.SPACE_KEYS.forEach(function (k) {
      var sp = wiz.p.spaces[k], e = sp.entity;
      if (!sp.enabled) {
        h += '<div class="ent" style="opacity:.6"><b>' + esc(PS.SPACE_NAMES[k]) + '（未启用）</b><span class="lb">第 2 步里没开这扇门，这里不用填。</span></div>';
        return;
      }
      var banks = Array.isArray(e.banks) ? e.banks : (e.banks = []);
      h += '<div class="ent" data-space="' + k + '">' +
        '<b>' + esc(PS.SPACE_NAMES[k]) + '</b><span class="lb">' + esc(PS.SPACE_ROLE[k] || "") + '</span>' +
        '<div class="fld"><label>主体全称 *</label><input data-ent="name" data-space="' + k + '" value="' + esc(e.name || "") + '" placeholder="营业执照上的全称" maxlength="60" autocomplete="off"></div>' +
        '<div class="fld"><label>统一社会信用代码 *</label><input data-ent="tax_id" data-space="' + k + '" value="' + esc(e.tax_id || "") + '" placeholder="18 位，字母数字" maxlength="18" autocomplete="off"><small>' + (e.tax_id ? "" : "填完自动校验校验位") + '</small></div>' +
        '<div class="fld-row">' +
          '<div class="fld"><label>法定代表人（选填）</label><input data-ent="legal_rep" data-space="' + k + '" value="' + esc(e.legal_rep || "") + '" maxlength="20" autocomplete="off"></div>' +
          '<div class="fld"><label>开票电话（选填）</label><input data-ent="phone" data-space="' + k + '" value="' + esc(e.phone || "") + '" maxlength="30" autocomplete="off"></div>' +
        '</div>' +
        '<div class="fld"><label>地址（选填）</label><input data-ent="address" data-space="' + k + '" value="' + esc(e.address || "") + '" maxlength="80" autocomplete="off"></div>' +
        '<p class="wiz-sub" style="margin-top:6px">开户行及账号<small>选填，开专票时才用；要么都填，要么都空</small></p>' +
        '<div data-banks="' + k + '">' + banks.map(function (b, i) { return bankRowHtml(k, i, b); }).join("") + '</div>' +
        '<button type="button" class="mini-btn" data-act="wiz-bank-add" data-space="' + k + '">＋ 加一个开户行</button>' +
        '</div>';
    });
    $("wizEntities").innerHTML = h;
    PS.SPACE_KEYS.forEach(function (k) {
      var sp = wiz.p.spaces[k];
      if (sp.enabled && trim(sp.entity.tax_id)) checkTax(k);
    });
  }

  function checkTax(k) {
    clearTimeout(taxTimer[k]);
    taxTimer[k] = setTimeout(async function () {
      var sp = wiz.p.spaces[k];
      if (!sp || !sp.entity) return;
      var code = trim(sp.entity.tax_id).toUpperCase();
      sp.entity.tax_id = code;
      var el = document.querySelector('#wizEntities .fld input[data-ent="tax_id"][data-space="' + k + '"]');
      if (!el) return;
      var box = el.parentNode, small = box.querySelector("small");
      if (!code) { box.className = "fld"; if (small) small.textContent = "填完自动校验校验位"; return; }
      var r = null;
      try { r = await H.checkUscc(code); } catch (e) { r = null; }
      var cur2 = document.querySelector('#wizEntities .fld input[data-ent="tax_id"][data-space="' + k + '"]');
      if (!cur2 || cur2.parentNode !== box) return;
      if (r && r.ok) { box.className = "fld ok"; if (small) small.textContent = "✓ 校验位通过"; }
      else { box.className = "fld err"; if (small) small.textContent = (r && r.error) || "税号校验不通过"; }
    }, 250);
  }

  async function validateStep3() {
    var p = wiz.p, errs = [];
    for (var i = 0; i < PS.SPACE_KEYS.length; i++) {
      var k = PS.SPACE_KEYS[i], sp = p.spaces[k];
      if (!sp.enabled) continue;
      var e = sp.entity, nm = PS.SPACE_NAMES[k];
      e.name = trim(e.name); e.tax_id = trim(e.tax_id).toUpperCase();
      e.legal_rep = trim(e.legal_rep || ""); e.phone = trim(e.phone || ""); e.address = trim(e.address || "");
      if (!e.name) errs.push("「" + nm + "」主体全称没填");
      var uc = null;
      try { uc = await H.checkUscc(e.tax_id); } catch (er) { uc = { ok: false, error: "校验没成功" }; }
      if (!uc || !uc.ok) errs.push("「" + nm + "」" + ((uc && uc.error) || "税号校验不通过"));
      var banks = [], bankBad = false;
      (e.banks || []).forEach(function (b, idx) {
        var bk = trim(b && b.bank), ac = trim(b && b.account);
        if (!bk && !ac) return;
        if (!bk || !ac) { bankBad = true; errs.push("「" + nm + "」第 " + (idx + 1) + " 个开户行：" + (bk ? "账号没填" : "开户行没填") + "（要么都填，要么都空）"); return; }
        banks.push({ bank: bk, account: ac });
      });
      // 有不完整的行时先别覆盖，不然用户补完账号后再点下一步就丢了刚填的开户行
      if (!bankBad) e.banks = banks;
    }
    if (errs.length) { wmsg("wizMsg3", "err", errs.join("；")); B.fitWindow(); return false; }
    wmsg("wizMsg3", "", "");
    return true;
  }

  /* ---------------- 第 4 步：票种与用途清单 ---------------- */
  function renderStep4() {
    var p = wiz.p;
    var missingDefaults = (PS.TICKET_TYPES || []).filter(function (t) { return p.ticket_types.indexOf(t) < 0; });
    $("wizTicketTypes").innerHTML = p.ticket_types.map(function (t) {
      return '<button type="button" class="chip on" data-act="wiz-ticket-off" data-t="' + esc(t) + '">' + esc(t) + ' ×</button>';
    }).join("") + '<span style="font-size:11.5px;color:#9AA3AF;align-self:center">点 × 移出；至少留一项</span>';

    var h = "";
    if (missingDefaults.length) {
      h += '<div class="chip-box" style="margin:0 0 8px"><span style="font-size:12px;color:#8A93A0;align-self:center">误点 × 移出的默认票种，点一下就加回来：</span>' +
        missingDefaults.map(function (t) { return '<button type="button" class="chip" data-act="wiz-ticket-restore" data-t="' + esc(t) + '">＋ ' + esc(t) + '</button>'; }).join("") +
        '<button type="button" class="chip" data-act="wiz-ticket-reset" style="border-color:#C7D6F0;color:#2563EB">全部恢复默认票种</button></div>';
    }
    PS.SPACE_KEYS.forEach(function (k) {
      var sp = p.spaces[k];
      if (!sp.enabled) return;
      var tops = sp.top_purposes || [];
      var poolAll = (sp.purposes && sp.purposes.length ? sp.purposes : PS.PURPOSE_POOL).slice();
      h += '<p class="wiz-sub">「' + esc(PS.SPACE_NAMES[k]) + '」置顶用途 <small>已置顶 ' + tops.length + ' 项：点 × 移出，点下面的加进来</small></p>';
      h += '<div class="chips" data-top="' + k + '">' + (tops.length ? tops.map(function (t) {
        return '<button type="button" class="chip on" data-act="wiz-top-del" data-space="' + k + '" data-t="' + esc(t) + '">' + esc(t) + ' ×</button>';
      }).join("") : '<span style="font-size:12px;color:#9AA3AF">还没置顶（不选也行，词表里的照样能选）</span>') + '</div>';
      var rest = poolAll.filter(function (t) { return tops.indexOf(t) < 0; });
      h += '<div class="chip-box" data-pool="' + k + '">' + rest.map(function (t) {
        return '<button type="button" class="chip" data-act="wiz-top-add" data-space="' + k + '" data-t="' + esc(t) + '">＋ ' + esc(t) + '</button>';
      }).join("") + '</div>';
    });
    $("wizTopWrap").innerHTML = h;
    $("wizNoteMax").value = (p.spaces[firstEnabled()].note || {}).max_chars || 80;
  }

  function addTicketType() {
    var inp = $("wizTicketNew");
    var t = trim(inp.value);
    if (!t) { wmsg("wizMsg4", "err", "先填票种名字再点添加。"); return; }
    if (wiz.p.ticket_types.indexOf(t) >= 0) { wmsg("wizMsg4", "err", "「" + t + "」已经在票种里了。"); return; }
    wiz.p.ticket_types.push(t);
    inp.value = "";
    wmsg("wizMsg4", "", "");
    renderStep4();
    B.fitWindow();
  }
  function removeTicketType(t) {
    if (wiz.p.ticket_types.length <= 1) { wmsg("wizMsg4", "err", "票种至少留一项（可用「其他票据」兜底）。"); return; }
    wiz.p.ticket_types = wiz.p.ticket_types.filter(function (x) { return x !== t; });
    wmsg("wizMsg4", "", "");
    renderStep4();
    B.fitWindow();
  }
  function restoreTicketType(t) {
    if (!t) return;
    if (wiz.p.ticket_types.indexOf(t) >= 0) return;
    wiz.p.ticket_types.push(t);
    wmsg("wizMsg4", "", "已加回「" + t + "」。");
    renderStep4();
    B.fitWindow();
  }
  function resetTicketTypes() {
    var custom = wiz.p.ticket_types.filter(function (t) { return (PS.TICKET_TYPES || []).indexOf(t) < 0; });
    wiz.p.ticket_types = (PS.TICKET_TYPES || []).slice().concat(custom);
    wmsg("wizMsg4", "ok", "已恢复全部默认票种（你自加的票种也保留）。");
    renderStep4();
    B.fitWindow();
  }
  /* ---- 主体建档智能填写（v0.2.17）---- */
  function smartTarget() {
    var keys = PS.SPACE_KEYS.filter(function (k) { return wiz.p.spaces[k].enabled; });
    for (var i = 0; i < keys.length; i++) {
      var e = wiz.p.spaces[keys[i]].entity;
      if (!trim(e.name) && !trim(e.tax_id)) return keys[i]; // 优先还没填的空间
    }
    return keys[0];
  }
  /* 拖拽识别（v0.2.19，大鱼反馈「拖动放入再识别没有设计进去」）：
     营业执照照片直接拖进智能卡任意位置 → 取文字放进文本框；也支持拖入纯文本。 */
  function wireSmartDrop() {
    var card = $("wizSmartCard");
    if (!card || card.dataset.dropWired) return;
    card.dataset.dropWired = "1";
    ["dragenter", "dragover"].forEach(function (evn) {
      card.addEventListener(evn, function (e) { e.preventDefault(); card.classList.add("dragging"); });
    });
    ["dragleave", "drop"].forEach(function (evn) {
      card.addEventListener(evn, function () { card.classList.remove("dragging"); });
    });
    card.addEventListener("drop", async function (e) {
      e.preventDefault();
      var dt = e.dataTransfer;
      if (!dt) return;
      // 文件拖入：取第一张图片走 OCR
      var f = dt.files && dt.files[0];
      if (f) {
        if (!/\.(png|jpe?g|bmp|webp)$/i.test(f.name || "")) { wmsg("wizMsgSmart", "err", "拖进来的是「" + (f.name || "文件") + "」，不是图片。只认 PNG / JPG / BMP 照片。"); return; }
        await ocrImageFile(f.path);
        return;
      }
      // 纯文本拖入：放进文本框
      var text = dt.getData && dt.getData("text/plain");
      if (text && trim(text)) { $("wizSmartText").value = trim(text); wmsg("wizMsgSmart", "", "文字已放进下面的框，核对一下，然后点「识别并填入表单」。"); }
    });
  }
  async function ocrImageFile(path) {
    if (!path) { wmsg("wizMsgSmart", "err", "这个拖入的图片读不了路径，请用「点这里选图片」。"); return; }
    wmsg("wizMsgSmart", "", "识别中，几秒钟…");
    try {
      var o = await H.smartfillOcr(path);
      if (!o || !o.ok) { wmsg("wizMsgSmart", "err", (o && o.error) || "识别失败。"); return; }
      $("wizSmartText").value = o.text;
      wmsg("wizMsgSmart", "", "图里的文字取出来了。检查一遍，错了直接改，然后点「识别并填入表单」。");
    } catch (e2) { wmsg("wizMsgSmart", "err", "识别失败：" + e2.message); }
    B.fitWindow();
  }
  async function pickAndOcr() {
    wmsg("wizMsgSmart", "", "选图后开始识别（用的是 Windows 自带识别，不上传）…");
    var r = null;
    try { r = await H.smartfillPickImage(); } catch (e) { r = { ok: false, error: e.message }; }
    if (r && r.canceled) { wmsg("wizMsgSmart", "", ""); return; }
    if (!r || !r.ok) { wmsg("wizMsgSmart", "err", (r && r.error) || "选图失败。"); return; }
    await ocrImageFile(r.path);
  }
  async function smartApply() {
    var ta = $("wizSmartText");
    var text = trim(ta.value);
    if (!text) { wmsg("wizMsgSmart", "err", "先粘贴文字或选图，再识别填入。"); return; }
    var parsed = null;
    try { parsed = await H.smartfillParse(text); } catch (e) { parsed = null; }
    if (!parsed || !parsed.ok || !parsed.parsed) { wmsg("wizMsgSmart", "err", "解析失败，请手动填写。"); return; }
    var pd = parsed.parsed;
    if (!pd.found_count) { wmsg("wizMsgSmart", "err", "没认出任何字段。检查文字是否完整（名称、统一社会信用代码、法定代表人、地址），改一改再试；或者直接手动填。"); return; }
    var k = smartTarget();
    if (!k) { wmsg("wizMsgSmart", "err", "第 2 步还没启用任何空间。"); return; }
    var r = applyParsedFields(k, pd);
    if (r.filledKeys.length) {
      wmsg("wizMsgSmart", "ok", "已按你确认的文本填入「" + PS.SPACE_NAMES[k] + "」：" + r.filledKeys.map(function (x) { return FIELD_NAMES[x]; }).join("、") + "。下面表单里<b>逐项核对</b>，不对的直接改；没认出的项自己补。");
    } else {
      wmsg("wizMsgSmart", "", "字段都已填过（没有覆盖）；不放心就逐项核对一遍。");
    }
    B.fitWindow();
  }
  function applyParsedFields(k, pd) {
    var e = wiz.p.spaces[k].entity;
    var keys = ["name", "tax_id", "legal_rep", "address", "phone"];
    var filledKeys = [], skipped = [];
    keys.forEach(function (key) {
      var v = pd[key];
      if (!v) return;
      if (trim(e[key])) { skipped.push(key); return; }
      e[key] = v;
      filledKeys.push(key);
    });
    renderEntities();
    return { filledKeys: filledKeys, skipped: skipped };
  }
  var FIELD_NAMES = { name: "主体全称", tax_id: "统一社会信用代码", legal_rep: "法定代表人", address: "地址", phone: "开票电话" };

  function topChange(space, text, add) {
    var sp = wiz.p.spaces[space];
    if (!sp) return;
    var i = sp.top_purposes.indexOf(text);
    if (add) {
      if (i < 0) sp.top_purposes.push(text);
      if (sp.purposes.indexOf(text) < 0) sp.purposes.push(text);
    } else if (i >= 0) {
      sp.top_purposes.splice(i, 1);
    }
    renderStep4();
    B.fitWindow();
  }

  function validateStep4() {
    var p = wiz.p;
    if (!Array.isArray(p.ticket_types) || !p.ticket_types.length) {
      wmsg("wizMsg4", "err", "票种至少留一项（可用「其他票据」兜底）。");
      return false;
    }
    var n = parseInt($("wizNoteMax").value, 10);
    if (!(n >= 10 && n <= 200)) {
      wmsg("wizMsg4", "err", "备注上限填 10–200 之间的整数（默认 80）。");
      return false;
    }
    PS.SPACE_KEYS.forEach(function (k) {
      p.spaces[k].note = p.spaces[k].note || {};
      p.spaces[k].note.max_chars = n;
      var sp = p.spaces[k], seen = {};
      sp.top_purposes = (sp.top_purposes || []).filter(function (t) {
        t = trim(t);
        if (!t || seen[t]) return false;
        seen[t] = 1;
        return true;
      });
      sp.top_purposes.forEach(function (t) { if (sp.purposes.indexOf(t) < 0) sp.purposes.push(t); });
    });
    p.note = p.note || {};
    p.note.max_chars = n;
    var seenT = {};
    p.ticket_types = p.ticket_types.map(trim).filter(function (t) {
      if (!t || seenT[t]) return false;
      seenT[t] = 1;
      return true;
    });
    wmsg("wizMsg4", "", "");
    return true;
  }

  /* ---------------- 第 5 步：打印模板 ---------------- */
  function printSummaryHtml(pr) {
    var inv = pr.invoice || {}, pb = pr.paste_box || {}, cl = pr.corner_label || {}, cut = pr.cut_line || {}, g = pr.grid || {};
    var page = pr.page_mm || { width: 297, height: 210 };
    var rows = [
      "<b>纸</b>：A4 横向 " + page.width + "×" + page.height + "mm ｜ " + (g.cols || 2) + "×" + (g.rows || 2) + " 四等分（版心缩到纸中间：每格版面 136×91mm，印出约 126.8×84.8mm）｜ 格内边距 " + (pr.cell_padding_mm == null ? 4.1 : pr.cell_padding_mm) + "mm",
      "<b>票面</b>：宽 " + inv.width_mm + "mm（等比约 " + (inv.width_mm / (inv.aspect || 1.5)).toFixed(1) + "mm 高；印出约 " + (Math.round(inv.width_mm * 0.9323 * 10) / 10) + "mm 宽），锚右下（距右 " + inv.offset_right_mm + "mm、距下 " + inv.offset_bottom_mm + "mm），不缩小",
      "<b>粘贴位</b>：左上角留白 " + pb.width_mm + "×" + pb.height_mm + "mm（距左 / 上各 " + (pr.cell_padding_mm == null ? 4.1 : pr.cell_padding_mm) + "mm）——打印时不印框、不印字、什么都不印",
      "<b>票面下方</b>：不印任何备注/角标——只排版、单纯打印",
      "<b>裁剪线</b>：格间 " + (cut.width_mm || 0.2) + "mm 虚线 + 四角十字（收在版心 4.1mm 安全线内）",
      "<b>打印</b>：纸张方向选「横向」、打印方式选「实际大小 / 100%」、页边距用默认（不用改）；四格沿纸中线 148.5 / 105mm 对称（版心已按实测可打印区缩进补偿）"
    ];
    return rows.map(function (s) { return "<div>" + s + "</div>"; }).join("");
  }
  function renderStep5() {
    $("wizPrintSummary").innerHTML = printSummaryHtml(wiz.p.print);
  }

  /* ---------------- 保存 ---------------- */
  async function finish() {
    var btn = $("wizNext");
    if (btn.disabled) return;
    btn.disabled = true;
    wmsg("wizMsg5", "", "正在保存配置…");
    var r = null;
    try { r = await H.profileSave(wiz.p); } catch (e) { r = { ok: false, errors: [{ message: "保存失败（" + ((e && e.message) || e) + "）" }] }; }
    btn.disabled = false;
    if (r && r.ok) {
      cur.profile = r.profile || wiz.p;
      wiz.active = false;
      dismissed = false;
      B.showView("main");
      return;
    }
    wmsg("wizMsg5", "err", "保存被拦下：" + fmtErrors((r && r.errors) || []));
    B.fitWindow();
  }

  async function goNext() {
    if (wiz.step === 2) { if (!validateStep2()) { B.fitWindow(); return; } gotoStep(3); return; }
    if (wiz.step === 3) { var ok = await validateStep3(); if (!ok) return; gotoStep(4); return; }
    if (wiz.step === 4) { if (!validateStep4()) { B.fitWindow(); return; } gotoStep(5); return; }
    if (wiz.step === 5) { await finish(); return; }
  }

  /* ---------------- 第 1 步：导入 / 新建 ---------------- */
  async function importProfile() {
    wmsg("wizMsg1", "", "请选择配置包文件…");
    var r = null;
    try { r = await H.profileImport(); } catch (e) { r = { ok: false, errors: [{ message: "导入失败（" + ((e && e.message) || e) + "）" }] }; }
    if (r && r.canceled) { wmsg("wizMsg1", "", ""); return; }
    if (!r || !r.ok) { wmsg("wizMsg1", "err", "导入被拒绝：" + fmtErrors((r && r.errors) || [])); B.fitWindow(); return; }
    wiz.p = ensureShape(clone(r.profile));
    gotoStep(2);
    wmsg("wizMsg2", "ok", "已导入「" + (r.file || "配置包") + "」" + ((r.warnings && r.warnings.length) ? "（有 " + r.warnings.length + " 条提醒）" : "") + "，下面逐项核对，不对的地方当场改。");
  }
  function startNew() {
    wiz.p = clone(DEF);
    wiz.p.profile_id = "user";
    wiz.p.label = "我的配置";
    wiz.p.updated_at = "";
    ensureShape(wiz.p);
    gotoStep(2);
  }

  async function refreshBackupBtn() {
    try {
      var r = await H.profileBackupInfo();
      var btn = document.getElementById("wsRestoreBackup");
      if (!btn) return;
      if (r && r.ok && r.exists) {
        btn.disabled = false;
        btn.textContent = "恢复上次自动备份" + (r.updated_at ? "（" + String(r.updated_at).slice(0, 16).replace("T", " ") + "）" : "");
      } else {
        btn.disabled = true;
        btn.textContent = "恢复上次自动备份（暂无）";
      }
    } catch (e) { /* 忽略 */ }
  }
  async function restoreBackupFlow() {
    var r = null;
    try { r = await H.profileRestoreBackup(); } catch (e) { r = { ok: false, errors: [{ message: e.message }] }; }
    if (!r || !r.ok) { setFoot("恢复失败：" + ((r && r.errors && r.errors[0] && r.errors[0].message) || "未知原因")); return; }
    setFoot("已恢复到上次自动备份（" + ((r.profile && r.profile.updated_at) || "").slice(0, 16).replace("T", " ") + "）。改坏了随时再恢复；要改内容点「打开配置向导」。");
    try { await refreshWs(); } catch (e2) {}
    refreshBackupBtn();
  }

  /* ---------------- 打印页 / 导出 ---------------- */
  async function doPrint(kind) {
    var msgId = wiz.active ? "wizMsg5" : null;
    var waitTxt = "正在生成 PDF…";
    if (msgId) wmsg(msgId, "", waitTxt); else setFoot(waitTxt);
    var prof = wiz.active ? wiz.p : cur.profile;
    var r = null;
    try {
      r = await H.printDoc({ kind: kind === "calibration" ? "calibration" : "sample", profile: prof || undefined, open: !window.__PDZ_NO_OPEN });
    } catch (e) {
      r = { ok: false, error: "生成失败（" + ((e && e.message) || e) + "）" };
    }
    var txt;
    if (r && r.ok) {
      txt = "已生成" + (kind === "calibration" ? "试印校准页" : "示例拼版") + " PDF：" + r.path +
        (r.opened ? "（已用系统看图/阅读器打开，按 Ctrl+P 打印：打印方式选「实际大小 / 100%」，页边距用默认不用改）" : "");
    } else {
      txt = "生成失败：" + ((r && (r.error || fmtErrors(r.errors))) || "未知原因");
    }
    if (msgId) wmsg(msgId, r && r.ok ? "ok" : "err", txt); else setFoot(txt);
    B.fitWindow();
  }

  async function doExport() {
    var p = wiz.active ? wiz.p : cur.profile;
    if (!p) { setFoot("还没有配置可导出：先打开配置向导完成配置。"); return; }
    var r = null;
    try { r = await H.profileExport(p); } catch (e) { r = { ok: false, errors: [{ message: String((e && e.message) || e) }] }; }
    if (r && r.ok) setFoot("已导出配置包：" + r.path);
    else if (r && r.canceled) setFoot("已取消导出。");
    else setFoot("导出失败：" + fmtErrors((r && r.errors) || []));
  }

  /* ---------------- 工作台配置区 ---------------- */
  function renderWsConfig() {
    var slot = $("wsConfig");
    if (!slot) return;
    var p = cur.profile;
    if (!p) {
      slot.innerHTML = '<div class="ws-note">还没有配置：点下面的「打开配置向导」开始填公司信息，几分钟就能填完。</div>';
      return;
    }
    var h = '<div class="ws-grid" style="margin-top:16px">';
    PS.SPACE_KEYS.forEach(function (k) {
      var sp = p.spaces[k] || {}, e = sp.entity || {};
      var tops = sp.top_purposes || [];
      h += '<div class="ws-space"><div class="hd"><b>' + esc(PS.SPACE_NAMES[k]) + '</b>' +
        '<span class="tag' + (sp.enabled ? "" : " off") + '">' + (sp.enabled ? "已启用" : "未启用") + '</span></div>' +
        (sp.enabled
          ? '<p>' + esc(e.name || "（未填主体）") + '<br>' + esc(e.tax_id || "") + '</p><p>置顶：' + esc(tops.slice(0, 5).join("、") || "（未设）") + (tops.length > 5 ? " 等 " + tops.length + " 项" : "") + '</p>'
          : '<p>这扇门没开，可随时在配置向导里开启。</p>') +
        '</div>';
    });
    h += '</div>';
    var pr = p.print || {}, g = pr.grid || {}, iv = pr.invoice || {}, pb = pr.paste_box || {};
    h += '<div class="ws-note">打印模板：A4 横向 ' + (g.cols || 2) + '×' + (g.rows || 2) + ' · 票面宽 ' + iv.width_mm + 'mm（不缩小）· 左上留白 ' + pb.width_mm + '×' + pb.height_mm + 'mm 粘贴位（打印不印任何东西）· 票面下不印备注/角标<br>票种 ' + (p.ticket_types || []).length + ' 类 · 备注上限 ' + (((p.spaces[firstEnabled()] || {}).note || {}).max_chars || 80) + ' 字 · 配置「' + esc(p.label || "") + '」</div>';
    slot.innerHTML = h;
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener("click", function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
    if (!el) return;
    var act = el.getAttribute("data-act") || "";
    if (act.indexOf("wiz-") !== 0 && act.indexOf("print-") !== 0 && act !== "ws-export" && act !== "ws-import") return;

    if (act === "wiz-cancel") {
      ev.preventDefault();
      dismissed = true;
      wiz.active = false;
      B.showView("main");
      return;
    }
    if (act === "wiz-import") { ev.preventDefault(); importProfile(); return; }
    if (act === "wiz-new") { ev.preventDefault(); startNew(); return; }
    if (act === "wiz-edit-current") { ev.preventDefault(); if (cur.profile) openWizard(cur.profile, 2); return; }
    if (act === "wiz-open") { ev.preventDefault(); openWizard(cur.profile); return; }
    if (act === "wiz-back") { ev.preventDefault(); gotoStep(wiz.step - 1); return; }
    if (act === "wiz-next") { ev.preventDefault(); goNext(); return; }
    if (act === "wiz-ticket-add") { ev.preventDefault(); addTicketType(); return; }
    if (act === "wiz-ticket-restore") { ev.preventDefault(); restoreTicketType(el.getAttribute("data-t") || ""); return; }
    if (act === "wiz-ticket-reset") { ev.preventDefault(); resetTicketTypes(); return; }
    if (act === "wiz-smart-pick") { ev.preventDefault(); pickAndOcr(); return; }
    if (act === "wiz-smart-apply") { ev.preventDefault(); smartApply(); return; }
    if (act === "wiz-ticket-off") { ev.preventDefault(); removeTicketType(el.getAttribute("data-t") || ""); return; }
    if (act === "wiz-top-add") { ev.preventDefault(); topChange(el.getAttribute("data-space"), el.getAttribute("data-t") || "", true); return; }
    if (act === "wiz-top-del") { ev.preventDefault(); topChange(el.getAttribute("data-space"), el.getAttribute("data-t") || "", false); return; }
    if (act === "wiz-bank-add") {
      ev.preventDefault();
      var k = el.getAttribute("data-space");
      var e = wiz.p.spaces[k].entity;
      if (!Array.isArray(e.banks)) e.banks = [];
      e.banks.push({ bank: "", account: "" });
      renderEntities();
      B.fitWindow();
      return;
    }
    if (act === "wiz-bank-del") {
      ev.preventDefault();
      var k2 = el.getAttribute("data-space"), idx = parseInt(el.getAttribute("data-idx"), 10);
      var b = wiz.p.spaces[k2].entity.banks;
      if (Array.isArray(b) && idx >= 0) b.splice(idx, 1);
      renderEntities();
      B.fitWindow();
      return;
    }
    if (act === "print-calibration") { ev.preventDefault(); doPrint("calibration"); return; }
    if (act === "print-sample") { ev.preventDefault(); doPrint("sample"); return; }
    if (act === "ws-export") { ev.preventDefault(); doExport(); return; }
    if (act === "ws-restore-backup") { ev.preventDefault(); restoreBackupFlow(el); return; }
    if (act === "ws-import") { ev.preventDefault(); openWizard(cur.profile); importProfile(); return; }
  });

  document.addEventListener("input", function (ev) {
    var t = ev.target;
    if (!t || !t.getAttribute || !wiz.active || !wiz.p) return;
    var ent = t.getAttribute("data-ent");
    if (ent) {
      var k = t.getAttribute("data-space"), sp = wiz.p.spaces[k];
      if (!sp) return;
      var v = t.value;
      if (ent === "tax_id") {
        v = v.toUpperCase();
        if (t.value !== v) t.value = v;
      }
      sp.entity[ent] = v;
      if (ent === "tax_id") checkTax(k);
      return;
    }
    var bk = t.getAttribute("data-bank");
    if (bk) {
      var k2 = t.getAttribute("data-space"), idx = parseInt(t.getAttribute("data-idx"), 10);
      var arr = wiz.p.spaces[k2] && wiz.p.spaces[k2].entity.banks;
      if (Array.isArray(arr) && arr[idx]) arr[idx][bk] = t.value;
      return;
    }
    if (t.id === "wizNoteMax") {
      var n = parseInt(t.value, 10);
      if (n >= 10 && n <= 200) {
        PS.SPACE_KEYS.forEach(function (k3) {
          wiz.p.spaces[k3].note = wiz.p.spaces[k3].note || {};
          wiz.p.spaces[k3].note.max_chars = n;
        });
        wiz.p.note = wiz.p.note || {};
        wiz.p.note.max_chars = n;
      }
    }
  });

  document.addEventListener("change", function (ev) {
    var t = ev.target;
    if (!t || !t.id || !wiz.active || !wiz.p) return;
    if (t.id === "sg-personal" || t.id === "sg-company") {
      var key = t.id === "sg-personal" ? "personal" : "company";
      var other = key === "personal" ? "company" : "personal";
      if (!t.checked && !wiz.p.spaces[other].enabled) {
        t.checked = true;
        wmsg("wizMsg2", "err", "两扇门至少要开一扇；两扇都不用就不必填了。");
        return;
      }
      wmsg("wizMsg2", "", "");
      wiz.p.spaces[key].enabled = t.checked;
      renderStep2();
      B.fitWindow();
    }
  });

  window.PDZSetup = {
    enter: enter,
    open: function () { openWizard(cur.profile); },
    state: function () { return { active: wiz.active, step: wiz.step, profile: cur.profile }; }
  };
})();
