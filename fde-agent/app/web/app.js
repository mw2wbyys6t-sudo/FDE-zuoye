// 前端入口：零构建原生 JS，所有数据来自 /v1 接口
const $ = (sel) => document.querySelector(sel);                 // 选择器简写
const KEY_TOKEN = "fde.token";                                  // 登录令牌存储键
const KEY_USER = "fde.user";                                    // 登录用户存储键
const state = { role: "engineer", view: "overview", taskId: "", wikiMode: "user", slug: "", decisionId: "", gateOnly: false }; // 页面状态

// 角色能力矩阵：只负责界面呈现；真正的权限仍由后端各路由二次校验
const ROLE_META = {
  viewer: {
    title: "参观者 · 只读工作台",
    mission: "查看服务、知识与已发布规则，不参与现场判定和任务操作。",
    cards: ["health", "kb", "mem", "wiki"],
    guide: ["浏览知识库事实与当前角色可见的已发布 Wiki。", "在「记忆与审计」中检索已共享的记忆条目。", "三维场景可旋转查看并回放历史波次，但不能扫码或处置。"],
    shortcuts: [{ view: "wiki", text: "打开知识 Wiki" }, { view: "memory", text: "检索记忆" }],
  },
  operator: {
    title: "复核员 · 现场工作台",
    mission: "执行扫码判定、登记挂起处置，并跟踪自己班组的未闭环票据。",
    cards: ["health", "kb", "mem", "wiki", "scans", "holds"],
    guide: ["在「现场执行」选择现场情形后执行判定；挂起票必须补齐接手人、原因、确认时间。", "「任务编排」可查看方案与签核进度，但不能新建、执行或签核任务。", "三维场景中可运行波次、点击红箱登记处置；Wiki 与记忆为只读。"],
    shortcuts: [{ view: "exec", text: "进入现场执行" }, { view: "scene", text: "打开三维仿真" }],
  },
  safety: {
    title: "班组长 · 签核与闭环工作台",
    mission: "处理待签核编排、跟进未闭环与超时挂起；不负责建任务和知识编辑。",
    cards: ["health", "kb", "mem", "wiki", "scans", "holds", "tasks"],
    guide: ["在「任务编排」的任务下拉中选择 awaiting_gate 任务，核对方案后批准或驳回。", "在「现场执行」查看判定、未闭环与超时情况；扫码由复核员或工程师完成。", "三维场景可回放波次并处置挂起票；Wiki 只读，审计仅管理员可见。"],
    shortcuts: [{ view: "tasks", text: "处理待签核任务" }, { view: "exec", text: "查看现场闭环" }],
  },
  engineer: {
    title: "工程师 · 编排与知识工作台",
    mission: "创建并执行编排、核对冲突与方案、维护 Wiki 草稿和工程记忆。",
    cards: ["health", "kb", "mem", "wiki", "scans", "holds"],
    guide: ["在「任务编排」新建任务并执行四步，核验通过后交由 safety/admin 签核。", "「知识 Wiki」编辑模式可创建草稿，但发布与回滚需管理员。", "可写入工程记忆、扫码验证规则和导入历史数据；不能代替班组长签核。"],
    shortcuts: [{ view: "tasks", text: "新建并执行任务" }, { view: "wiki", text: "编辑 Wiki 草稿" }, { view: "scene", text: "三维规则验证" }],
  },
  admin: {
    title: "管理员 · 全量运营工作台",
    mission: "拥有编排、现场、知识发布、审计与签核的全部入口。",
    cards: ["health", "kb", "mem", "wiki", "scans", "holds", "tasks"],
    guide: ["可创建/执行任务，也可直接批准或驳回待签核项。", "Wiki 编辑模式可创建、发布、回滚；「记忆与审计」可查看完整审计。", "现场执行支持扫码、处置与指标查看；所有写操作仍会经过服务端校验。"],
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
  $("#crumbs").textContent = ({ overview: "概览", tasks: "任务编排", wiki: "知识 Wiki",
    memory: "记忆与审计", exec: "现场执行" })[view];               // 面包屑
  const loaders = { overview: loadOverview, tasks: refreshTask, wiki: loadWiki,
    memory: loadMemory, exec: loadExec };                          // 路由表
  loaders[view]?.();                                                    // 触发加载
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
    if (can("execMetrics")) requests.push(api("/exec/metrics"));         // 现场指标
    if (can("gate")) requests.push(api("/tasks?state=awaiting_gate&limit=100"));   // 待签核
    const [health, kb, mem, wiki, exec, tasks] = await Promise.all(requests);   // 并行拉取
    $("#m-health").textContent = health.status.toUpperCase();           // 状态值
    $("#m-env").textContent = "env=" + health.env + " · provider=" + health.model_provider; // 环境
    $("#m-facts").textContent = kb.facts;                               // 事实数
    $("#m-dims").textContent = Object.entries(kb.dimensions).map(([k, v]) => k + " " + v).join(" · "); // 维度分布
    $("#m-mem").textContent = mem.total;                                // 记忆数
    $("#m-conflict").textContent = "冲突 " + mem.conflicts + " · " + JSON.stringify(mem.layers); // 分层
    $("#m-wiki").textContent = wiki.count;                              // 页面数
    $("#m-wiki-hint").textContent = "仅统计当前角色可见的已发布页面";       // 口径说明
    if (exec) {                                                         // 有权限的角色才请求
      $("#m-scans").textContent = exec.scans;                           // 判定次数
      $("#m-scans-sub").textContent = "提示 " + exec.hints + " · 挂起 " + exec.holds + " · 闭环率 " +
        (exec.closure_rate * 100).toFixed(0) + "%";                     // 结构分布
      $("#m-holds").textContent = exec.unresolved_holds;                // 未闭环
      $("#m-holds-sub").textContent = "超时 " + exec.overdue_holds + " · 去重命中 " + exec.dedupe_hits; // 阈值
    }
    if (tasks) {                                                        // 签核角色
      $("#m-gates").textContent = tasks.count;                          // 待签核数
      $("#m-gates-sub").textContent = tasks.count
        ? "最近：" + tasks.items[0].task_id + " · " + tasks.items[0].updated_at.slice(5, 16)
        : "当前没有等待人工签核的任务";                                  // 最近任务
    }
    setStatus("已连接", "ok");                                          // 顶栏
  } catch (err) {                                                       // 失败
    setStatus(err.code + "：" + err.message, "err");                     // 显示错误
  }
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
  if (!state.taskId) { $("#task-meta").textContent = "暂无任务；工程师或管理员可先创建"; return; } // 无任务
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
    picker.innerHTML = '<option value="">选择最近任务…</option>' + data.items.map((t) =>
      `<option value="${t.task_id}">${t.task_id} · ${t.state} · ${t.updated_at.slice(5, 16)}</option>`).join("");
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

const STEP_ORDER = ["conflicts", "baseline", "design", "verify"];      // 固定步骤
function renderTask(task) {
  $("#task-meta").textContent = "task_id=" + task.task_id + " · state=" + task.state + " · 角色=" + task.role; // 元信息
  const done = new Set(task.done_steps || []);                          // 已完成集合
  $("#task-steps").innerHTML = STEP_ORDER.map((s) =>                          // 渲染步骤
    `<span class="step ${done.has(s) ? "done" : ""}">${s}</span>`).join("");
  const gate = task.gate;                                               // 签核信息
  const canDecide = can("gate");                                        // 当前角色能否签核
  $("#task-gate").hidden = !gate || !canDecide;                         // 无签核权限不显示整张卡
  $("#g-actions").hidden = !gate || gate.status !== "pending";          // 已处理后隐藏操作行
  if (gate) {                                                           // 渲染签核卡
    $("#g-reason").textContent = "原因：" + gate.reason + " · 需要角色：" + gate.required_roles.join("/");
    $("#g-result").textContent = gate.status === "pending"
      ? (canDecide ? "当前账号可签核。" : "等待班组长或管理员处理。")
      : "已由 " + gate.decided_by + " 于 " + gate.decided_at + " 处理";
  }
  const design = task.payload?.design;                                  // 方案
  $("#task-design").hidden = !design;                                   // 有方案才显示
  if (!design) return;                                                  // 提前结束
  $("#d-scope").textContent = design.pilot_scope;                       // 范围
  $("#d-rules").innerHTML = design.rules.map((r) => `<li>${r.rule_id} ${r.trigger}</li>`).join("");       // 规则
  $("#d-accept").innerHTML = design.acceptance.map((x) => `<li>${x}</li>`).join("");                     // 验收
  $("#d-boundary").innerHTML = design.boundary.map((x) => `<li>${x}</li>`).join("");                     // 边界
  $("#d-questions").innerHTML = (design.open_questions || []).slice(0, 6).map((x) => `<li>${x}</li>`).join(""); // 待答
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
      ? "编辑模式：可见草稿与已发布页面，可创建、发布、回滚。"
      : "编辑模式：可创建草稿和更新内容；发布与回滚需管理员。")
    : "阅读模式：只读已发布且当前角色可见的页面；草稿与审计不对该角色开放。";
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
    $("#mem-stats").textContent = "总数 " + stats.total + " · 分层 " + JSON.stringify(stats.layers) +
      " · 冲突 " + stats.conflicts;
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
      `<li>${m.layer} · ${m.text} <span class="tag">${m.fact_refs.join(",") || "无编号"}</span></li>`).join("");
  } catch (err) { setStatus(err.code + "：" + err.message, "err"); }    // 错误
}

async function loadAudit() {
  try {
    const data = await api("/wiki/audit");                               // 审计
    $("#audit-body").innerHTML = data.entries.slice().reverse().map((e) => // 倒序渲染
      `<tr><td>${e.created_at.slice(5, 19)}</td><td>${e.action}</td><td>${e.slug}</td><td>${e.role}</td><td>v${e.version}</td></tr>`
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
    $("#x-rules").textContent = "规则版本 " + m.rule_version + " · " + JSON.stringify(m.by_rule); // 分规则
    $("#x-levels").textContent = m.hints + " / " + m.holds;             // 提示/挂起
    $("#x-unresolved").textContent = m.unresolved_holds;                // 未闭环
    $("#x-overdue").textContent = "超时 " + m.overdue_holds + " · 去重 " + m.dedupe_hits; // 超时与去重
    $("#x-closure").textContent = (m.closure_rate * 100).toFixed(0) + "%"; // 闭环率
  } catch (err) { $("#x-error").textContent = err.code + "：" + err.message; } // 无权限时提示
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

async function doScan() {
  if (!can("scan")) { $("#x-error").textContent = "E_PERM：当前角色不能执行扫码判定"; return; }   // 前端兜底
  const ctx = {                                                         // 组装上下文
    biz_id: $("#x-biz").value.trim(), sku: $("#x-sku").value.trim(),
    base_sku: $("#x-base").value.trim(), spec: $("#x-spec").value.trim(),
    neighbor_specs: $("#x-neighbors").value.split(",").map((x) => x.trim()).filter(Boolean),
    cancelled: $("#x-cancelled").value === "true",
    system_available: $("#x-available").value === "true",
    note_text: $("#x-note").value.trim(),
    note_attached: $("#x-attached").value === "true",
    data_asof: $("#x-asof").value.trim(),
  };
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
$("#btn-x-accept").onclick = () => dispose("accept");                     // 采纳
$("#btn-x-override").onclick = () => dispose("override");                 // 覆盖闭环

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
      chip.textContent = user.display_name + " · " + user.role;        // 展示
      chip.hidden = false;                                             // 显示
      if (user.role) { state.role = user.role; $("#role").value = user.role; }   // 同步角色
    } catch (err) {
      localStorage.removeItem(KEY_USER);                               // 缓存损坏则清理
    }
  }
  applyRole();                                                         // 角色确定后立即裁剪导航与操作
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
