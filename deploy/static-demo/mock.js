// 演示模式：拦截 /v1 请求，用内置合成数据响应；不连接任何后端
(function () {
  const realFetch = window.fetch.bind(window);   // 先保存原始 fetch，避免被自身覆盖后递归
  // 演示账号：与 config.yaml 的登录账号保持同名同角色，口令不校验（离线包无后端）
  const accounts = [
    { username: "inspector", display_name: "复核员·陈小满", role: "operator" },
    { username: "leader", display_name: "班组长·方一舟", role: "safety" },
    { username: "engineer", display_name: "工程师·林知远", role: "engineer" },
    { username: "admin", display_name: "管理员·吴清和", role: "admin" },
    { username: "viewer", display_name: "参观者·访客", role: "viewer" },
  ];
  const content = window.DEMO_CONTENT || { facts: [], rules: [], taskPayload: {} };   // 精简业务内容包
  // 演示库：全部为合成样例，仅用于界面演示；规则来自脱敏后的访谈事实
  const db = {
    tasks: {},                                                       // 任务
    wiki: content.rules.map((r, i) => ({ ...r, status: "published", version: 1, owner: "admin",
             created_at: "2026-12-16T09:0" + i + ":00Z" })),          // 4 篇已发布作业规则
    audit: content.rules.map((r, i) => ({ created_at: "2026-12-16T09:0" + i + ":00Z",
             action: "publish", slug: r.slug, role: "admin", version: 1 })),   // 发布审计
    mem: [{ layer: "semantic", text: "取消事件同步延迟 12 分钟，提示需回显数据截止时间", fact_refs: ["f31"], conflict: false }],   // 记忆
    scans: [],                                                        // 判定
    dispositions: [],                                                 // 处置
    dedupes: 0,                                                       // 去重次数
  };

  const demoCases = [
    { biz_id: "W26-1001", sku: "SKU-A-500", spec: "500ml", zone: "A1", note: "" },
    { biz_id: "W26-1002", sku: "SKU-A-550", spec: "550ml", zone: "A1", note: "" },
    { biz_id: "W26-1003", sku: "SKU-B-1L", spec: "1L", zone: "B2", note: "" },
    { biz_id: "W26-1004", sku: "SKU-C-200", spec: "200g", zone: "C1", note: "客户要求换 250g，口头沟通未落单" },
    { biz_id: "W26-1005", sku: "SKU-D-2P", spec: "2 件装", zone: "D1", note: "" },
    { biz_id: "W26-1006", sku: "SKU-A-500", spec: "500ml", zone: "A2", note: "" },
  ];
  const demoContexts = {
    "W26-1001": { biz_id: "W26-1001", sku: "SKU-A-500", spec: "500ml", neighbor_specs: [], cancelled: false, system_available: true, data_asof: "2026-12-16 09:00" },
    "W26-1002": { biz_id: "W26-1002", sku: "SKU-A-550", spec: "550ml", neighbor_specs: ["500ml"], cancelled: false, system_available: true, data_asof: "2026-12-16 09:00" },
    "W26-1003": { biz_id: "W26-1003", sku: "SKU-B-1L", spec: "1L", neighbor_specs: ["750ml"], cancelled: true, system_available: true, data_asof: "2026-12-16 09:00" },
    "W26-1004": { biz_id: "W26-1004", sku: "SKU-C-200", spec: "200g", neighbor_specs: ["250g"], cancelled: false, system_available: true, note_text: "客户要求换 250g，口头沟通未落单", note_attached: false, data_asof: "2026-12-16 09:00" },
    "W26-1005": { biz_id: "W26-1005", sku: "SKU-D-2P", spec: "2 件装", neighbor_specs: [], cancelled: false, system_available: false, data_asof: "2026-12-16 09:00" },
    "W26-1006": { biz_id: "W26-1006", sku: "SKU-A-500", spec: "500ml", neighbor_specs: ["500ml"], cancelled: false, system_available: true, data_asof: "2026-12-16 09:00" },
  };

  const ok = (data, status = 200) => ({ ok: true, status, json: async () => ({ ok: true, data, error: null }) });   // 成功响应
  const err = (status, code, msg) => ({ ok: false, status, json: async () => ({ ok: false, data: null, error: { code, msg } }) });   // 失败响应
  const id = (p) => p + "-" + Math.random().toString(16).slice(2, 10);   // 生成编号
  const now = () => new Date().toISOString();                            // 当前时间
  const role = (opts) => (opts.headers && (opts.headers["X-Role"] || opts.headers["x-role"])) || "viewer";   // 读取角色

  function evaluate(ctx) {                                                // 规则判定（对应后端 R1–R4）
    const reasons = [];                                                   // 理由集合
    if (!ctx.system_available) reasons.push({ rule_id: "R4", message: "关键系统不可用，已转人工，请记录原因与接手人", fact_refs: ["f44", "f35"] });
    if (ctx.cancelled) reasons.push({ rule_id: "R2", message: "该单已取消，请暂停并交波次计划员核对（状态可能滞后，截止 " + (ctx.data_asof || "未提供") + "）", fact_refs: ["f11", "f31"] });
    if (ctx.spec && (ctx.neighbor_specs || []).some((s) => s !== ctx.spec)) reasons.push({ rule_id: "R1", message: "同系列相邻货位存在不同规格，请核对包装与规格字段", fact_refs: ["f10"] });
    if (ctx.note_text && !ctx.note_attached) reasons.push({ rule_id: "R3", message: "该单的说明只存在于便签或群消息，未随单据交接", fact_refs: ["f14", "f23"] });
    const holds = reasons.filter((r) => ["R2", "R4"].includes(r.rule_id));   // 需要人处置
    return { decision_id: id("dec"), biz_id: ctx.biz_id, level: !reasons.length ? "pass" : (holds.length ? "hold" : "hint"),
             reasons, requires_human: holds.length > 0,
             human_role: holds.some((r) => r.rule_id === "R2") ? "planner" : (holds.length ? "safety" : ""),
             data_asof: ctx.data_asof || "", rule_version: "exec-v1-demo", dedupe: false };
  }

  function designPayload() {                                             // 演示方案
    return {
      pilot_scope: "单仓区 · 相邻货位相似包装 SKU：拣选扫码解释 + 装车核验错配提醒（只提示，不阻断）",
      why: ["两处损害都发生在装车扫码之前（f11）", "提示不改原记录、可一键撤回（f15）", "同时作用于错发率与复核漏扫两条硬线（f02/f42）"],
      interfaces: ["WMS 拣选流水", "OMS 取消事件", "手持终端扫码事件", "只读接入，不回写业务库（f32）"],
      rules: [
        { rule_id: "R1", trigger: "同货位或相邻货位存在同系列不同规格 SKU", output: "并排展示规格差异字段", fallback: "字段缺失不出卡", fact_refs: ["f10"] },
        { rule_id: "R2", trigger: "业务编号存在取消事件且晚于该单可见状态", output: "提示已取消，暂停建议交波次计划员核对", fallback: "显示数据截止时间", fact_refs: ["f11", "f31"] },
        { rule_id: "R3", trigger: "拣选行存在便签或群消息中的非正式说明", output: "说明结构化进单据并随单流转", fallback: "超期标待刷新", fact_refs: ["f14", "f23"] },
        { rule_id: "R4", trigger: "资料缺依据、版本冲突或系统不可用", output: "转人工并记录三要素", fallback: "三要素缺一不予关闭", fact_refs: ["f44"] }],
      acceptance: ["错发率下降（口径已冻结）", "复核漏扫为零", "高位叉车 / 危险品 / 冷链规程未放宽（f42/f40）"],
      stop_conditions: ["触及停止条件即暂停试点，由负责人复盘（f42）", "出现自动审批或写库动作即终止（f41）"],
      boundary: ["不自动操作叉车、不做盘盈盘亏（f05/f52）", "不写业务库、不改货位与库存（f32）", "阻断型拦截须顾明岚与傅景书面批准（f34）"],
      open_questions: ["错发率存在多个数值，以哪一条口径为准？", "完成时点以出库还是正确收货为准？", "拣选与装车对错发的贡献占比未测"],
      fact_refs: ["f00", "f02", "f05", "f10", "f11", "f14", "f15", "f23", "f31", "f32", "f34", "f42", "f44"],
    };
  }

  // 预置一条待签核任务：离线包每次刷新都有完整的 leader/admin 签核演示，不依赖跨页面内存
  db.tasks["task-demo-gate"] = {
    task_id: "task-demo-gate", state: "awaiting_gate", role: "engineer",
    done_steps: ["conflicts", "baseline", "design", "verify"], updated_at: "2026-12-16T09:20:00Z",
    payload: Object.assign({ design: designPayload(), verify: { passed: true, items: [] } }, content.taskPayload),
    gate: { gate_id: "gate-demo", reason: "方案审核通过，进入单仓区并行试点需签核",
            required_roles: ["safety", "admin"], status: "pending", decided_by: "", decided_at: "", note: "" },
    history: [{ step: "verify", at: "2026-12-16T09:20:00Z" }],
  };

  // ---- WMS 报表：与 data/sample 的 18 个库存行、27 个出库行一致，数字在浏览器内按筛选聚合 ----
  const wmsInventory = (window.WMS_DEMO_DATA?.inventory || []).map((row) => ({
    ...row, available: row.on_hand - row.locked,
    risk: row.on_hand - row.locked <= 0 ? "out" : (row.on_hand < row.safety_stock + row.locked ? "low" : "ok"),
  }));
  const wmsOutbound = (window.WMS_DEMO_DATA?.outbound || []).map((row) => ({ ...row, total: 0 }));
  const wmsInvBatch = { batch_id: "inv-demo-offline", kind: "inventory", source: "SYNTHETIC_DEMO",
    filename: "wms_inventory_demo.csv", row_count: wmsInventory.length, created_at: "2026-12-16T13:12:27+00:00", meta: {} };
  const wmsOutBatch = { batch_id: "out-demo-offline", kind: "outbound", source: "SYNTHETIC_DEMO",
    filename: "wms_outbound_demo.csv", row_count: wmsOutbound.length, created_at: "2026-12-16T13:12:27+00:00", meta: {} };

  function wmsKpi(rows, keys) {                                          // 对筛选后的行求和
    const result = {};                                                   // 指标对象
    keys.forEach((key) => { result[key] = rows.reduce((sum, row) => sum + Number(row[key] || 0), 0); });   // 空值按 0
    return result;
  }

  function inventoryReport(params) {                                     // 库存筛选、聚合与分页
    const q = (params.get("q") || "").trim().toLowerCase();              // 关键词
    const category = params.get("category") || "";                       // 分类
    const risk = params.get("risk") || "";                               // 风险
    const filtered = wmsInventory.filter((row) => {
      const hitQ = !q || [row.sku, row.name, row.location].some((value) => String(value).toLowerCase().includes(q));   // 三字段
      return hitQ && (!category || row.category === category) && (!risk || row.risk === risk);   // 全部条件 AND
    });
    const kpis = wmsKpi(filtered, ["on_hand", "locked", "available"]);   // KPI 与筛选同口径
    kpis.sku_count = new Set(filtered.map((row) => row.sku)).size;         // SKU 去重
    kpis.location_rows = filtered.length;                                // 库位行
    kpis.out_rows = filtered.filter((row) => row.risk === "out").length;   // 缺货行
    kpis.low_rows = filtered.filter((row) => row.risk === "low").length; // 低库存行
    kpis.available_rate = kpis.on_hand ? Number((kpis.available / kpis.on_hand).toFixed(4)) : 0;   // 可用率
    const order = { out: 0, low: 1, ok: 2 };                              // 风险排序
    const sorted = [...filtered].sort((a, b) => order[a.risk] - order[b.risk] || a.sku.localeCompare(b.sku));   // 紧急优先
    const limit = Number(params.get("limit") || 50);                      // 分页大小
    const offset = Number(params.get("offset") || 0);                    // 偏移
    const categoryMap = new Map();                                       // 全批分类汇总，不随筛选变化
    wmsInventory.forEach((row) => {
      const item = categoryMap.get(row.category) || { category: row.category, skus: new Set(), on_hand: 0, available: 0 };
      item.skus.add(row.sku); item.on_hand += row.on_hand; item.available += row.available;
      categoryMap.set(row.category, item);
    });
    const categories = [...categoryMap.values()].map((row) => ({ category: row.category,
      sku_count: row.skus.size, on_hand: row.on_hand, available: row.available }))
      .sort((a, b) => b.on_hand - a.on_hand);                             // 现有量降序
    return { empty: false, items: sorted.slice(offset, offset + limit), total: filtered.length,
      kpis, categories, batch: wmsInvBatch };
  }

  function outboundReport(params) {                                      // 出库筛选、趋势与分页
    const dateFrom = params.get("date_from") || "";                       // 开始日期
    const dateTo = params.get("date_to") || "";                           // 结束日期
    const sku = params.get("sku") || "";                                  // 精确 SKU
    const filtered = wmsOutbound.filter((row) => {
      const day = String(row.created_at).slice(0, 10);                   // 业务日期
      return (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo) && (!sku || row.sku === sku);   // 闭区间
    });
    const kpis = wmsKpi(filtered, ["qty", "cancelled", "is_error"]);       // 数量与标记求和
    kpis.lines = filtered.length;                                         // 明细行
    kpis.orders = new Set(filtered.map((row) => row.biz_id)).size;        // 订单去重
    kpis.cancelled_lines = kpis.cancelled;                                // 与后端字段同名
    kpis.error_lines = kpis.is_error;                                     // 与后端字段同名
    kpis.cancel_rate = kpis.lines ? Number((kpis.cancelled_lines / kpis.lines).toFixed(4)) : 0;   // 取消率
    kpis.error_rate = kpis.lines ? Number((kpis.error_lines / kpis.lines).toFixed(4)) : 0;         // 异常率
    const trendMap = new Map();                                           // 按日聚合
    const skuMap = new Map();                                             // 按 SKU 聚合风险
    filtered.forEach((row) => {
      const day = String(row.created_at).slice(0, 10);                    // 日期
      const item = trendMap.get(day) || { day, lines: 0, qty: 0, cancelled: 0, errors: 0 };
      item.lines += 1; item.qty += row.qty; item.cancelled += Number(row.cancelled); item.errors += Number(row.is_error);
      trendMap.set(day, item);
      const risk = skuMap.get(row.sku) || { sku: row.sku, lines: 0, qty: 0, cancelled: 0, errors: 0 };
      risk.lines += 1; risk.qty += row.qty; risk.cancelled += Number(row.cancelled); risk.errors += Number(row.is_error);
      skuMap.set(row.sku, risk);
    });
    const trend = [...trendMap.values()].sort((a, b) => a.day.localeCompare(b.day));   // 日期升序
    const skuRisks = [...skuMap.values()].filter((row) => row.cancelled > 0 || row.errors > 0)
      .sort((a, b) => b.errors - a.errors || b.cancelled - a.cancelled || b.lines - a.lines).slice(0, 8);   // 风险排序
    const sorted = [...filtered].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) ||
      a.biz_id.localeCompare(b.biz_id) || a.line_id.localeCompare(b.line_id));   // 时间倒序
    const limit = Number(params.get("limit") || 50);                      // 分页大小
    const offset = Number(params.get("offset") || 0);                     // 偏移
    return { empty: false, items: sorted.slice(offset, offset + limit), total: filtered.length,
      kpis, trend, sku_risks: skuRisks, batch: wmsOutBatch };
  }

  function wmsInsight(inv, out) {                                         // 离线规则诊断，与后端结论同口径
    const findings = [];                                                  // 发现列表
    const low = inv.items.filter((row) => row.risk !== "ok");              // 库存风险
    if (low.length) findings.push({ title: "库存不足与缺货需先补齐补货口径", severity: low.some((x) => x.risk === "out") ? "critical" : "warning",
      evidence: ["inventory.kpis.out_rows", "inventory.kpis.low_rows", "inventory.items[].available"],
      skus: [...new Set(low.map((x) => x.sku))].slice(0, 6),
      recommendation: "先核对在途、锁定与库位实物；缺货 SKU 暂停按可用量承诺，低库存 SKU 由仓储主管确认补货优先级。", owner: "库存计划员 / 仓储主管" });
    const errors = out.items.filter((row) => row.is_error);                // 异常行
    const spec = [...new Set(errors.filter((x) => String(x.error_type).includes("规格")).map((x) => x.sku))].slice(0, 6);   // 规格
    const qty = [...new Set(errors.filter((x) => String(x.error_type).includes("数量")).map((x) => x.sku))].slice(0, 6);    // 数量
    const cancelled = [...new Set(out.items.filter((x) => x.cancelled).map((x) => x.sku))].slice(0, 6);   // 取消
    if (spec.length) findings.push({ title: "规格错拿集中在相近包装 SKU", severity: "warning",
      evidence: ["outbound.kpis.error_lines", "outbound.items[].error_type"], skus: spec,
      recommendation: "核对相邻货位与包装标签，把这些 SKU 纳入 R1 规格差异提示和首件复核；不得由系统自动改库存。", owner: "复核班组长" });
    if (qty.length) findings.push({ title: "数量类异常需要检查复核与称重环节", severity: "warning",
      evidence: ["outbound.kpis.error_lines", "outbound.items[].qty"], skus: qty,
      recommendation: "按单号+行号回看拣选、复核和装车数量，区分少发、多发与录入错误；先确认分母是否含取消行。", owner: "复核班组长 / 配送站长" });
    if (cancelled.length) findings.push({ title: "取消行仍占用拣选与复核资源", severity: "info",
      evidence: ["outbound.kpis.cancelled_lines", "outbound.kpis.cancel_rate"], skus: cancelled,
      recommendation: "核对 OMS 取消时间与装车侧可见时间，取消单必须记录接手人、原因和确认时间；不要直接计入错发。", owner: "波次计划员" });
    return { summary: `本批库存 ${inv.kpis.sku_count} 个 SKU，缺货库位 ${inv.kpis.out_rows} 个、低库存库位 ${inv.kpis.low_rows} 个；出库 ${out.kpis.lines} 行，人工确认异常 ${out.kpis.error_lines} 行、取消 ${out.kpis.cancelled_lines} 行。Agent 仅依据上述报表给出排查建议，不直接调整库存或审批异常。`,
      findings, questions: ["库存快照时间与 WMS 锁定字段是否同口径？", "出库统计是否应剔除取消行与测试单？"],
      data_quality: ["当前库存来自合成演示批次，不能作为真实补货依据。", "当前出库来自合成演示批次，错误标注仅用于演示统计。",
        "错误率口径=人工确认异常行数/出库明细行数；取消率口径=取消行数/出库明细行数，不等同于订单错发率。"] };
  }

  function metrics() {                                                   // 演示指标
    const scans = db.scans;                                              // 判定
    const holds = scans.filter((d) => d.level === "hold");                // 挂起
    const closed = new Set(db.dispositions.map((x) => x.decision_id));    // 已处置
    const unresolved = holds.filter((d) => !closed.has(d.decision_id));    // 未闭环
    const byRule = {};                                                   // 分规则
    scans.forEach((d) => d.reasons.forEach((r) => { byRule[r.rule_id] = (byRule[r.rule_id] || 0) + 1; }));
    return { scans: scans.length, pass: scans.filter((d) => d.level === "pass").length,
             hints: scans.filter((d) => d.level === "hint").length, holds: holds.length,
             dispositions: db.dispositions.length, unresolved_holds: unresolved.length,
             overdue_holds: unresolved.length, dedupe_hits: db.dedupes,
             closure_rate: holds.length ? Number(((holds.length - unresolved.length) / holds.length).toFixed(3)) : 1.0,
             by_rule: byRule, rule_version: "exec-v1-demo", sources: { synthetic: scans.length } };
  }

  window.fetch = async function (url, opts = {}) {                        // 拦截入口
    const u = new URL(url, location.origin);                             // 解析地址
    if (!u.pathname.startsWith("/v1")) return realFetch(url, opts);       // 非 API 放行
    const path = u.pathname.slice(3);                                     // 去掉 /v1
    const method = (opts.method || "GET").toUpperCase();                  // 方法
    const body = opts.body ? JSON.parse(opts.body) : {};                  // 请求体
    const r = role(opts);                                                 // 角色

    if (path === "/auth/accounts") return ok({ items: accounts, count: accounts.length });   // 演示账号清单
    if (path === "/auth/login" && method === "POST") {                      // 离线登录：不校验口令
      const acc = accounts.find((a) => a.username === (body.username || "").trim()) || accounts[2];
      return ok({ token: "demo-token-" + acc.username, expires_at: now(), user: acc });
    }
    if (path === "/auth/me") {                                             // 会话回显
      const acc = accounts[2];
      return ok({ username: acc.username, role: acc.role, display_name: acc.display_name, expires_at: now() });
    }
    if (path === "/auth/logout" && method === "POST") return ok({ closed: true });   // 退出
    if (path === "/kb/facts" && method === "GET") {                    // 批量访谈依据（按角色过滤）
      const wanted = new Set((u.searchParams.get("ids") || "").split(",").filter(Boolean));
      const items = content.facts.filter((f) => (!wanted.size || wanted.has(f.fact_id)) &&
        (f.roles_visible || []).includes(r));
      return ok({ items, count: items.length });
    }
    const factMatch = path.match(/^\/kb\/facts\/([^/]+)$/);
    if (factMatch && method === "GET") {                              // 单条事实原文
      const fact = content.facts.find((f) => f.fact_id === factMatch[1] &&
        (f.roles_visible || []).includes(r));
      if (!fact) return err(404, "E_SCHEMA", "事实不存在或对当前角色不可见");
      return ok(fact);
    }
    if (path === "/exec/events" && method === "GET") {                 // 最近判定与处置事件
      const limit = Number(u.searchParams.get("limit") || 30);
      const events = [];
      db.scans.slice(-limit).forEach((d) => {
        events.push({ type: "scan", at: d.created_at || new Date().toISOString(),
                      biz_id: d.biz_id, ctx: d.ctx || { sku: "演示 SKU", data_asof: d.data_asof || "" }, decision: d });
        const disp = db.dispositions.find((x) => x.decision_id === d.decision_id);
        if (disp) events.push({ type: "disposition", disposition: disp });
      });
      return ok({ items: events.slice(-limit) });
    }
    if (path === "/demo/scene" && method === "GET") {                    // 三维场景样本与模型状态
      return ok({ warehouse: "远川物流·宁波北仑仓", stations: [
        { id: "pick", name: "拣选区", x: -7.5 }, { id: "check", name: "复核台", x: 0 },
        { id: "dock", name: "装车口", x: 7.5 }, { id: "exception", name: "异常区", x: 0, z: -5.2 }],
        cases: demoCases, rules: [{ id: "R1", name: "规格差异" }, { id: "R2", name: "取消状态" },
        { id: "R3", name: "说明随单" }, { id: "R4", name: "系统不可用" }], model: { provider: "mock" } });
    }
    if (path === "/demo/llm/health") return ok({ provider: "mock", reachable: false, model_present: false });
    if (path === "/demo/warmup" && method === "POST") return ok({ warmed: false, reason: "offline" });
    if (path === "/demo/scan" && method === "POST") {                   // 三维页扫码：复用同一规则评估
      if (!["operator", "engineer", "admin"].includes(r)) return err(403, "E_PERM", "该角色不允许扫码");
      const ctx = demoContexts[body.biz_id] || demoContexts["W26-1001"];
      const decision = evaluate(ctx);
      decision.biz_id = ctx.biz_id; decision.data_asof = ctx.data_asof; decision.created_at = now(); decision.ctx = ctx;
      db.scans.push(decision);
      return ok({ biz_id: ctx.biz_id, zone: "A1", sku: ctx.sku, spec: ctx.spec, decision,
                  explain: { text: decision.reasons.map((x) => x.message).join("；") || "未命中规则，可继续装车",
                             source: "rules", latency_ms: 0 }, elapsed_ms: 1, model: { provider: "mock" } });
    }
    if (path === "/demo/dispose" && method === "POST") {                // 三维页处置
      if (!["operator", "safety", "engineer", "admin"].includes(r)) return err(403, "E_PERM", "该角色不允许处置");
      const target = db.scans.find((d) => d.biz_id === body.biz_id);
      if (!target) return err(400, "E_SCHEMA", "该票还没有判定，请先扫码");
      if (!body.operator || !body.reason) return err(400, "E_HUMAN_REQUIRED", "处置需填写接手人与原因");
      const disp = { decision_id: target.decision_id, action: body.action, operator: body.operator,
                     reason: body.reason, confirmed_at: now() };
      db.dispositions.push(disp);
      return ok({ biz_id: body.biz_id, disposition: disp });
    }
    if (path === "/demo/events" && method === "GET") {                  // 共同波次与三维回放共用摘要
      const items = db.scans.map((d) => {
        const disp = db.dispositions.find((x) => x.decision_id === d.decision_id);
        return { at: d.created_at || now(), biz_id: d.biz_id, level: d.level,
                 decision_id: d.decision_id, rules: (d.reasons || []).map((x) => x.rule_id),
                 requires_human: !!d.requires_human,
                 disposition: disp ? { action: disp.action, operator: disp.operator || "", reason: disp.reason || "" } : null };
      });
      return ok({ items, count: items.length });
    }
    if (path === "/wms/inventory" && method === "GET") return ok(inventoryReport(u.searchParams));   // 库存报表
    if (path === "/wms/outbound" && method === "GET") return ok(outboundReport(u.searchParams));     // 出库报表
    if (path === "/wms/overview" && method === "GET") {                    // 总览组合
      return ok({ inventory: inventoryReport(u.searchParams), outbound: outboundReport(u.searchParams),
        generated_by: r, currency: null, note: "报表不含金额，避免虚构成本与售价" });
    }
    if (path === "/wms/agent/insight" && method === "POST") {             // 离线 Agent 诊断
      const inv = inventoryReport(new URLSearchParams({ limit: "1000" }));   // 全量库存
      const out = outboundReport(new URLSearchParams({ limit: "1000" }));   // 全量出库
      return ok({ ...wmsInsight(inv, out), source: "rules", trace_id: "offline-wms-trace", degraded: false,
        note: "离线演示：规则诊断在浏览器内生成；真实 Harness trace 需运行后端" });
    }
    if (path.startsWith("/wms/import/") && method === "POST") {            // 静态包不能落库
      if (!["engineer", "admin"].includes(r)) return err(403, "E_PERM", "仅工程师或管理员可导入 WMS 批次");
      return err(400, "E_OFFLINE_READONLY", "离线演示包不能保存导入文件；请运行 FastAPI 后端后使用 CSV 导入");
    }
    if (path.startsWith("/wms/export/inventory") && method === "GET") {    // 离线导出当前筛选 CSV
      const reportData = inventoryReport(u.searchParams);                 // 复用同一筛选逻辑
      const safeText = (value) => {                                        // 防止 Excel 公式注入
        const text = String(value ?? "");                                  // 空值转空串
        return /^\s*[=+\-@]/.test(text) ? "'" + text : text;                // 危险前缀加文本引号
      };
      const escapeCsv = (value) => '"' + String(value ?? "").replace(/"/g, '""') + '"';   // 标准 CSV 转义
      const lines = [["SKU", "品名", "分类", "库位", "现有库存", "锁定库存", "可用库存", "安全库存", "风险", "单位", "数据时间"]
        .map(escapeCsv).join(",")];                                        // 中文表头
      reportData.items.forEach((row) => lines.push([safeText(row.sku), safeText(row.name), safeText(row.category),
        safeText(row.location), row.on_hand, row.locked, row.available, row.safety_stock, row.risk,
        safeText(row.unit), safeText(row.updated_at)].map(escapeCsv).join(",")));   // 当前筛选全部行
      const text = "\ufeff" + lines.join("\r\n");                           // BOM + Excel 友好换行
      return { ok: true, status: 200, headers: { "Content-Type": "text/csv; charset=utf-8" },
        blob: async () => new Blob([text], { type: "text/csv;charset=utf-8" }),
        json: async () => ({ ok: false, error: { msg: "CSV 响应不应按 JSON 解析" } }) };   // fetch 模拟文件响应
    }
    if (path === "/health") return ok({ status: "up", env: "demo", model_provider: "mock", trace_dir: "不适用" });
    if (path === "/kb/stats") return ok({ facts: 36, dimensions: { fact: 10, rule: 11, indicator: 5, case: 10 } });
    if (path === "/memory/stats") return ok({ total: db.mem.length, layers: { semantic: db.mem.length }, conflicts: 1 });
    if (path === "/memory/search") return ok({ items: db.mem });
    if (path === "/memory/write") {                                       // 写入记忆
      if (!["engineer", "admin"].includes(r)) return err(403, "E_PERM", "仅工程师或管理员可写入记忆");
      db.mem.push({ layer: body.layer, text: body.text, fact_refs: body.fact_refs || [], conflict: false });
      return ok({ memory_id: id("mem"), conflict: false });
    }
    if (path === "/wiki/pages" && method === "GET") {                      // 页面列表
      const isAdmin = u.searchParams.get("mode") === "admin";             // 模式
      if (isAdmin && !["engineer", "admin"].includes(r)) return err(403, "E_PERM", "仅工程师或管理员可进入编辑模式");
      const pages = isAdmin ? db.wiki : db.wiki.filter((p) => p.status === "published" &&
        (!p.visibility || p.visibility.includes(r)));
      return ok({ count: pages.length, pages });
    }
    if (path === "/wiki/audit") {                                          // 审计
      if (r !== "admin") return err(403, "E_PERM", "仅管理员可查看审计");
      return ok({ entries: db.audit });
    }
    if (path === "/wiki/pages" && method === "POST") {                     // 建草稿
      if (!["engineer", "admin"].includes(r)) return err(403, "E_PERM", "权限不足");
      const page = { slug: body.slug, title: body.title, summary: body.summary || "", body: body.body,
                     dimension: body.dimension, fact_refs: body.fact_refs || [], status: "draft", version: 1 };
      db.wiki.push(page);
      db.audit.push({ created_at: now(), action: "create", slug: page.slug, role: r, version: 1 });
      return ok(page);
    }
    const wikiMatch = path.match(/^\/wiki\/pages\/([^/]+)(?:\/(publish|rollback)\/?(\d+)?)?$/);
    if (wikiMatch) {
      const page = db.wiki.find((p) => p.slug === wikiMatch[1]);
      if (!page) return err(400, "E_SCHEMA", "页面不存在");
      if (!wikiMatch[2]) return ok(page);
      if (r !== "admin") return err(403, "E_PERM", wikiMatch[2] === "publish" ? "签核仅限管理员" : "回滚仅限管理员");
      page.status = wikiMatch[2] === "publish" ? "published" : page.status;
      page.version += 1;
      db.audit.push({ created_at: now(), action: wikiMatch[2], slug: page.slug, role: r, version: page.version });
      return ok(page);
    }
    if (path === "/tasks" && method === "GET") {                           // 最近任务摘要
      const stateFilter = u.searchParams.get("state") || "";
      const items = Object.values(db.tasks).filter((t) => !stateFilter || t.state === stateFilter)
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
        .map((t) => ({ task_id: t.task_id, state: t.state, role: t.role,
                       done_steps: t.done_steps || [], updated_at: t.updated_at || "",
                       gate_status: (t.gate || {}).status || "",
                       gate_reason: (t.gate || {}).reason || "",
                       decided_by: (t.gate || {}).decided_by || "" }));
      return ok({ items, count: items.length });
    }
    if (path === "/tasks" && method === "POST") {                          // 建任务
      if (!["engineer", "admin"].includes(r)) return err(403, "E_PERM", "该角色不允许创建任务");
      const taskId = id("task");
      db.tasks[taskId] = { task_id: taskId, state: "created", role: r, payload: {}, done_steps: [], gate: null,
                           history: [], updated_at: now() };
      return ok(db.tasks[taskId]);
    }
    const taskMatch = path.match(/^\/tasks\/([^/]+)(?:\/(run|gate\/decide))?$/);
    if (taskMatch) {
      const task = db.tasks[taskMatch[1]];
      if (!task) return err(400, "E_SCHEMA", "任务不存在");
      if (!taskMatch[2]) return ok(task);
      if (taskMatch[2] === "run") {                                        // 执行四步
        if (!["engineer", "admin"].includes(r)) return err(403, "E_PERM", "权限不足");
        task.done_steps = ["conflicts", "baseline", "design", "verify"];
        task.payload = { conflicts: { conflicts: [{ kind: "definition", metric: "完成口径", values: ["仓内出库", "站点正确收货"], fact_refs: ["f50", "f53"], question: "完成时点以哪个为准？" }] },
                         baseline: { rows: [], tbd_count: 10 },
                         design: designPayload(),
                         verify: { passed: true, items: [] } };
        task.state = "awaiting_gate";
        task.updated_at = now();
        task.gate = { gate_id: id("gate"), reason: "方案审核通过，进入单仓区并行试点需签核",
                      required_roles: ["safety", "admin"], status: "pending", decided_by: "", decided_at: "", note: "" };
        task.history.push({ step: "verify", at: now() });
        return ok(task);
      }
      if (!["safety", "admin"].includes(r)) return err(403, "E_PERM", "签核仅限安全或管理员");   // 签核
      if (!task.gate || task.gate.status !== "pending") return err(403, "E_HUMAN_REQUIRED", "当前没有待签核项");
      const approve = body.decision === "approve";
      task.gate.status = approve ? "approved" : "rejected";
      task.gate.decided_by = r; task.gate.decided_at = now(); task.gate.note = body.note || "";
      task.state = approve ? "approved" : "rejected";
      task.updated_at = now();
      return ok(task);
    }
    if (path === "/exec/metrics") {
      if (r === "viewer") return err(403, "E_PERM", "当前角色不能读取现场指标");
      return ok(metrics());
    }
    // /exec/events 已在前面按 scan + disposition 事件结构返回，供最近交接表使用
    if (path === "/exec/scan" && method === "POST") {                       // 判定
      if (!["operator", "engineer", "admin"].includes(r)) return err(403, "E_PERM", "该角色不允许扫码判定");
      const ctx = body.ctx || {};
      const decision = evaluate(ctx);
      decision.biz_id = ctx.biz_id || decision.biz_id;
      decision.data_asof = ctx.data_asof || "";
      decision.created_at = now();
      decision.ctx = ctx;
      db.scans.push(decision);
      return ok(decision);
    }
    if (path === "/exec/dispositions" && method === "POST") {               // 处置
      if (!["operator", "safety", "engineer", "admin"].includes(r)) return err(403, "E_PERM", "该角色不允许处置");
      const target = db.scans.find((d) => d.decision_id === body.decision_id);
      if (!target) return err(400, "E_SCHEMA", "判定不存在");
      if (target.requires_human && (!body.operator || !body.reason || !body.confirmed_at)) {
        return err(403, "E_HUMAN_REQUIRED", "挂起单必须提供 operator、reason、confirmed_at");
      }
      db.dispositions.push({ decision_id: body.decision_id, action: body.action,
                             operator: body.operator || "", reason: body.reason || "", confirmed_at: body.confirmed_at || now() });
      return ok({ disposition_id: id("dsp"), decision_id: body.decision_id, action: body.action, closed: true });
    }
    return err(404, "E_NOT_FOUND", "演示模式未实现的接口：" + path);           // 兜底
  };
})();
