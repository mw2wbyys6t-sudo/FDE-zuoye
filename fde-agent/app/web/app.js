// 前端入口：零构建原生 JS，所有数据来自 /v1 接口
const $ = (sel) => document.querySelector(sel);                 // 选择器简写
const KEY_TOKEN = "fde.token";                                  // 登录令牌存储键
const KEY_USER = "fde.user";                                    // 登录用户存储键
const state = { role: "engineer", view: "overview", taskId: "", wikiMode: "user", slug: "", decisionId: "", gateOnly: false }; // 页面状态
const MEMORY_LAYER_NAMES = { working: "当班临时", episodic: "单次交接", semantic: "已核验结论", procedural: "流程规则" }; // 记忆层业务名

// 角色能力矩阵：只负责界面呈现；真正的权限仍由后端各路由二次校验
const ROLE_META = {
  viewer: {
    title: "参观者 · 只读工作台",
    mission: "查看服务、知识与已发布规则，不参与现场判定和任务操作。",
    cards: ["wiki"],
    guide: ["浏览知识库事实与当前角色可见的已发布 Wiki。", "在「记忆与审计」中检索已共享的记忆条目。", "三维场景可旋转查看并回放历史波次，但不能扫码或处置。"],
    shortcuts: [{ view: "wiki", text: "打开知识 Wiki" }, { view: "memory", text: "检索记忆" }],
  },
  operator: {
    title: "复核员 · 现场工作台",
    mission: "执行扫码判定、登记挂起处置，并跟踪自己班组的未闭环票据。",
    cards: ["wiki", "scans", "holds"],
    guide: ["先看待接手异常票：取消单交波次计划员核对，系统中断按上一份只读快照继续，恢复后去重补齐。", "扫码后按提示核对规格、取消状态和随单说明；挂起票必须填接手人、原因、确认时间，不能只写“已转交”。", "方案与签核页只查看方案和进度；三维场景可运行波次、点击红箱登记处置。"],
    shortcuts: [{ view: "exec", text: "进入现场执行" }, { view: "scene", text: "打开三维仿真" }],
  },
  safety: {
    title: "班组长 · 签核与闭环工作台",
    mission: "处理待签核编排、跟进未闭环与超时挂起；不负责建任务和知识编辑。",
    cards: ["wiki", "scans", "holds", "tasks"],
    guide: ["在「方案与签核」点「只看待签核」，核对试点范围、验收口径、停止条件和异常责任人后批准或驳回。", "跟进未闭环与超时异常：先明确实际处理人和下一责任人，对方确认接手后才算交接完成。", "现场页只看闭环指标；新扫码由复核员或工程师完成。三维场景可回放波次并处置挂起票。"],
    shortcuts: [{ view: "tasks", text: "处理待签核任务" }, { view: "exec", text: "查看现场闭环" }],
  },
  engineer: {
    title: "工程师 · 编排与知识工作台",
    mission: "创建并执行编排、核对冲突与方案、维护 Wiki 草稿和工程记忆。",
    cards: ["wiki", "scans", "holds"],
    guide: ["在「方案与签核」新建并执行方案核对，重点处理错发率/完成时点等口径冲突，补齐证据后交班组长签核。", "核对 WMS、OMS、手持终端的数据截止时间与版本；接口中断时标注“暂未更新”，不得当作实时状态。", "Wiki 编辑模式可维护规则草稿，发布与回滚需管理员；扫码验证只做提示，不回写库存或业务库。"],
    shortcuts: [{ view: "tasks", text: "新建并执行任务" }, { view: "wiki", text: "编辑 Wiki 草稿" }, { view: "scene", text: "三维规则验证" }],
  },
  admin: {
    title: "管理员 · 全量运营工作台",
    mission: "拥有编排、现场、知识发布、审计与签核的全部入口。",
    cards: ["wiki", "scans", "holds", "tasks"],
    guide: ["确认试点范围固定为一个仓区，验收同时看错发率下降、复核漏扫为零和安全规程未放宽。", "处理待签核方案、发布作业规则并查看审计；涉及资产变更、对外承诺仍须对应负责人确认。", "跟踪取消延迟、未闭环和超时异常；所有操作保留业务编号、资料版本、人工改动与签核记录。"],
    shortcuts: [{ view: "tasks", text: "任务与签核" }, { view: "wiki", text: "发布 Wiki" }, { view: "memory", text: "查看审计" }],
  },
};

// 判断当前角色是否具备某项能力（与后端路由保持一致）
function can(action) {
  const role = state.role;                                       // 当前角色
  const matrix = {
    taskWrite: ["engineer", "admin"],                           // 创建/执行编排
    gate: ["safety", "admin"],                                  // 人工签核
    scan: ["operator", "engineer", "admin"],                    // 扫码判定
    dispose: ["operator", "safety", "engineer", "admin"],       // 挂起处置
    memoryWrite: ["engineer", "admin"],                          // 写记忆
    wikiEdit: ["engineer", "admin"],                            // 编辑 Wiki 草稿
    wikiPublish: ["admin"],                                     // 发布/回滚
    audit: ["admin"],                                           // 审计
    execMetrics: ["operator", "safety", "engineer", "admin"],   // 现场指标与事件
    reportRead: ["viewer", "operator", "safety", "engineer", "admin"],   // 所有合法岗位可读 WMS 汇总
    wmsImport: ["engineer", "admin"],                          // 仅工程/管理员建立新 CSV 批次
  };
  return (matrix[action] || []).includes(role);                 // 命中即允许
}

// 按 data-roles 统一显隐：导航、按钮、卡片共用一套规则，避免散落 if-else
function applyRole() {
  document.querySelectorAll("[data-roles]").forEach((el) => {   // 所有受限元素
    const allowed = el.dataset.roles.split(",").map((x) => x.trim()).includes(state.role);   // 白名单
    el.classList.toggle("role-denied", !allowed);               // CSS important 隐藏，不与 hidden 冲突
  });
  const meta = ROLE_META[state.role] || ROLE_META.viewer;        // 未知角色按最小权限
  $("#role-title").textContent = meta.title;                    // 工作台标题
  $("#role-mission").textContent = meta.mission;                // 职责说明
  document.querySelectorAll("#overview-cards [data-card]").forEach((card) => {    // 概览卡片
    card.hidden = !meta.cards.includes(card.dataset.card);      // 按角色显示
  });
  // 离线包只打包控制台，不含三维页；过滤掉相关入口与指引，避免出现打不开的链接
  const shortcuts = window.FDE_STATIC_DEMO ? meta.shortcuts.filter((x) => x.view !== "scene") : meta.shortcuts;
  const guides = window.FDE_STATIC_DEMO ? meta.guide.filter((x) => !x.includes("三维")) : meta.guide;
  $("#role-guide").innerHTML = guides.map((x) => `<li>${x}</li>`).join("");   // 操作指引
  $("#role-shortcuts").innerHTML = shortcuts.map((item) =>     // 快捷入口
    `<button class="btn" data-shortcut="${item.view}">${item.text}</button>`).join("");
  document.querySelectorAll("[data-shortcut]").forEach((btn) => {                // 绑定快捷入口
    btn.onclick = () => {                                       // scene 为独立三维页
      if (btn.dataset.shortcut === "scene") { window.open("./scene.html", "_blank", "noopener"); return; }
      switchView(btn.dataset.shortcut);                          // 控制台内切换
    };
  });
  if (window.FDE_STATIC_DEMO) {                                 // 隐藏侧边栏三维链接
    document.querySelectorAll('.nav-link[href="./scene.html"]').forEach((a) => { a.hidden = true; });
  }
  document.querySelectorAll("[data-shortcut-target]").forEach((btn) => {   // 风险卡跳转到方案口径
    btn.onclick = () => switchView(btn.dataset.shortcutTarget);
  });
  // 原因：角色由登录账号绑定，仍显示可编辑下拉会让用户误以为能越权切换
  $("#role-field").hidden = !!getToken();                       // 登录后隐藏角色下拉，仅保留用户标签
}

// 读取登录令牌：登录态的唯一凭据，缺失即需重新登录
function getToken() {
  return localStorage.getItem(KEY_TOKEN) || "";                  // 无令牌返回空串
}

// 清理登录态并回到登录页
function redirectToLogin() {
  localStorage.removeItem(KEY_TOKEN);                            // 清令牌
  localStorage.removeItem(KEY_USER);                             // 清用户信息
  if (!location.pathname.endsWith("/login.html")) {               // 避免登录页自我跳转
    location.replace("./login.html");                             // 跳转登录
  }
}

// 统一请求：优先带登录令牌，演示模式同时保留 X-Role，统一解析 {ok,data,error}
async function api(path, options = {}) {
  const headers = Object.assign({ "X-Role": state.role }, options.headers || {}); // 角色走请求头
  const token = getToken();                                                      // 取令牌
  if (token) headers["Authorization"] = "Bearer " + token;                       // 有登录态则优先用令牌
  if (options.body) headers["Content-Type"] = "application/json";                 // 有体才设类型
  const resp = await fetch("/v1" + path, {                             // 拼接前缀
    method: options.method || "GET",                                   // 默认 GET
    headers,                                                       // 请求头
    body: options.body ? JSON.stringify(options.body) : undefined,     // 序列化
  });
  const payload = await resp.json().catch(() => ({ ok: false, error: { code: "E_PARSE", msg: "响应不是 JSON" } })); // 容错
  if (!payload.ok) {                                                   // 业务失败
    if (resp.status === 401) redirectToLogin();                        // 会话过期直接回登录页
    const err = new Error(payload.error?.msg || "请求失败");            // 组装错误
    err.code = payload.error?.code || "E_UNKNOWN";                     // 错误码
    err.status = resp.status;                                          // HTTP 状态
    throw err;                                                        // 抛出给调用方
  }
  return payload.data;                                                 // 返回业务数据
}

// 顶栏状态与视图切换
function setStatus(text, kind = "") {
  const el = $("#status");                                             // 状态节点
  el.textContent = text;                                               // 文案
  el.className = "status " + kind;                                     // 颜色类
}

function switchView(view) {
  const navBtn = document.querySelector(`.nav-item[data-view="${view}"]`);   // 目标导航
  if (navBtn && navBtn.dataset.roles && !navBtn.dataset.roles.split(",").includes(state.role)) {
    view = "overview";                                                 // 手输或越权调用时回到允许的概览
  }
  state.view = view;                                                   // 记录当前视图
  document.querySelectorAll(".nav-item").forEach((btn) => {            // 导航高亮
    btn.classList.toggle("active", btn.dataset.view === view);
  });
  document.querySelectorAll(".view").forEach((el) => {                 // 视图显隐
    el.classList.toggle("hidden", el.id !== "view-" + view);
  });
  $("#crumbs").textContent = ({ overview: "现场概览", tasks: "方案与签核", wiki: "规则与作业库",
    memory: "交接记忆与审计", exec: "扫码与异常处置", report: "库存与出库报表" })[view];   // 面包屑
  const loaders = { overview: loadOverview, tasks: refreshTask, wiki: loadWiki,
    memory: loadMemory, exec: loadExec, report: loadReport };    // 路由表
  loaders[view]?.();                                                    // 触发加载
}

// 通用摘要行：点击进入对应业务页；data-open-task 供任务编号直接载入
function taskRow(task) {
  const state = TASK_STATE_LABELS[task.state] || task.state;    // 中文状态
  return `<li><button class="ws-row" data-open-task="${task.task_id}" type="button">
    <span class="ws-row-main"><b>${state}</b><small>${task.task_id} · ${String(task.updated_at).slice(5, 16).replace("T", " ")}</small></span>
    <span class="ws-row-side">${task.gate_status === "pending" ? "待人工处理" : "查看详情"} →</span>
  </button></li>`;
}

// 渲染角色专属面板：同一数据在不同岗位只呈现本岗下一步
function renderRoleWorkspace(ctx) {
  const role = state.role;                                       // 当前岗位
  const ws = $("#role-workspace");                               // 面板容器
  ws.dataset.role = role;                                        // 角色主题色
  const tasks = ctx.allTasks || [];                              // 最近方案（所有角色共享）
  const gates = ctx.gates || [];                                 // 待签核（仅签核角色请求）
  const exec = ctx.exec;                                         // 现场指标（部分角色为 null）
  const events = ctx.waveEvents || [];                           // 场景内波次事件
  const main = $("#ws-main");                                    // 主操作区
  const side = $("#ws-side");                                    // 侧栏待办
  $("#ws-mode").textContent = {
    viewer: "只读导览", operator: "现场作业", safety: "签核与升级",
    engineer: "方案生产", admin: "发布与治理",
  }[role] || "协作";

  if (role === "operator") {
    const holds = events.filter((e) => e.requires_human && !e.disposition).slice(-3).reverse();   // 待接手
    $("#ws-title").textContent = "复核员当班台";
    main.innerHTML = `<div class="ws-action-grid">
      <button class="ws-action primary" data-ws-action="scan-cancelled"><b>取消单仍流转</b><span>选择 W26-1003 同类场景，扫码后交波次计划员</span></button>
      <button class="ws-action" data-ws-action="scan-similar"><b>相似包装核对</b><span>对比相邻货位规格，确认后继续，不阻断产线</span></button>
      <button class="ws-action" data-ws-action="scan-system"><b>系统中断处置</b><span>使用最近只读快照，记录接手人与确认时间</span></button>
    </div>`;
    side.innerHTML = `<div class="ws-stat-line"><span>未闭环挂起</span><b>${exec ? exec.unresolved_holds : "—"} 票</b></div>
      <h4>待接手异常票</h4><ul class="ws-todo">${holds.length ? holds.map((e) =>
        `<li><b>${e.biz_id}</b><span>${(e.rules || []).join(" / ") || "人工确认"} · 等待接手</span></li>`).join("")
        : '<li class="hint">当前波次没有待接手挂起票；可在现场页查看全部演示事件。</li>'}</ul>
      <button class="btn primary" data-ws-go="exec">进入手持终端</button>`;
  } else if (role === "safety") {
    $("#ws-title").textContent = "班组长签核与升级台";
    main.innerHTML = `<div class="ws-split-head"><h4>待签核试点方案 · ${gates.length} 份</h4>
      <button class="btn primary" data-ws-action="open-gates">进入签核队列</button></div>
      <ul class="ws-list">${gates.length ? gates.slice(0, 3).map(taskRow).join("")
        : '<li class="hint">暂无待签核方案；可查看最近方案与共同协作看板。</li>'}</ul>`;
    side.innerHTML = `<div class="ws-stat-line"><span>未闭环异常</span><b>${exec ? exec.unresolved_holds : "—"} 票</b></div>
      <div class="ws-stat-line danger"><span>超过 15 分钟</span><b>${exec ? exec.overdue_holds : "—"} 票</b></div>
      <p class="hint">先明确实际接手人；超时未确认的异常升级仓储经理。签核前核对口径、停止条件和证据缺口。</p>
      <button class="btn" data-ws-go="exec">查看异常闭环</button>`;
  } else if (role === "engineer") {
    const waiting = tasks.filter((t) => ["created", "conflicts_ready", "baseline_ready", "design_ready"].includes(t.state));
    const ready = tasks.filter((t) => t.state === "awaiting_gate");
    $("#ws-title").textContent = "工程师方案生产线";
    main.innerHTML = `<div class="pipeline">
        <div><b>${tasks.filter((t) => t.state === "created").length}</b><span>待核对</span></div>
        <div><b>${tasks.filter((t) => ["conflicts_ready", "baseline_ready", "design_ready"].includes(t.state)).length}</b><span>生产中</span></div>
        <div><b>${ready.length}</b><span>待签核</span></div>
        <div><b>${tasks.filter((t) => t.state === "approved").length}</b><span>已批准</span></div>
      </div>
      <div class="ws-action-grid two">
        <button class="ws-action primary" data-ws-action="new-task"><b>新建方案核对</b><span>从访谈事实生成冲突、基线、方案与核验结果</span></button>
        <button class="ws-action" data-ws-go="wiki"><b>维护规则草稿</b><span>保留事实引用；发布由管理员执行</span></button>
      </div>
      <p class="hint">另有 ${waiting.length} 个任务尚未进入签核；最近方案见下方协作看板。</p>`;
    side.innerHTML = `<h4>交付前自检</h4><ul class="ws-check">
      <li>错发率、复核时长的分子分母和统计周期已确认</li>
      <li>完成口径冲突保留两个版本，未自行合并</li>
      <li>WMS/OMS 数据截止时间与中断兜底已写明</li>
      <li>停止条件、接入边界与事实编号完整</li></ul>`;
  } else if (role === "admin") {
    $("#ws-title").textContent = "管理员发布与治理台";
    main.innerHTML = `<div class="ws-action-grid">
      <button class="ws-action primary" data-ws-go="wiki"><b>发布 / 回滚作业规则</b><span>当前可见 ${ctx.wiki ? ctx.wiki.count : "—"} 篇；每次发布保留版本与审计</span></button>
      <button class="ws-action" data-ws-go="memory"><b>查看 Wiki 审计</b><span>追溯创建、更新、发布与回滚的岗位和时间</span></button>
      <button class="ws-action" data-ws-action="open-gates"><b>处理待签核方案</b><span>${gates.length} 份等待批准或驳回</span></button>
    </div>`;
    side.innerHTML = `<h4>运行与数据</h4>
      <div class="ws-stat-line"><span>台账事实</span><b>${ctx.kb ? ctx.kb.facts : "—"} 条</b></div>
      <div class="ws-stat-line"><span>记忆冲突</span><b>${ctx.mem ? ctx.mem.conflicts : "—"} 条</b></div>
      <div class="ws-stat-line"><span>未闭环异常</span><b>${exec ? exec.unresolved_holds : "—"} 票</b></div>
      <p class="hint">涉及资产变更、对外承诺或安全专业判断时，仍须对应负责人确认。</p>`;
  } else {
    $("#ws-title").textContent = "参观者导览台";
    main.innerHTML = `<div class="guide-steps">
      <div><b>01</b><span><strong>先看为什么要做</strong><small>错发率 1.8%、复核 35 分钟与取消延迟 12 分钟来自前期访谈。</small></span></div>
      <div><b>02</b><span><strong>再看系统怎么辅助</strong><small>相似包装提醒核对规格，取消单与系统中断转人工，不自动操作设备。</small></span></div>
      <div><b>03</b><span><strong>最后看如何闭环</strong><small>方案需签核，异常需接手人、原因和确认时间，所有过程可回放。</small></span></div>
    </div>`;
    side.innerHTML = `<h4>只读范围</h4><p class="hint">可查看共同方案进度、波次交接摘要、已发布且对参观者开放的规则。不能扫码、处置、编辑或签核。</p>
      <button class="btn" data-ws-go="wiki">翻阅作业规则</button>`;
  }

  // 面板内动作统一委托：跳转原页面后再执行具体预设，避免重复实现业务逻辑
  main.querySelectorAll("[data-ws-go]").forEach((btn) => {
    btn.onclick = () => switchView(btn.dataset.wsGo);
  });
  side.querySelectorAll("[data-ws-go]").forEach((btn) => {
    btn.onclick = () => switchView(btn.dataset.wsGo);
  });
  main.querySelectorAll("[data-open-task]").forEach((btn) => {
    btn.onclick = () => openTaskFromWorkspace(btn.dataset.openTask);
  });
  const gateBtn = main.querySelector('[data-ws-action="open-gates"]');
  if (gateBtn) gateBtn.onclick = () => { state.gateOnly = true; switchView("tasks"); };
  const newBtn = main.querySelector('[data-ws-action="new-task"]');
  if (newBtn) newBtn.onclick = async () => { switchView("tasks"); await createTask(); };
  const scanMap = { "scan-cancelled": "cancelled", "scan-similar": "similar", "scan-system": "system" };
  Object.entries(scanMap).forEach(([action, scene]) => {
    const btn = main.querySelector(`[data-ws-action="${action}"]`);
    if (btn) btn.onclick = () => { switchView("exec"); applyScene(scene); };
  });
}

// 从岗位面板或共同看板打开指定方案：先切页再拉取详情
async function openTaskFromWorkspace(taskId) {
  state.gateOnly = false;
  state.taskId = taskId;
  switchView("tasks");
  try { renderTask(await api("/tasks/" + taskId)); }
  catch (err) { setStatus(err.code + "：" + err.message, "err"); }
}

// 共同协作区：所有角色读取同一份最近方案与波次摘要
function renderCollaboration(ctx) {
  const tasks = (ctx.allTasks || []).slice(0, 4);
  $("#shared-tasks").innerHTML = tasks.length ? tasks.map((t) => `<li>
    <button class="collab-link" data-open-task="${t.task_id}" type="button">
      <span class="state-dot ${t.state}"></span><b>${TASK_STATE_LABELS[t.state] || t.state}</b>
      <small>${t.task_id}</small></button></li>`).join("")
    : '<li class="hint">暂无方案任务。</li>';
  const events = (ctx.waveEvents || []).filter((e) => e.requires_human || e.disposition).slice(-4).reverse();
  $("#shared-handoffs").innerHTML = events.length ? events.map((e) => `<li>
    <div class="collab-link static"><b>${e.biz_id} · ${e.disposition ? "已交接" : "待接手"}</b>
    <small>${(e.rules || []).join(" / ") || "规则核对"}${e.disposition && e.disposition.operator ? " · " + e.disposition.operator : ""}</small></div></li>`).join("")
    : '<li class="hint">暂无异常交接；运行三维波次后会按票汇总在这里。</li>';
  const common = (ctx.wiki?.pages || []).filter((p) => (p.visibility || []).length === 5).slice(0, 4);
  $("#shared-rules").innerHTML = common.length ? common.map((p) => `<li>
    <button class="collab-link" data-open-wiki="${p.slug}" type="button"><b>${p.title}</b>
    <small>v${p.version} · 五岗位共同可见</small></button></li>`).join("")
    : '<li class="hint">暂无五岗位共同可见的已发布规则。</li>';
  document.querySelectorAll("#shared-tasks [data-open-task]").forEach((btn) => {
    btn.onclick = () => openTaskFromWorkspace(btn.dataset.openTask);
  });
  document.querySelectorAll("[data-open-wiki]").forEach((btn) => {
    btn.onclick = () => { state.slug = btn.dataset.openWiki; switchView("wiki"); setTimeout(() => openPage(state.slug), 120); };
  });
}

/* ------------------------------------------------------------------ 复核员全屏终端 */

const TERM_FIELDS = ["x-biz", "x-sku", "x-base", "x-spec", "x-neighbors", "x-asof",
  "x-cancelled", "x-available", "x-note", "x-attached"];   // 与原现场表单共享字段，避免两套判定口径

function syncTerminalTicket() {
  const value = (id) => document.getElementById(id)?.value || "";   // 读取原表单
  $("#term-biz").textContent = value("x-biz") || "未填写";
  $("#term-sku").textContent = (value("x-sku") || "—") + " · " + (value("x-spec") || "—");
  $("#term-asof").textContent = value("x-asof") || "未提供";
  TERM_FIELDS.forEach((id) => {                                    // 高级字段双向同步到原表单
    const mirror = document.querySelector(`[data-term-field="${id}"]`);
    if (mirror && mirror.value !== value(id)) mirror.value = value(id);
  });
}

function buildTerminalAdvanced() {
  const host = $("#term-fields");
  host.innerHTML = TERM_FIELDS.map((id) => {
    const original = document.getElementById(id);
    const label = original.closest("label")?.querySelector("span")?.textContent || id;
    const clone = original.tagName === "SELECT"
      ? `<select data-term-field="${id}" class="input">${original.innerHTML}</select>`
      : `<input data-term-field="${id}" class="input" value="${original.value}">`;
    return `<label class="field"><span>${label}</span>${clone}</label>`;
  }).join("");
  host.querySelectorAll("[data-term-field]").forEach((input) => {
    input.oninput = () => {                                         // 同步回原表单，doScan 可直接复用
      const original = document.getElementById(input.dataset.termField);
      original.value = input.value;
      syncTerminalTicket();
    };
    input.onchange = input.oninput;
  });
  syncTerminalTicket();
}

function resetTerminalVerdict(message = "选择左侧现场情况，然后执行核对") {
  $("#term-verdict").className = "terminal-verdict";
  $("#term-verdict").innerHTML = `<span class="terminal-badge idle">待扫码</span>
    <div><h3>${message}</h3><p>提示不阻断产线；挂起票须由实际接手人确认并填写原因与时间。</p></div>`;
  $("#term-reasons").innerHTML = "";
  $("#term-dispose").hidden = true;
  $("#term-message").textContent = "";
}

async function termScan() {
  const ctx = collectScanContext();                                 // 与现场页共用同一组装逻辑
  if (!can("scan")) { $("#term-message").textContent = "当前岗位无扫码权限"; return; }
  $("#btn-term-scan").disabled = true;
  try {
    const decision = await api("/exec/scan", { method: "POST", body: { ctx } });
    state.decisionId = decision.decision_id;
    const labels = { pass: "可继续装车", hint: "核对后继续", hold: "挂起待接手" };
    $("#term-verdict").className = "terminal-verdict " + decision.level;
    $("#term-verdict").innerHTML = `<span class="terminal-badge ${decision.level}">${labels[decision.level]}</span>
      <div><h3>${ctx.biz_id} · ${decision.level === "hold" ? "必须转人工确认" : "按提示完成本票核对"}</h3>
      <p>规则 ${decision.rule_version} · 数据截止 ${decision.data_asof || ctx.data_asof || "未提供"}${decision.dedupe ? " · 重复扫码已合并" : ""}</p></div>`;
    $("#term-reasons").innerHTML = (decision.reasons || []).map((r) =>
      `<li><b>${RULE_LABEL[r.rule_id] || r.rule_id}</b><span>${r.message}</span><small>${(r.fact_refs || []).join(" / ")}</small></li>`).join("")
      || "<li><b>未命中风险规则</b><span>按现有流程继续装车复核。</span></li>";
    $("#term-dispose").hidden = decision.level === "pass" || !can("dispose");
    $("#term-reason").value = decision.level === "hold"
      ? ((decision.reasons || [])[0]?.message || "异常待人工确认") : "";
    $("#term-confirmed").value = new Date().toISOString().slice(0, 19);
    $("#term-message").textContent = decision.requires_human ? "请由实际接手人确认后完成闭环。" : "本票无需人工挂起。";
    loadExec();                                                     // 刷新原页面指标与事件
    loadTerminalHistory();
  } catch (err) {
    $("#term-message").textContent = err.code + "：" + err.message;
  } finally {
    $("#btn-term-scan").disabled = false;
  }
}

async function termDispose(action) {
  if (!state.decisionId) return;
  const body = { decision_id: state.decisionId, action,
    operator: $("#term-operator").value.trim(), reason: $("#term-reason").value.trim(),
    confirmed_at: $("#term-confirmed").value.trim() };
  try {
    await api("/exec/dispositions", { method: "POST", body });
    $("#term-message").textContent = "已记录交接与处置：" + action;
    $("#term-dispose").hidden = true;
    loadExec();
    loadTerminalHistory();
  } catch (err) { $("#term-message").textContent = err.code + "：" + err.message; }
}

async function loadTerminalHistory() {
  if (!can("execMetrics")) return;
  try {
    const data = await api("/exec/events?limit=20");
    const events = data.items.filter((e) => e.type === "scan").slice(-6).reverse();
    const disps = data.items.filter((e) => e.type === "disposition");
    $("#term-history").innerHTML = events.length ? events.map((e) => {
      const d = e.decision;
      const disp = disps.find((x) => x.disposition.decision_id === d.decision_id)?.disposition;
      return `<li><b>${e.biz_id}</b><span class="terminal-mini ${d.level}">${LEVEL_LABEL[d.level]}</span>
        <small>${disp ? (disp.operator || "已处置") + " · " + String(disp.confirmed_at || "").slice(5, 16).replace("T", " ") : "等待接手"}</small></li>`;
    }).join("") : '<li class="hint">暂无扫码记录</li>';
  } catch (err) { /* 历史失败不阻断扫码主流程 */ }
}

function initOperatorConsole(ctx) {
  if (!$("#term-fields").children.length) buildTerminalAdvanced();
  applyScene("cancelled");                                          // 默认演示取消单场景，可一键切换
  syncTerminalTicket();
  if (ctx.exec) {
    $("#term-open").textContent = ctx.exec.unresolved_holds;
    $("#term-overdue").textContent = ctx.exec.overdue_holds;
    $("#term-rate").textContent = Math.round(ctx.exec.closure_rate * 100) + "%";
  }
  document.querySelectorAll("[data-term-scene]").forEach((btn) => {
    btn.onclick = () => {
      applyScene(btn.dataset.termScene);
      syncTerminalTicket();
      document.querySelectorAll("[data-term-scene]").forEach((b) => b.classList.toggle("active", b === btn));
      resetTerminalVerdict();
    };
  });
  loadTerminalHistory();
}

/* ------------------------------------------------------------------ 班组长队列看板 */

let boardGateOnly = false;

function kanbanColumn(key, title, tasks) {
  return `<section class="kanban-column" data-column="${key}">
    <header><b>${title}</b><span>${tasks.length}</span></header>
    <div class="kanban-cards">${tasks.map((t) => `<button class="kanban-card ${t.gate_status === "pending" ? "pending" : ""}" data-board-task="${t.task_id}">
      <b>${TASK_STATE_LABELS[t.state] || t.state}</b>
      <small>${t.task_id}</small>
      <em>${String(t.updated_at).slice(5, 16).replace("T", " ")}</em>
      <span>${t.gate_status === "pending" ? "待人工签核 →" : "查看证据 →"}</span>
    </button>`).join("") || '<p class="hint">暂无任务</p>'}</div>
  </section>`;
}

function renderKanban(tasks) {
  const groups = {
    working: tasks.filter((t) => ["created", "conflicts_ready", "baseline_ready", "design_ready", "failed"].includes(t.state)),
    gate: tasks.filter((t) => t.state === "awaiting_gate"),
    approved: tasks.filter((t) => t.state === "approved"),
    rejected: tasks.filter((t) => t.state === "rejected"),
  };
  $("#task-kanban").innerHTML = kanbanColumn("working", "方案生产中", groups.working) +
    kanbanColumn("gate", "待签核", groups.gate) +
    kanbanColumn("approved", "已批准", groups.approved) +
    kanbanColumn("rejected", "已驳回", groups.rejected);
  document.querySelectorAll("[data-board-task]").forEach((card) => {
    card.onclick = () => loadBoardTask(card.dataset.boardTask);
  });
}

async function loadKanban() {
  try {
    const query = boardGateOnly ? "?state=awaiting_gate&limit=50" : "?limit=50";
    const data = await api("/tasks" + query);
    renderKanban(data.items);
    $("#btn-board-gates").textContent = boardGateOnly ? "显示全部状态" : "只看待签核";
    $("#btn-board-gates").classList.toggle("primary", boardGateOnly);
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }
}

async function loadBoardTask(taskId) {
  try {
    const task = await api("/tasks/" + taskId);
    state.taskId = taskId;
    const design = task.payload?.design;
    const baseline = task.payload?.baseline?.rows || [];
    const conflicts = task.payload?.conflicts?.conflicts || [];
    $("#board-detail-title").textContent = "方案 " + taskId + " · " + (TASK_STATE_LABELS[task.state] || task.state);
    $("#board-detail-body").innerHTML = `
      <div class="board-detail-grid">
        <div><h4>试点范围</h4><p>${design?.pilot_scope || "尚未生成方案"}</p>
          <h4>口径冲突（${conflicts.length}）</h4><ul class="list">${conflicts.map((c) => `<li>${c.metric}：${c.question} ${refsHtml(c.fact_refs)}</li>`).join("") || "<li>未发现冲突，仍需确认基线口径。</li>"}</ul></div>
        <div><h4>指标缺口</h4><ul class="list">${baseline.map((r) => `<li><b>${r.indicator} ${r.current}</b>：${(r.gaps || []).join("；")} ${refsHtml(r.evidence)}</li>`).join("") || "<li>尚未生成基线。</li>"}</ul>
          <h4>停止条件</h4><ul class="list">${(design?.stop_conditions || []).map((x) => `<li>${x}</li>`).join("") || "<li>尚未生成。</li>"}</ul></div>
      </div>
      ${task.gate?.status === "pending" && can("gate") ? `<div class="board-decide">
        <input class="input board-note" placeholder="签核说明：范围、口径、停止条件已核对">
        <button class="btn primary" id="btn-board-approve">批准试点</button>
        <button class="btn danger" id="btn-board-reject">驳回修改</button></div>` :
        `<p class="hint">${task.gate ? "闸门状态：" + task.gate.status + (task.gate.decided_by ? " · " + task.gate.decided_by : "") : "尚未进入签核。"}</p>`}`;
    document.querySelectorAll("#board-detail-body .ref-link").forEach((btn) => { btn.onclick = () => showFact(btn.dataset.fact); });
    ["approve", "reject"].forEach((decision) => {
      const btn = $("#btn-board-" + decision);
      if (btn) btn.onclick = () => decideBoardTask(taskId, decision);
    });
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }
}

async function decideBoardTask(taskId, decision) {
  try {
    await api("/tasks/" + taskId + "/gate/decide", { method: "POST",
      body: { decision, note: document.querySelector("#board-detail-body .board-note")?.value || "" } });
    setStatus("签核完成：" + decision, "ok");
    await loadKanban();
    await loadBoardTask(taskId);
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }
}

/* ------------------------------------------------------------------ 工程师方案画布 */

function canvasState(task) {
  const done = new Set(task?.done_steps || []);
  ["conflicts", "baseline", "design", "verify"].forEach((step) => {
    const node = document.querySelector(`.canvas-node[data-step="${step}"]`);
    node?.classList.toggle("done", done.has(step));
    node?.classList.toggle("active", task?.state && !done.has(step));
  });
  const gateNode = document.querySelector('.canvas-node[data-step="gate"]');
  gateNode?.classList.toggle("done", task?.state === "approved");
  gateNode?.classList.toggle("rejected", task?.state === "rejected");
}

function renderCanvas(task) {
  if (!task) return;
  state.taskId = task.task_id;
  const conflicts = task.payload?.conflicts?.conflicts || [];
  const rows = task.payload?.baseline?.rows || [];
  const design = task.payload?.design;
  const verify = task.payload?.verify;
  $("#canvas-conflicts").textContent = conflicts.length ? conflicts.length + " 项待裁定" : "未发现冲突";
  $("#canvas-baseline").textContent = rows.length ? rows.filter((r) => r.current === "TBD").length + " 项现状待采集" : "未生成";
  $("#canvas-design").textContent = design ? design.rules.length + " 条规则 · " + design.open_questions.length + " 个待答" : "未生成";
  $("#canvas-verify").textContent = verify ? (verify.passed ? "证据可追溯" : "存在缺口") : "未核验";
  $("#canvas-gate").textContent = task.gate?.status === "pending" ? "等待签核" : (task.gate?.status || "未开闸门");
  canvasState(task);
  $("#canvas-summary").innerHTML = design ? `<p class="lead">${design.pilot_scope}</p>
    <h4>仍需业务方回答</h4><ul class="list">${(design.open_questions || []).map((q) => `<li>${q}</li>`).join("")}</ul>
    <h4>验收与边界</h4><ul class="list">${design.acceptance.map((x) => `<li>${x}</li>`).join("")}${design.boundary.map((x) => `<li>${x}</li>`).join("")}</ul>`
    : '<p class="hint">完成“试点方案”节点后显示范围、验收和待答问题。</p>';
  const gaps = rows.filter((r) => r.current === "TBD" || (r.gaps || []).length);
  $("#canvas-gaps").innerHTML = rows.length ? `<ul class="list">${rows.map((r) =>
    `<li><b>${r.indicator} · ${r.current}</b><br>${(r.gaps || []).join("；")} ${refsHtml(r.evidence)}</li>`).join("")}</ul>`
    : '<p class="hint">完成指标基线后显示分子、分母、周期和证据缺口。</p>';
  $("#canvas-history").innerHTML = `<ul class="list">${(task.history || []).slice().reverse().map((h) =>
    `<li>${h.step ? "完成 " + h.step : (h.gate ? "闸门" + h.gate : "记录")} · ${String(h.at || "").slice(5, 19).replace("T", " ")}${h.role ? " · " + h.role : ""}</li>`).join("") || "<li>暂无轨迹</li>"}</ul>
    <p class="hint">方案编号 ${task.task_id}；当前 ${TASK_STATE_LABELS[task.state] || task.state}。</p>`;
  document.querySelectorAll("#canvas-gaps .ref-link").forEach((btn) => { btn.onclick = () => showFact(btn.dataset.fact); });
}

async function loadCanvasTask(taskId) {
  try { renderCanvas(await api("/tasks/" + taskId)); }
  catch (err) { setStatus(err.code + "：" + err.message, "err"); }
}

async function initEngineerCanvas(ctx) {
  const preferred = state.taskId || ctx.allTasks?.[0]?.task_id;
  if (preferred) await loadCanvasTask(preferred);
}

/* ------------------------------------------------------------------ 数字孪生嵌入 */

let twinReady = false;                                              // 三维 iframe 是否已经回报就绪
let twinReplayPending = false;                                      // 就绪前点击的回放请求

function initTwin(ctx) {
  const count = (ctx.waveEvents || []).length;
  $("#twin-wave-count").textContent = count ? count + " 票最近波次" : "6 票样本";
  $("#twin-status").textContent = count
    ? "已联动 " + count + " 票最近判定与处置；回放只重放演示事件，不向现场设备下发指令。"
    : "暂无已产生的波次事件；可在三维页运行演示波次后回到这里回放。";
  $("#btn-twin-full").onclick = () => window.open("./scene.html", "_blank", "noopener");
  const frame = $("#twin-frame");
  frame.contentWindow?.postMessage({ type: "fde:ping" }, location.origin);   // 主动握手，避免错过 ready 事件
  $("#btn-twin-replay").onclick = () => {
    if (!twinReady) {                                                // 场景未就绪时只记一次待执行请求
      twinReplayPending = true;
      $("#twin-status").textContent = "三维场景仍在加载，就绪后将自动开始回放。";
      return;
    }
    frame.contentWindow?.postMessage({ type: "fde:replay-wave" }, location.origin);
    $("#twin-status").textContent = "正在按最近事件流回放；颜色与异常区位置仅用于演示复核流程。";
  };
}

// 按角色切换首屏形态：复核员终端、班组长看板、工程师画布；其他角色保留工作面板
function initRoleFocus(ctx) {
  const role = state.role;
  $("#operator-console").hidden = role !== "operator";
  $("#safety-board").hidden = role !== "safety";
  $("#engineer-canvas").hidden = role !== "engineer";
  $("#role-workspace").hidden = ["operator", "safety", "engineer"].includes(role);   // 专属视图替代旧摘要面板
  document.body.dataset.roleLayout = role;                            // 供 CSS 调整首屏密度
  if (role === "operator") initOperatorConsole(ctx);
  if (role === "safety") loadKanban();
  if (role === "engineer") initEngineerCanvas(ctx);
}

// 概览：公共指标 + 按角色追加的现场/签核指标
async function loadOverview() {
  try {
    const requests = [
      api("/health"),                                                   // 健康（所有角色共享）
      api("/kb/stats"),                                                 // 知识库
      api("/memory/stats"),                                             // 记忆
      api("/wiki/pages?mode=user"),                                     // 只看当前角色可见的已发布页面
    ];
    // 原因：Promise.all 按固定位置解包，无权限项用 null 占位，避免把事实数据误当成现场指标
    requests.push(can("execMetrics") ? api("/exec/metrics") : Promise.resolve(null));   // 现场指标
    requests.push(can("gate") ? api("/tasks?state=awaiting_gate&limit=100") : Promise.resolve(null));   // 待签核
    requests.push(api("/tasks?limit=8"));                               // 共同方案进度：所有角色一致
    requests.push(api("/demo/events").catch(() => ({ items: [] })));      // 共同波次交接：只读，失败不阻塞
    const factQuery = "/kb/facts?ids=f00,f02,f11,f12,f23,f25,f31,f50,f51,f53";   // 首页需要追溯的访谈依据
    const [health, kb, mem, wiki, exec, tasks, allTasks, wave, facts] = await Promise.all(
      requests.concat([api(factQuery).catch(() => ({ items: [] }))]));  // 事实接口不可用时不阻塞首页
    const workspaceCtx = { kb, mem, wiki, exec, gates: tasks?.items || [],
      allTasks: allTasks.items || [], waveEvents: wave.items || [] };    // 岗位面板与协作区共用上下文
    renderRoleWorkspace(workspaceCtx);                                  // 先渲染本岗动作
    renderCollaboration(workspaceCtx);                                  // 再渲染共同协作区
    initRoleFocus(workspaceCtx);                                        // 三个岗位进入专属工作视图
    initTwin(workspaceCtx);                                             // 数字孪生联动共享事件
    $("#m-health").textContent = health.status === "up" ? "正常" : health.status;   // 业务化状态
    $("#m-env").textContent = "北仑仓演示环境 · " +
      (["fake", "mock"].includes(health.model_provider) ? "规则判定，未连接真实大模型" : "模型：" + health.model_provider); // 环境说明
    $("#m-facts").textContent = kb.facts + " 条";                        // 事实数
    const dimNames = { fact: "业务事实", rule: "规则", indicator: "指标", case: "案例" };   // 维度中文化
    $("#m-dims").textContent = Object.entries(kb.dimensions).map(([k, v]) => (dimNames[k] || k) + " " + v).join(" · "); // 分布
    $("#m-mem").textContent = mem.total + " 条";                         // 记忆数
    $("#m-conflict").textContent = "其中待核对冲突 " + mem.conflicts + " 条";   // 不展示原始 JSON
    $("#m-wiki").textContent = wiki.count + " 篇";                       // 页面数
    $("#m-wiki-hint").textContent = "已发布且对本岗位可见；草稿与受限规则不展示"; // 口径说明
    if (exec) {                                                         // 有权限的角色才请求
      $("#m-scans").textContent = exec.scans + " 票";                    // 判定票数
      $("#m-scans-sub").textContent = "放行 " + exec.pass + " · 提示 " + exec.hints + " · 挂起 " + exec.holds +
        "；异常闭环率 " + (exec.closure_rate * 100).toFixed(0) + "%（演示事件，非今日生产）";    // 标明演示口径
      $("#m-holds").textContent = exec.unresolved_holds + " 票";         // 未闭环
      $("#m-holds-sub").textContent = "超过 " + (exec.overdue_holds >= 0 ? "15 分钟" : "阈值") + "未处理 " +
        exec.overdue_holds + " 票 · 重复扫码已合并 " + exec.dedupe_hits + " 次"; // 现场阈值
    }
    if (tasks) {                                                        // 签核角色
      $("#m-gates").textContent = tasks.count + " 份";                  // 待签核方案
      $("#m-gates-sub").textContent = tasks.count
        ? "最近更新 " + tasks.items[0].updated_at.slice(5, 16).replace("T", " ") + " · 请核对范围、口径与停止条件"
        : "当前没有等待签核的方案";                                      // 最近任务
    }
    const factIds = (facts.items || []).map((f) => f.fact_id);            // 可见依据编号
    $("#baseline-status").textContent = factIds.length
      ? "已核对本岗位可见访谈依据 " + factIds.join(" / ") + "；数值口径与统计周期以签核后的基线表为准。"
      : "当前账号只能查看立项摘要，受限访谈原文未展示；完整口径请由工程师或管理员在任务方案中核对。";
    setStatus("已连接", "ok");                                          // 顶栏
  } catch (err) {                                                       // 失败
    setStatus(err.code + "：" + err.message, "err");                     // 显示错误
  }
}

// WMS 报表：事件只绑定一次，进入视图时按当前筛选刷新；角色权限由后端再次校验
function loadReport() {
  window.WmsReport?.init();                                    // 首次进入绑定筛选、分页与导入事件
  window.WmsReport?.load();                                    // 每次进入读取最新批次
}

// 任务：创建并执行
async function createTask() {
  if (!can("taskWrite")) { setStatus("E_PERM：当前角色只能查看任务", "err"); return; }   // 前端兜底
  try {
    const task = await api("/tasks", { method: "POST" });               // 创建
    state.taskId = task.task_id;                                        // 记住编号
    renderTask(task);                                                   // 渲染
    loadTaskPicker();                                                   // 刷新下拉
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function runTask() {
  if (!state.taskId) { setStatus("请先新建任务", "err"); return; }      // 前置校验
  try {
    const task = await api("/tasks/" + state.taskId + "/run", { method: "POST", body: {} }); // 执行
    renderTask(task);                                                   // 渲染
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function refreshTask() {
  await loadTaskPicker();                                               // 先刷新最近任务列表
  if (!state.taskId) {                                                  // 未选择任务时自动选最近一条
    const options = Array.from($("#task-picker").options).map((o) => o.value).filter(Boolean);
    if (options.length) state.taskId = options[0];                      // 默认第一条（待签核优先由排序/过滤决定）
  }
  if (!state.taskId) { $("#task-meta").textContent = state.gateOnly ? "当前没有等待签核的试点方案" : "暂无核对任务；工程师或管理员可先新建"; return; } // 无任务
  $("#task-picker").value = state.taskId;                               // 同步下拉
  try { renderTask(await api("/tasks/" + state.taskId)); }              // 拉取
  catch (err) { state.taskId = ""; $("#task-meta").textContent = "任务不存在，请重新选择"; } // 失效
}

// 最近任务下拉：退出换账号后仍能找到之前创建的任务，尤其是待签核项
async function loadTaskPicker() {
  try {
    const query = state.gateOnly ? "?state=awaiting_gate&limit=50" : "?limit=50";   // 签核台可只看待签核
    const data = await api("/tasks" + query);                           // 拉摘要
    const picker = $("#task-picker");                                   // 下拉节点
    const previous = state.taskId;                                      // 保留当前选择
    picker.innerHTML = '<option value="">选择最近方案…</option>' + data.items.map((t) =>
      `<option value="${t.task_id}">${TASK_STATE_LABELS[t.state] || t.state} · ${t.updated_at.slice(5, 16).replace("T", " ")} · ${t.task_id}</option>`).join("");
    if (previous && data.items.some((t) => t.task_id === previous)) {     // 仍在列表中
      picker.value = previous;                                          // 保持选择
    } else if (state.gateOnly && data.items.length) {                   // 只看待签核时自动选第一条
      state.taskId = data.items[0].task_id;                             // 便于班组长直接处理
      picker.value = state.taskId;                                      // 同步
    }
    $("#btn-my-gates").classList.toggle("primary", state.gateOnly);      // 过滤按钮高亮
    return data.items;                                                  // 供调用方统计
  } catch (err) {
    setStatus(err.code + "：" + err.message, "err");                     // 错误提示
    return [];                                                          // 空列表
  }
}

const STEP_ORDER = [
  { key: "conflicts", label: "口径冲突" },
  { key: "baseline", label: "指标基线" },
  { key: "design", label: "试点方案" },
  { key: "verify", label: "证据核验" },
];
const TASK_STATE_LABELS = {
  created: "已新建，尚未核对", conflicts_ready: "已识别口径冲突", baseline_ready: "指标基线已整理",
  design_ready: "试点方案已生成", verified: "证据核验完成", awaiting_gate: "等待人工签核",
  approved: "已批准，可按试点流程推进", rejected: "已驳回，需修改后重新核对", failed: "执行失败，可重试对应步骤",
};
const CONFLICT_KIND = { value: "数值不一致", definition: "完成口径不同", scope: "试点范围分歧" };
const CONFIDENCE_LABEL = { fact: "访谈事实", estimate: "有依据，口径待核", tbd: "待采集" };
const BASELINE_UNIT = { 错发率: "%", 装车复核时长: " 分钟", 拣选作业量: " 行/日", 人工重复复核工时: " 人时/日", 取消同步延迟: " 分钟" };   // 数值单位与采集口径对应

// 把事实编号渲染成可点击追溯链接，点击读取原文而不是只显示冰冷编号
function refsHtml(refs) {
  return (refs || []).map((id) => `<button class="ref-link" data-fact="${id}" type="button">${id}</button>`).join(" ");
}

async function showFact(factId) {
  try {
    const fact = await api("/kb/facts/" + encodeURIComponent(factId));   // 读取可见原文
    setStatus("依据 " + factId + "（前期访谈记录）：" + fact.statement, "ok");
  } catch (err) {
    setStatus(err.code + "：" + err.message, "err");                     // 不可见或不存在
  }
}

function renderTask(task) {
  const roleNames = { operator: "复核员", safety: "班组长", engineer: "工程师", admin: "管理员", viewer: "参观者" };   // 创建岗位中文化
  $("#task-meta").textContent = "方案编号 " + task.task_id + " · 当前状态：" +
    (TASK_STATE_LABELS[task.state] || task.state) + " · 创建岗位：" + (roleNames[task.role] || task.role); // 业务化元信息
  const done = new Set(task.done_steps || []);                          // 已完成集合
  $("#task-steps").innerHTML = STEP_ORDER.map((s) =>                          // 渲染步骤
    `<span class="step ${done.has(s.key) ? "done" : ""}">${s.label}</span>`).join("");
  const gate = task.gate;                                               // 签核信息
  const canDecide = can("gate");                                        // 当前角色能否签核
  $("#task-gate").hidden = !gate || !canDecide;                         // 无签核权限不显示整张卡
  $("#g-actions").hidden = !gate || gate.status !== "pending";          // 已处理后隐藏操作行
  if (gate) {                                                           // 渲染签核卡
    $("#g-reason").textContent = "签核事项：" + gate.reason + " · 责任岗位：" +
      gate.required_roles.map((r) => r === "safety" ? "安全/班组长" : "管理员").join(" / ");
    $("#g-result").textContent = gate.status === "pending"
      ? (canDecide ? "请确认已查看上方冲突、基线、停止条件与证据缺口，再决定批准或驳回。" : "等待班组长或管理员处理。")
      : "已由 " + gate.decided_by + " 于 " + String(gate.decided_at).replace("T", " ").slice(0, 19) + " 处理；说明：" + (gate.note || "无");
  }

  const conflicts = task.payload?.conflicts?.conflicts || [];           // 冲突列表
  $("#task-conflicts").hidden = !done.has("conflicts");                 // 执行过该步才显示
  $("#t-conflicts").innerHTML = conflicts.length ? conflicts.map((c) => `<tr>
    <td>${CONFLICT_KIND[c.kind] || c.kind}</td><td><b>${c.metric}</b></td>
    <td>${c.values.map((v) => `<div>“${v}”</div>`).join("")}</td>
    <td>${c.question}</td><td>${refsHtml(c.fact_refs)}</td></tr>`).join("")
    : '<tr><td colspan="5" class="hint">未发现冲突；仍需按基线表确认分母、周期与责任人。</td></tr>';

  const baseline = task.payload?.baseline;                              // 指标基线
  $("#task-baseline").hidden = !baseline;                               // 有基线才显示
  if (baseline) {
    $("#t-baseline").innerHTML = baseline.rows.map((r) => `<tr>
      <td><b>${r.indicator}</b><br><span class="tag">${CONFIDENCE_LABEL[r.level] || r.level}</span></td>
      <td class="metric-small">${r.current}${r.current === "TBD" ? "" : (BASELINE_UNIT[r.indicator] || "")}</td>
      <td>${r.molecule}<br><span class="hint">分母：${r.denominator} · 周期：${r.period}</span></td>
      <td>${r.source}<br><span class="hint">出数责任人：${r.owner}</span></td>
      <td>${refsHtml(r.evidence)}<br><span class="hint">${(r.gaps || []).join("；")}</span></td>
    </tr>`).join("");
  }

  const design = task.payload?.design;                                  // 方案
  $("#task-design").hidden = !design;                                   // 有方案才显示
  if (design) {
    $("#d-scope").textContent = design.pilot_scope;                     // 范围
    $("#d-rules").innerHTML = design.rules.map((r) => `<li><b>${r.rule_id} ${r.trigger}</b><br>提示：${r.output}<br>兜底：${r.fallback} ${refsHtml(r.fact_refs)}</li>`).join("");
    $("#d-accept").innerHTML = design.acceptance.map((x) => `<li>${x}</li>`).join("");
    $("#d-boundary").innerHTML = design.boundary.map((x) => `<li>${x}</li>`).join("");
    $("#d-stop").innerHTML = (design.stop_conditions || []).map((x) => `<li>${x}</li>`).join("");
    $("#d-interfaces").innerHTML = (design.interfaces || []).map((x) => `<li>${x}</li>`).join("");
    $("#d-why").innerHTML = (design.why || []).map((x) => `<li>${x}</li>`).join("");
    $("#d-questions").innerHTML = (design.open_questions || []).slice(0, 8).map((x) => `<li>${x}</li>`).join("");
  }

  const verify = task.payload?.verify;                                  // 核验
  $("#task-verify").hidden = !verify;                                   // 有核验才显示
  if (verify) {
    $("#v-summary").textContent = verify.passed
      ? "方案中的结论均能追溯到现有事实编号，但 TBD 口径仍需业务方补齐。"
      : "存在缺失或无法追溯的证据，请处理下列核验项后再签核。";
    $("#v-items").innerHTML = (verify.items || []).map((v) =>
      `<li><b>${v.passed ? "通过" : "需处理"} · ${v.target}</b>：${v.reason}${(v.missing || []).length ? "；缺失 " + v.missing.join(",") : ""}</li>`).join("");
  }
  document.querySelectorAll(".ref-link").forEach((btn) => {             // 事实编号点击追溯
    btn.onclick = () => showFact(btn.dataset.fact);
  });
}

async function decideGate(decision) {
  if (!state.taskId) return;                                            // 前置
  if (!can("gate")) { setStatus("E_PERM：仅班组长或管理员可签核", "err"); return; }   // 前端兜底
  try {
    const task = await api("/tasks/" + state.taskId + "/gate/decide", {  // 签核
      method: "POST", body: { decision, note: $("#g-note").value || "" },
    });
    renderTask(task);                                                   // 刷新
    setStatus("签核完成：" + decision, "ok");                            // 提示
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

// Wiki：双模式列表与详情
async function loadWiki() {
  if (state.wikiMode === "admin" && !can("wikiEdit")) state.wikiMode = "user";   // 越权模式自动降级
  const isAdmin = state.wikiMode === "admin";                           // 是否编辑模式
  document.querySelectorAll("#wiki-mode .seg-item").forEach((b) => {     // 同步分段高亮
    b.classList.toggle("active", b.dataset.mode === state.wikiMode);
  });
  $("#wiki-editor").hidden = !isAdmin || !can("wikiEdit");               // 编辑器仅工程/管理员
  $("#wiki-hint").textContent = isAdmin
    ? (can("wikiPublish")
      ? "编辑模式：可维护规则草稿、发布版本或回滚；每次发布保留角色、时间和版本。"
      : "编辑模式：可编写草稿和更新内容；发布与回滚需管理员，规则冲突须附两个版本交裁定。")
    : "阅读模式：只显示已发布且对本岗位可见的作业规则；草稿、受限安全条款与审计记录不开放。";
  try {
    const data = await api("/wiki/pages?mode=" + state.wikiMode);       // 拉列表
    $("#wiki-list").innerHTML = data.pages.length ? data.pages.map((p) =>   // 渲染
      `<li data-slug="${p.slug}" class="${state.slug === p.slug ? "active" : ""}">` +
      `${p.title}<br><span class="tag">${p.dimension}</span> <span class="hint">${p.status} v${p.version}</span></li>`
    ).join("") : `<li class="hint">暂无页面</li>`;
    document.querySelectorAll("#wiki-list li[data-slug]").forEach((li) => { // 绑定点击
      li.onclick = () => openPage(li.dataset.slug);                     // 打开详情
    });
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function openPage(slug) {
  state.slug = slug;                                                    // 记录
  try {
    const page = await api("/wiki/pages/" + slug + "?mode=" + state.wikiMode); // 拉详情
    // 原因：工程可写草稿但不能自行发布；按钮按能力显示，避免给用户必然 403 的操作
    const actions = state.wikiMode === "admin" && can("wikiPublish")
      ? `<div class="row"><button class="btn primary" onclick="publishPage()">发布</button>` +
        `<button class="btn" onclick="rollbackPage()">回滚到 v1</button></div>`
      : (state.wikiMode === "admin" ? `<p class="hint">草稿可编辑；发布与回滚由管理员执行。</p>` : "");
    $("#wiki-detail").innerHTML =                                        // 渲染
      `<h4>${page.title}</h4><p class="hint">${page.summary || ""} · 证据 ${page.fact_refs.join(",")} · v${page.version} · ${page.status}</p>` +
      `<pre>${page.body}</pre>` + actions;
    loadWiki();                                                          // 刷新高亮
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function publishPage() {
  try {
    await api("/wiki/pages/" + state.slug + "/publish", { method: "POST" }); // 发布
    setStatus("已发布", "ok");                                           // 提示
    openPage(state.slug);                                                // 刷新详情
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function rollbackPage() {
  try {
    await api("/wiki/pages/" + state.slug + "/rollback/1", { method: "POST" }); // 回滚 v1
    setStatus("已回滚", "ok");                                           // 提示
    openPage(state.slug);                                                // 刷新
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function saveDraft() {
  const body = {                                                         // 组装载荷
    slug: $("#w-slug").value.trim(), title: $("#w-title").value.trim(),
    summary: "", body: $("#w-body").value.trim(), dimension: $("#w-dim").value,
    fact_refs: $("#w-refs").value.split(",").map((x) => x.trim()).filter(Boolean),
  };
  try {
    const page = await api("/wiki/pages", { method: "POST", body });     // 创建
    $("#w-result").textContent = "已创建草稿 v" + page.version + "，可点击发布"; // 提示
    state.slug = page.slug;                                              // 记录
    loadWiki();                                                          // 刷新列表
  } catch (err) { $("#w-result").textContent = err.code + "：" + err.message; } // 错误
}

// 记忆与审计
async function loadMemory() {
  try {
    const stats = await api("/memory/stats");                            // 统计
    const layers = Object.entries(stats.layers || {}).map(([k, v]) => (MEMORY_LAYER_NAMES[k] || k) + " " + v).join(" · ");
    $("#mem-stats").textContent = "共 " + stats.total + " 条交接记忆（" + (layers || "暂无分层") +
      "）· 待核对冲突 " + stats.conflicts + " 条；超过保留期的记录自动不再检索。";
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function writeMemory() {
  if (!can("memoryWrite")) { $("#mem-result").textContent = "E_PERM：仅工程师或管理员可写入记忆"; return; }   // 前端兜底
  const body = {                                                         // 组装载荷
    layer: $("#mem-layer").value, text: $("#mem-text").value.trim(),
    fact_refs: $("#mem-refs").value.split(",").map((x) => x.trim()).filter(Boolean),
    verified: $("#mem-verified").value === "true",
  };
  try {
    const result = await api("/memory/write", { method: "POST", body });  // 写入
    $("#mem-result").textContent = "已写入 " + result.memory_id + (result.conflict ? "（标记冲突）" : ""); // 提示
    loadMemory();                                                        // 刷新统计
  } catch (err) { $("#mem-result").textContent = err.code + "：" + err.message; } // 错误
}

async function searchMemory() {
  try {
    const data = await api("/memory/search", { method: "POST", body: { query: $("#mem-query").value || "取消" } }); // 检索
    $("#mem-hits").innerHTML = data.items.map((m) =>                      // 渲染命中
      `<li><b>${MEMORY_LAYER_NAMES[m.layer] || m.layer}</b> · ${m.text} <span class="tag">${(m.fact_refs || []).join(",") || "无事实编号"}</span>${m.verified ? " · 已核验" : " · 未核验"}</li>`).join("");
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function loadAudit() {
  try {
    const data = await api("/wiki/audit");                               // 审计
    const actionNames = { create: "创建草稿", update: "更新内容", publish: "发布", rollback: "回滚" };
    const roleNames = { admin: "管理员", engineer: "工程师", safety: "班组长", operator: "复核员", viewer: "参观者" };
    $("#audit-body").innerHTML = data.entries.slice().reverse().map((e) => // 倒序渲染
      `<tr><td>${e.created_at.slice(5, 19).replace("T", " ")}</td><td>${actionNames[e.action] || e.action}</td><td>${e.slug}</td><td>${roleNames[e.role] || e.role}</td><td>v${e.version}</td></tr>`
    ).join("");
  } catch (err) {                                                         // 非管理员会 403
    $("#audit-body").innerHTML = `<tr><td colspan="5" class="hint">${err.code}：${err.message}</td></tr>`;
  }
}

// 现场执行：判定 → 提示/挂起 → 处置闭环 → 指标
async function loadExec() {
  $("#x-readonly-tip").hidden = state.role !== "safety";                 // 班组长显示只读说明
  if (!can("execMetrics")) {                                             // 无指标权限（如 viewer）
    $("#x-error").textContent = "E_PERM：当前角色只能查看概览，不能读取现场指标";
    return;
  }
  try {
    const m = await api("/exec/metrics");                               // 指标
    $("#x-scans").textContent = m.scans;                                // 判定次数
    const ruleText = Object.entries(m.by_rule || {}).map(([id, count]) =>
      (RULE_LABEL[id] || id) + " " + count + " 次").join(" · ");          // 分规则中文化
    $("#x-rules").textContent = "规则版本 " + m.rule_version + (ruleText ? " · " + ruleText : " · 暂无命中"); // 分规则
    $("#x-levels").textContent = m.hints + " / " + m.holds;             // 提示/挂起
    $("#x-unresolved").textContent = m.unresolved_holds;                // 未闭环
    $("#x-overdue").textContent = "超时 " + m.overdue_holds + " · 去重 " + m.dedupe_hits; // 超时与去重
    $("#x-closure").textContent = (m.closure_rate * 100).toFixed(0) + "%"; // 闭环率
    loadExecEvents();                                                    // 同步最近票据
  } catch (err) { $("#x-error").textContent = err.code + "：" + err.message; } // 无权限时提示
}

const LEVEL_LABEL = { pass: "放行", hint: "提示核对", hold: "挂起待处理" };
const RULE_LABEL = { R1: "相邻货位规格不同", R2: "订单已取消", R3: "说明未随单", R4: "关键系统不可用" };

// 最近判定：把事件流翻译成交接表，便于班组长定位具体票而不是只看统计
async function loadExecEvents() {
  if (!can("execMetrics")) return;                                       // 无权限不请求
  try {
    const data = await api("/exec/events?limit=30");                     // 最近原始事件（scan/disposition）
    const scans = data.items.filter((e) => e.type === "scan").slice(-12).reverse();   // 最近判定在前
    const dispositions = data.items.filter((e) => e.type === "disposition");        // 处置索引
    const byDecision = {};                                                // decision_id -> 处置
    dispositions.forEach((e) => { byDecision[e.disposition.decision_id] = e.disposition; });
    $("#x-events").innerHTML = scans.length ? scans.map((e) => {
      const d = e.decision;                                               // 判定
      const disp = byDecision[d.decision_id];                             // 对应处置
      const rules = (d.reasons || []).map((r) => RULE_LABEL[r.rule_id] || r.rule_id).join("、") || "未命中规则";
      return `<tr><td>${String(e.at).slice(5, 19).replace("T", " ")}</td>
        <td><b>${e.biz_id || d.biz_id}</b><br><span class="hint">${e.ctx?.sku || ""}</span></td>
        <td><span class="level-badge ${d.level}">${LEVEL_LABEL[d.level] || d.level}</span></td>
        <td>${rules}</td><td>${d.data_asof || e.ctx?.data_asof || "未提供"}</td>
        <td>${disp ? (disp.operator || "未填") + " · " + (disp.action === "override" ? "覆盖闭环" : disp.action === "return" ? "退回拣选" : "采纳") : (d.requires_human ? "待接手" : "无需处置")}</td></tr>`;
    }).join("") : '<tr><td colspan="6" class="hint">暂无扫码记录；复核员或工程师执行判定后会显示在这里。</td></tr>';
  } catch (err) {
    $("#x-events").innerHTML = `<tr><td colspan="6" class="hint">${err.code}：${err.message}</td></tr>`;
  }
}

// 场景预设：一线只选情况，不面对字段；技术细节留在「高级字段」里
const SCENES = {
  normal:    { spec: "500ml", neighbors: "",      cancelled: "false", available: "true",  note: "",       attached: "true"  }, // 正常拣选
  similar:   { spec: "500ml", neighbors: "750ml", cancelled: "false", available: "true",  note: "",       attached: "true"  }, // 相似包装
  cancelled: { spec: "500ml", neighbors: "750ml", cancelled: "true",  available: "true",  note: "",       attached: "true"  }, // 订单已取消
  system:    { spec: "500ml", neighbors: "750ml", cancelled: "false", available: "false", note: "",       attached: "true"  }, // 系统中断
  note:      { spec: "500ml", neighbors: "750ml", cancelled: "false", available: "true",  note: "易碎品优先", attached: "false" }, // 说明未随单
};

function applyScene(name) {
  const preset = SCENES[name];                                          // 取预设
  if (!preset) return;                                                 // 未知场景
  $("#x-spec").value = preset.spec;                                     // 规格
  $("#x-neighbors").value = preset.neighbors;                           // 相邻规格
  $("#x-cancelled").value = preset.cancelled;                           // 取消状态
  $("#x-available").value = preset.available;                           // 系统可用
  $("#x-note").value = preset.note;                                     // 说明文本
  $("#x-attached").value = preset.attached;                             // 说明是否随单
  document.querySelectorAll("#x-scenes .btn").forEach((btn) => {        // 高亮当前场景
    btn.classList.toggle("primary", btn.dataset.scene === name);
  });
}

// 扫码上下文唯一组装入口：普通现场表单与复核员终端共用，避免两处字段口径漂移
function collectScanContext() {
  return {
    biz_id: $("#x-biz").value.trim(), sku: $("#x-sku").value.trim(),
    base_sku: $("#x-base").value.trim(), spec: $("#x-spec").value.trim(),
    neighbor_specs: $("#x-neighbors").value.split(",").map((x) => x.trim()).filter(Boolean),
    cancelled: $("#x-cancelled").value === "true",
    system_available: $("#x-available").value === "true",
    note_text: $("#x-note").value.trim(),
    note_attached: $("#x-attached").value === "true",
    data_asof: $("#x-asof").value.trim(),
  };
}

async function doScan() {
  if (!can("scan")) { $("#x-error").textContent = "E_PERM：当前角色不能执行扫码判定"; return; }   // 前端兜底
  const ctx = collectScanContext();                                     // 与终端共用上下文
  try {
    const decision = await api("/exec/scan", { method: "POST", body: { ctx } }); // 判定
    state.decisionId = decision.decision_id;                            // 记住编号
    $("#x-result").hidden = false;                                      // 显示结果
    const dedupeTip = decision.dedupe ? " · 刚已核对过，未重复出卡" : "";   // 去重提示
    $("#x-level").textContent = "判定：" + decision.level + " · 需人工：" +
      (decision.requires_human ? "是（" + decision.human_role + "）" : "否") + dedupeTip; // 结论
    $("#x-reasons").innerHTML = decision.reasons.length                        // 理由
      ? decision.reasons.map((r) => `<li><b>${r.rule_id}</b> ${r.message} <span class="tag">${r.fact_refs.join(",")}</span></li>`).join("")
      : "<li>未命中任何规则</li>";
    $("#x-dispose-row").hidden = decision.level === "pass" || !can("dispose");   // 放行或无处置权限时隐藏操作
    $("#x-error").textContent = "";                                     // 清空错误
    loadExec();                                                          // 刷新指标
  } catch (err) { $("#x-error").textContent = err.code + "：" + err.message; } // 错误
}

async function dispose(kind) {
  if (!state.decisionId) return;                                        // 无判定
  if (!can("dispose")) { $("#x-dispose-msg").textContent = "E_PERM：当前角色不能登记处置"; return; }   // 前端兜底
  const body = {                                                        // 处置载荷
    decision_id: state.decisionId, action: kind,
    operator: $("#x-operator").value.trim(), reason: $("#x-reason").value.trim(),
    confirmed_at: $("#x-confirmed").value.trim(),
  };
  try {
    await api("/exec/dispositions", { method: "POST", body });           // 提交
    $("#x-dispose-msg").textContent = "已记录处置：" + kind;             // 提示
    loadExec();                                                          // 刷新
  } catch (err) { $("#x-dispose-msg").textContent = err.code + "：" + err.message; } // 缺三要素会在此显示
}

// 事件绑定：外壳只绑一次，视图内部用函数调用
document.querySelectorAll(".nav-item").forEach((btn) => {                // 导航
  btn.onclick = () => switchView(btn.dataset.view);                      // 切换
});
$("#role").onchange = (e) => {                                           // 角色切换
  state.role = e.target.value;                                          // 记录
  window.WmsReport?.resetPage();                                        // 避免沿用上一角色的深分页
  switchView(state.view);                                               // 重新加载当前视图
};
document.querySelectorAll("#wiki-mode .seg-item").forEach((btn) => {     // 模式切换
  btn.onclick = () => {
    state.wikiMode = btn.dataset.mode;                                   // 记录模式
    document.querySelectorAll("#wiki-mode .seg-item").forEach((b) => b.classList.toggle("active", b === btn)); // 高亮
    loadWiki();                                                          // 重新加载
  };
});
$("#btn-create").onclick = createTask;                                    // 新建任务
$("#btn-run").onclick = runTask;                                          // 执行
$("#btn-refresh").onclick = refreshTask;                                  // 刷新
$("#btn-baseline-detail").onclick = () => switchView("tasks");            // 首页基线跳到完整口径表
$("#task-picker").onchange = async (e) => {                               // 选择历史任务
  state.taskId = e.target.value;                                         // 记录编号
  if (state.taskId) {                                                    // 非空才请求
    try { renderTask(await api("/tasks/" + state.taskId)); }             // 渲染所选任务
    catch (err) { setStatus(err.code + "：" + err.message, "err"); }      // 错误
  }
};
$("#btn-my-gates").onclick = async () => {                                // 切换待签核过滤
  state.gateOnly = !state.gateOnly;                                      // 翻转过滤
  state.taskId = "";                                                     // 清空选择，强制按过滤结果选
  await refreshTask();                                                   // 重新加载
};
$("#btn-approve").onclick = () => decideGate("approve");                  // 批准
$("#btn-reject").onclick = () => decideGate("reject");                    // 驳回
$("#btn-wiki-save").onclick = saveDraft;                                  // 保存草稿
$("#btn-mem-write").onclick = writeMemory;                                // 写入记忆
$("#btn-mem-search").onclick = searchMemory;                              // 检索记忆
$("#btn-mem-stats").onclick = loadMemory;                                 // 刷新统计
$("#btn-audit").onclick = loadAudit;                                      // 加载审计
$("#btn-x-scan").onclick = doScan;                                        // 执行判定
document.querySelectorAll("#x-scenes .btn").forEach((btn) => {            // 场景按钮
  btn.onclick = () => applyScene(btn.dataset.scene);                      // 一键填充
});
$("#btn-x-metrics").onclick = loadExec;                                   // 刷新指标
$("#btn-x-events").onclick = loadExecEvents;                              // 刷新交接记录
$("#btn-x-accept").onclick = () => dispose("accept");                     // 采纳
$("#btn-x-override").onclick = () => dispose("override");                 // 覆盖闭环
$("#btn-term-scan").onclick = termScan;                                   // 复核员终端扫码
$("#btn-term-accept").onclick = () => termDispose("accept");              // 终端确认接手
$("#btn-term-override").onclick = () => termDispose("override");          // 终端主管覆盖
$("#btn-term-reset").onclick = () => resetTerminalVerdict();              // 清空本票结果
$("#btn-term-advanced").onclick = () => {                                 // 展开高级字段
  const box = $("#term-advanced-box");
  box.open = !box.open;
};
$("#btn-term-full").onclick = () => {                                     // 全屏专注：隐藏控制台导航，Esc 退出
  const expanded = document.body.classList.toggle("terminal-expanded");
  $("#btn-term-full").textContent = expanded ? "退出全屏（Esc）" : "全屏专注";
};
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.body.classList.contains("terminal-expanded")) {
    document.body.classList.remove("terminal-expanded");
    $("#btn-term-full").textContent = "全屏专注";
  }
});
$("#btn-board-refresh").onclick = loadKanban;                             // 看板刷新
$("#btn-board-gates").onclick = () => { boardGateOnly = !boardGateOnly; loadKanban(); };
$("#btn-canvas-new").onclick = async () => {                              // 新建后回到画布显示新任务
  await createTask();
  if (state.taskId) { await loadCanvasTask(state.taskId); switchView("overview"); }
};
$("#btn-canvas-run").onclick = async () => {                              // 执行后回到画布刷新节点
  if (!state.taskId) { setStatus("请先新建或从共同看板选择方案", "err"); return; }
  await runTask();
  await loadCanvasTask(state.taskId);
  switchView("overview");
};
$("#btn-canvas-open-task").onclick = () => { if (state.taskId) { switchView("tasks"); refreshTask(); } };
document.addEventListener("keydown", (event) => {                         // 现场回车扫码，避免在输入框外误触
  if (event.key === "Enter" && state.view === "overview" && state.role === "operator" &&
      event.target.tagName !== "INPUT" && event.target.tagName !== "TEXTAREA") {
    termScan();
  }
});
window.addEventListener("message", (event) => {                          // 三维页回报加载状态
  if (event.origin !== location.origin || event.data?.type !== "fde:ready") return;
  twinReady = true;
  $("#twin-status").textContent = "三维场景已连接，可回放最近演示波次；不会向设备下发指令。";
  if (twinReplayPending) {                                               // 补齐加载前的回放点击
    twinReplayPending = false;
    $("#twin-frame").contentWindow?.postMessage({ type: "fde:replay-wave" }, location.origin);
  }
});

// 登录门禁：有令牌则用会话角色接管界面，无令牌回登录页（离线演示包除外）
function bootAuth() {
  const token = getToken();                                            // 取令牌
  // 原因：静态演示包没有后端，无法登录，mock.js 会置位 FDE_STATIC_DEMO 跳过门禁
  if (!token && !window.FDE_STATIC_DEMO) {                             // 未登录
    location.replace("./login.html");                                  // 回登录页
    return false;                                                      // 通知调用方停止加载
  }
  const raw = localStorage.getItem(KEY_USER);                          // 用户信息
  const chip = $("#user-chip");                                        // 用户标签
  const logout = $("#btn-logout");                                     // 退出按钮
  if (token) {                                                         // 已登录
    logout.hidden = false;                                             // 显示退出
    $("#role").disabled = true;                                        // 角色由会话决定，避免误切换
    $("#role-field").title = "角色由登录账号绑定，如需切换请退出后换账号登录";   // 说明原因
  }
  if (raw) {                                                           // 有缓存的用户信息
    try {
      const user = JSON.parse(raw);                                    // 解析
      const roleNames = { operator: "复核员", safety: "班组长 / 安全岗", engineer: "工程师", admin: "管理员", viewer: "参观者" };   // 岗位中文化
      chip.textContent = user.display_name + " · " + (roleNames[user.role] || user.role);   // 展示
      chip.hidden = false;                                             // 显示
      if (user.role) { state.role = user.role; $("#role").value = user.role; }   // 同步角色
    } catch (err) {
      localStorage.removeItem(KEY_USER);                               // 缓存损坏则清理
    }
  }
  applyRole();                                                         // 角色确定后立即裁剪导航与操作
  window.WmsReport?.resetPage();                                       // 切换账号后报表从第一页开始
  return true;                                                         // 允许继续
}

$("#btn-logout").onclick = async () => {                               // 退出登录
  try {
    await api("/auth/logout", { method: "POST" });                     // 服务端销毁令牌
  } catch (err) {
    // 原因：网络或令牌已失效都不该卡住用户，本地清理后同样能退出
  }
  redirectToLogin();                                                   // 清本地并回登录页
};

if (bootAuth()) {                                                      // 门禁通过才加载数据
  applyScene("similar");                                               // 默认高亮「相似包装」
  switchView("overview");                                              // 默认进入概览
}
