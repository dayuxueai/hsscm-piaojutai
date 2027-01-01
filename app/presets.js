"use strict";

/**
 * 通用预设（产品内置，所有用户共用）。
 *
 * 硬约束（设计稿第二十二章 / R48）：
 *   本文件以及产品代码、默认配置、模板文案中，不得出现任何具体公司名、税号、人名、银行账号。
 *   那不是「预设」，那是某个用户的配置——放在外部配置包里（profiles/*.json，可导入导出）。
 */

const SCHEMA_VERSION = 1;

// 两个空间的产品固定名（通用角色名，不含公司名，不给改名）。
const SPACE_KEYS = ["personal", "company"];
const SPACE_NAMES = { personal: "个人报销", company: "一人公司" };
const SPACE_ROLE = {
  personal: "向任职公司报销差旅费、招待费等个人垫付的费用",
  company: "自己公司/一人公司的账：垫付费用报销 + 往来进销存"
};

// 通用票种（参考池，用户可增删）
const TICKET_TYPES = ["餐饮票", "住宿票", "过路费票", "加油票", "销售发票", "其他票据"];

// 用途参考池（以银行转账用途为母本，四组去重后 41 项）。不是强制项，用户可增删改。
const PURPOSE_GROUPS = [
  {
    code: "A",
    label: "采购与经营支出",
    items: ["采购货款", "服务费", "工程款", "租赁费", "运费", "水电费", "通讯费", "保证金", "日常经营费用"]
  },
  {
    code: "B",
    label: "费用报销与人工",
    items: ["日常报销费用", "差旅费", "交通费", "餐费", "办公费", "会议费", "报刊费", "垫付资金", "律师费", "制片费", "医药费", "奖助学金"]
  },
  {
    code: "C",
    label: "资金往来（非费用）",
    items: ["代收货款", "资金退还", "投资退款", "投资赎回收款", "个人投资本金和收益", "个人债券产权转让收益", "个人继承赠予款项", "拆迁补偿款", "保险理赔保费退还", "案件款", "个人纳税退还", "个人贷款转存", "公积金", "退学费"]
  },
  {
    code: "D",
    label: "销售与结算",
    items: ["小件商品销售收入", "农副产品销售收入", "柜台销售结算款", "网上交易款", "银联资金清算", "证券结算金期货保证金"]
  }
];

const PURPOSE_POOL = (() => {
  const seen = new Set();
  const out = [];
  for (const g of PURPOSE_GROUPS) {
    for (const it of g.items) {
      if (!seen.has(it)) { seen.add(it); out.push(it); }
    }
  }
  return out;
})();

// 通用置顶（用户首次启动时可一键沿用，再按自己的习惯拖前 10 个）
const GENERIC_TOP_PURPOSES = ["办公费", "采购货款", "运费", "餐费", "差旅费", "交通费", "日常报销费用", "垫付资金"];

// 票种 → 预选用途（扫进来先猜、人工确认）；null = 不猜，必填
const GENERIC_TICKET_TO_PURPOSE = {
  "餐饮票": { personal: "餐费", company: "餐费" },
  "住宿票": { personal: "住宿", company: "差旅费" },
  "过路费票": { personal: "过路费", company: "交通费" },
  "加油票": { personal: "加油", company: "交通费" },
  "销售发票": { personal: null, company: null },
  "其他票据": { personal: null, company: null }
};

// 备注（详情）：默认上限 80 汉字，格式「用途-对象-期间[-关键单号]」
const DEFAULT_NOTE = {
  max_chars: 80,
  format: "用途-对象-期间[-关键单号]",
  // 必填组（说了才知道是什么钱）：缺「对象+事由」两要素 → 黄
  required_purposes: ["餐费", "运费", "日常报销费用", "日常经营费用", "垫付资金", "代收货款", "差旅费", "会议费", "工程款", "资金退还", "律师费", "其他"]
};

// 打印默认模板：A4 横向 2×2 四等分，发票锚右下，左上留粘贴位，格间虚线裁剪线
// 2027-01-01 16:35 二改（大鱼「按原图就超框了」）：四边安全线提到 8mm、票面宽随之为 110mm。
//   4.1mm 版只比驱动报的可打印边界（3.98/3.98/4.02/2.84）多 0.08mm，打印软件一取整就判超框 → 裁边或自动缩到 ~93% 并平移；
//   8mm 版比最大边界 4.02 多近 4mm（也比喷墨机常见的 5mm 下边距多 3mm）→ 打印方式选「实际大小 / 原图 100%」不报超框、照原尺寸出。
const DEFAULT_PRINT = {
  mode: "reimburse-grid",          // reimburse-grid | single | custom
  paper: "A4",
  orientation: "landscape",        // 锁定横向
  page_mm: { width: 297, height: 210 },
  grid: { cols: 2, rows: 2 },
  // 格内边距 8mm = 安全线（WPS 默认页边距 3.98/3.98/4.02/2.84 → 取最大 4.02 再留 ~4mm 余量，四边对称）
  cell_padding_mm: 8,
  invoice: {
    width_mm: 110,
    // 用 PDF 实际页宽算高度，不写死；这里只是排版的参考比例（宽:高 ≈ 1.5:1）
    aspect: 1.5,
    anchor: "bottom-right",
    // 距右/下 8mm：与骨架安全线同值（比打印机默认可打印边界大 ~4mm，打印选原图 100% 不超框）
    offset_right_mm: 8,
    offset_bottom_mm: 8
  },
  // 粘贴位：左上角留贴发票的空白区（大鱼 2027-01-01 01:51 定）；距格边 = cell_padding_mm（8）
  paste_box: { corner: "top-left", width_mm: 25, height_mm: 15 },
  // 票面与粘贴位净距的提醒阈值（mm）：默认 110mm 宽时净距 0.67mm，定版后不再每次弹提醒；
  // 再往大调（>110.7mm）才提示余量过小（8mm 边距 + 25×15 粘贴位下，1.5:1 票最大 111mm 宽）
  paste_warn_mm: 0.5,
  cut_line: { width_mm: 0.2, style: "dashed", corner_marks: true },
  // 票面下方不印任何备注/角标（大鱼 2027-01-01 13:53 定：只排版、单纯打印）；字段清空，旧配置里带 fields 也不再渲染
  corner_label: { enabled: false, position: "bottom-left", size_pt: 8, fields: [] }
};

// 阈值默认（可在配置里改；真实样本再校准）
const DEFAULT_THRESHOLDS = {
  // 未收/待付：超过预计收付日 3 个工作日 → 黄条；超过 15 个工作日 → 红条
  overdue_yellow_workdays: 3,
  overdue_red_workdays: 15,
  // 流水匹配：金额相等 + 对方匹配 + 发生日期落在窗口内
  match_date_window_days: 3,
  // 流水滞后提醒：距上次导入超过 N 天 → 灰标/提醒
  statement_stale_days: 7
};

/** 默认（通用）配置骨架：只含通用预设，不含任何具体公司信息。 */
function defaultProfile() {
  const spaces = {};
  for (const key of SPACE_KEYS) {
    spaces[key] = {
      enabled: key === "company",
      entity: {
        name: "",
        tax_id: "",
        address: "",
        phone: "",
        banks: []
      },
      duty: [],
      purposes: PURPOSE_POOL.slice(),
      top_purposes: GENERIC_TOP_PURPOSES.slice(),
      note: { max_chars: DEFAULT_NOTE.max_chars }
    };
  }
  return {
    schema_version: SCHEMA_VERSION,
    profile_id: "default",
    label: "通用预设",
    updated_at: "",
    spaces,
    ticket_types: TICKET_TYPES.slice(),
    ticket_to_purpose: JSON.parse(JSON.stringify(GENERIC_TICKET_TO_PURPOSE)),
    note: JSON.parse(JSON.stringify(DEFAULT_NOTE)),
    print: JSON.parse(JSON.stringify(DEFAULT_PRINT)),
    thresholds: JSON.parse(JSON.stringify(DEFAULT_THRESHOLDS))
  };
}

module.exports = {
  SCHEMA_VERSION,
  SPACE_KEYS,
  SPACE_NAMES,
  SPACE_ROLE,
  TICKET_TYPES,
  PURPOSE_GROUPS,
  PURPOSE_POOL,
  GENERIC_TOP_PURPOSES,
  GENERIC_TICKET_TO_PURPOSE,
  DEFAULT_NOTE,
  DEFAULT_PRINT,
  DEFAULT_THRESHOLDS,
  defaultProfile
};
