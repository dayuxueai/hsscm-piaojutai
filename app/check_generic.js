"use strict";
/**
 * R48 构建期检查：产品代码 / 默认配置 / 模板文案 / 报错提示里不得出现具体公司名、税号、人名、银行账号。
 *   - 启发式 1：18 位统一社会信用代码形态（1 位数字 + 1 位类别字母 + 6 位区划 + 10 位码）
 *   - 启发式 2：中文公司全称形态（…有限公司 / …有限责任公司 …）
 *   - 外部黑名单：.build/forbidden.txt（一行一个词，仅本地存在，不进仓库）——试点用户的公司名/人名放这里
 * 检查的只是产品代码；profiles/*.json 是用户配置包，不在此列。
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const APP = path.join(ROOT, "app");
const files = ["main.js", "preload.js", "config.js", "presets.js", "profile.js", "profile_store.js", "print_html.js", "print_butler.js", "inbox.js", "ledger.js", "reconcile.js", "report.js", "xlsx.js", "renderer/index.html", "renderer/setup.js", "renderer/inbox.js", "renderer/ledger.js", "renderer/print.js", "renderer/reconcile.js", "renderer/report.js", "renderer/feed.json"]
  .map((f) => path.join(APP, f))
  .filter((f) => fs.existsSync(f));

let forbidden = [];
const fbFile = path.join(ROOT, ".build", "forbidden.txt");
if (fs.existsSync(fbFile)) {
  forbidden = fs.readFileSync(fbFile, "utf8").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
}

const USCC = /(?<![0-9A-Z])[0-9][1-9A-GY][0-9]{6}[0-9A-Z]{10}(?![0-9A-Z])/g;
const COMPANY = /[\u4e00-\u9fa5]{2,12}(?:有限责任公司|股份有限公司|集团有限公司|有限公司)/g;

const hits = [];
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  text.split(/\r?\n/).forEach((line, i) => {
    const rel = path.relative(ROOT, file) + ":" + (i + 1);
    for (const m of line.match(USCC) || []) hits.push(rel + "  疑似统一社会信用代码：" + m);
    for (const m of line.match(COMPANY) || []) hits.push(rel + "  疑似公司全称：" + m);
    for (const w of forbidden) if (line.indexOf(w) >= 0) hits.push(rel + "  命中黑名单词「" + w + "」");
  });
}

if (hits.length) {
  console.error("R48 检查未通过：产品代码里出现了具体公司信息（应移到 profiles/ 配置包）：");
  for (const h of hits) console.error("  " + h);
  process.exit(1);
}
console.log("R48 检查通过：扫描 " + files.length + " 个产品文件，未发现具体公司名 / 税号" + (forbidden.length ? "（黑名单 " + forbidden.length + " 词）" : ""));
