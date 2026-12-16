// WMS 报表：筛选、分页、图表、导入导出与 Agent 诊断；依赖 app.js 的 api/can/state
(() => {
  "use strict";                                                // 避免污染全局变量
  const PAGE_SIZE = 20;                                        // 每页明细行数
  const report = {                                             // 报表页局部状态
    tab: "inventory", page: 0, inventory: null, outbound: null,
    categories: [], nameBySku: {}, loaded: false, loading: false,
  };

  const el = (id) => document.getElementById(id);              // 按 id 取节点
  const number = (value) => Number(value || 0).toLocaleString("zh-CN");   // 千分位数字
  const percent = (value) => ((Number(value || 0) * 100).toFixed(2) + "%");   // 比率转百分比
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[ch]);                                                     // WMS 文本可能含特殊字符，统一转义防注入
  const shortTime = (value) => value ? String(value).replace("T", " ").slice(0, 16) : "未提供";   // 时间显示到分钟
  const query = (params) => {                                  // 过滤空值并编码查询串
    const search = new URLSearchParams();                      // 标准查询构造器
    Object.entries(params).forEach(([key, value]) => {         // 逐项检查
      if (value !== "" && value !== null && value !== undefined) search.set(key, value);   // 空值不传
    });
    return search.toString();                                  // 返回已编码字符串
  };

  function setError(message) {                                 // 显示或清除报表错误
    const box = el("wms-error");                               // 错误条
    box.hidden = !message;                                     // 无消息时隐藏
    box.textContent = message || "";                           // 保留后端中文错误
  }

  function inventoryParams() {                                 // 当前库存筛选条件
    return { q: el("wms-q").value.trim(), category: el("wms-category").value,
      risk: el("wms-risk").value };                            // 与后端字段一致
  }

  function outboundParams() {                                  // 当前出库筛选条件
    return { date_from: el("wms-date-from").value, date_to: el("wms-date-to").value,
      sku: el("wms-out-sku").value.trim() };                   // 日期由原生 date 控件给 YYYY-MM-DD
  }

  function batchLabel(invBatch, outBatch) {                    // 批次来源与时间
    const sources = [invBatch, outBatch].filter(Boolean).map((batch) => {
      const synthetic = String(batch.source).startsWith("SYNTHETIC");   // 明确区分演示与真实导入
      return `${batch.kind === "inventory" ? "库存" : "出库"}·${synthetic ? "合成演示批次" : "WMS 导入"} ${batch.batch_id}`;
    });
    el("wms-batch-source").textContent = sources.length ? sources.join(" / ") : "尚无数据批次";   // 顶部来源
    el("wms-batch-meta").innerHTML = [invBatch, outBatch].filter(Boolean).map((batch) => {
      const synthetic = String(batch.source).startsWith("SYNTHETIC");   // 每类批次单独标识
      return `<div><b>${batch.kind === "inventory" ? "库存快照" : "出库明细"}</b>
        <span class="report-source ${synthetic ? "demo" : "real"}">${synthetic ? "合成演示" : "WMS 导入"}</span>
        <small>${escapeHtml(batch.filename)} · ${number(batch.row_count)} 行</small>
        <small>导入时间 ${shortTime(batch.created_at)}</small></div>`;
    }).join("") || '<p class="hint">没有可展示的批次元数据。</p>';   // 批次可追溯
  }

  function renderKpis() {                                      // 渲染六项核心指标
    const invData = report.inventory || {};                     // 库存响应
    const outData = report.outbound || {};                      // 出库响应
    const hasInv = !!invData.batch;                             // 缺失批次不能显示成零库存
    const hasOut = !!outData.batch;                             // 缺失批次不能显示成零出库
    const inv = invData.kpis || {};                             // 库存指标
    const out = outData.kpis || {};                             // 出库指标
    el("wms-kpi-sku").textContent = hasInv ? number(inv.sku_count) : "—";   // SKU 数
    el("wms-kpi-location").textContent = hasInv ? `${number(inv.location_rows)} 个库位行（当前库存筛选）` : "尚未导入库存批次";   // 缺失说明
    el("wms-kpi-available").textContent = hasInv ? number(inv.available) : "—";   // 可用库存
    el("wms-kpi-onhand").textContent = hasInv ? `现有 ${number(inv.on_hand)} · 锁定 ${number(inv.locked)}` : "未接入，不按 0 处理";   // 现有与锁定
    el("wms-kpi-risk").textContent = hasInv ? `${number(inv.out_rows)} / ${number(inv.low_rows)}` : "—";   // 缺货与低库存
    el("wms-kpi-lines").textContent = hasOut ? `${number(out.lines)} / ${number(out.orders)}` : "—";   // 出库行与订单
    el("wms-kpi-qty").textContent = hasOut ? `出库数量 ${number(out.qty)}（当前出库筛选）` : "尚未导入出库批次";   // 数量
    el("wms-kpi-cancel").textContent = hasOut ? percent(out.cancel_rate) : "—";   // 取消率
    el("wms-kpi-cancel-lines").textContent = hasOut ? `${number(out.cancelled_lines)} 行取消 / ${number(out.lines)} 行明细` : "无分母，不计算比率";   // 口径
    el("wms-kpi-error").textContent = hasOut ? percent(out.error_rate) : "—";   // 异常率
    el("wms-kpi-error-lines").textContent = hasOut ? `${number(out.error_lines)} 行人工确认异常 / ${number(out.lines)} 行明细` : "无分母，不计算比率";   // 口径
  }

  function renderTrend() {                                     // 原生 SVG 出库柱状图
    const rows = report.outbound?.trend || [];                 // 日趋势
    const box = el("wms-trend");                               // 图容器
    if (!rows.length) { box.innerHTML = '<p class="hint">当前日期与 SKU 筛选下没有出库数据。</p>'; return; }   // 空状态
    const width = Math.max(560, rows.length * 82);             // 日期多时允许横向滚动，保证标签不重叠
    const height = 190;                                        // 图高
    const base = 146;                                          // 基线纵坐标
    const max = Math.max(...rows.map((row) => Number(row.qty || 0)), 1);   // 最大数量
    const bars = rows.map((row, index) => {                    // 逐日绘制
      const x = 48 + index * 82;                               // 柱间距
      const barHeight = Math.max(2, Math.round(Number(row.qty || 0) / max * 104));   // 按最大值缩放
      const y = base - barHeight;                              // 柱顶
      const day = String(row.day).slice(5);                    // 只显示 MM-DD
      const trouble = Number(row.errors || 0) > 0;             // 有异常用警示色
      return `<g class="report-bar-group">
        <rect x="${x}" y="${y}" width="38" height="${barHeight}" rx="4" class="report-bar ${trouble ? "has-error" : ""}">
          <title>${escapeHtml(row.day)}：数量 ${row.qty}，${row.lines} 行，异常 ${row.errors} 行，取消 ${row.cancelled} 行</title>
        </rect>
        <text x="${x + 19}" y="${y - 7}" text-anchor="middle" class="report-bar-value">${number(row.qty)}</text>
        <text x="${x + 19}" y="${base + 19}" text-anchor="middle" class="report-axis">${day}</text>
        <text x="${x + 19}" y="${base + 36}" text-anchor="middle" class="report-axis-sub">${row.lines} 行${row.errors ? ` · 异常 ${row.errors}` : ""}</text>
      </g>`;                                                   // title 提供原生悬停明细
    }).join("");
    box.innerHTML = `<div class="report-chart-scroll"><svg viewBox="0 0 ${width} ${height}" style="min-width:${width}px" role="presentation">
      <line x1="34" y1="${base}" x2="${width - 16}" y2="${base}" class="report-grid-line"></line>${bars}
    </svg></div>`;                                             // 无第三方图表库，离线包可直接运行
  }

  function renderCategories() {                                // 分类库存分布条
    const rows = report.categories || [];                      // 全批分类汇总
    const box = el("wms-categories");                          // 容器
    if (!rows.length) { box.innerHTML = '<p class="hint">暂无分类数据。</p>'; return; }   // 空状态
    const max = Math.max(...rows.map((row) => Number(row.on_hand || 0)), 1);   // 最大现有量
    box.innerHTML = rows.map((row) => {                        // 逐分类
      const width = Math.max(2, Math.round(Number(row.on_hand || 0) / max * 100));   // 相对宽度
      return `<div class="report-cat-row">
        <div><b>${escapeHtml(row.category || "未分类")}</b><span>${row.sku_count} SKU · 可用 ${number(row.available)}</span></div>
        <div class="report-cat-track"><i style="width:${width}%"></i></div>
        <em>${number(row.on_hand)}</em></div>`;                // 数字直接来自 SQL
    }).join("");
  }

  function renderSkuRisks() {                                  // 异常/取消 SKU 表
    const rows = report.outbound?.sku_risks || [];             // 后端最多返回 8 个
    const body = el("wms-sku-risks");                          // 表体
    if (!rows.length) { body.innerHTML = '<tr><td colspan="5" class="hint">当前筛选没有取消或异常 SKU。</td></tr>'; return; }   // 空
    body.innerHTML = rows.map((row) => `<tr>
      <td><button class="report-sku-link" data-wms-sku="${escapeHtml(row.sku)}" type="button">${escapeHtml(row.sku)}</button></td>
      <td>${number(row.lines)}</td><td>${number(row.qty)}</td>
      <td>${number(row.cancelled)}</td><td class="${row.errors ? "report-danger-text" : ""}">${number(row.errors)}</td>
    </tr>`).join("");                                          // 点击 SKU 联动出库筛选
    body.querySelectorAll("[data-wms-sku]").forEach((button) => {   // 绑定下钻
      button.onclick = () => {                                 // 切到出库页并按精确 SKU 过滤
        switchTab("outbound");                                 // 先切换页签
        el("wms-out-sku").value = button.dataset.wmsSku;        // 填入 SKU
        report.page = 0;                                       // 回到第一页
        loadOutbound();                                        // 重新查询
      };
    });
  }

  function riskTag(risk) {                                     // 库存风险标签
    const labels = { out: "缺货", low: "低库存", ok: "正常" };   // 中文
    return `<span class="report-risk ${risk}">${labels[risk] || escapeHtml(risk)}</span>`;   // 颜色由 CSS 区分
  }

  function renderInventoryRows() {                             // 当前页库存明细
    const rows = report.inventory?.items || [];                // 明细
    const body = el("wms-inv-body");                           // 表体
    if (!rows.length) { body.innerHTML = '<tr><td colspan="9" class="hint">没有符合筛选条件的库存行。</td></tr>'; return; }   // 空结果
    body.innerHTML = rows.map((row) => `<tr>
      <td><b>${escapeHtml(row.sku)}</b><small class="report-cell-sub">${escapeHtml(row.name)}</small></td>
      <td>${escapeHtml(row.category)}</td><td>${escapeHtml(row.location)}</td>
      <td class="num">${number(row.on_hand)}</td><td class="num">${number(row.locked)}</td>
      <td class="num ${row.available <= 0 ? "report-danger-text" : ""}">${number(row.available)}</td>
      <td class="num">${number(row.safety_stock)}</td><td>${riskTag(row.risk)}</td>
      <td>${shortTime(row.updated_at)}</td></tr>`).join("");   // 单位暂随品名隐藏，避免表格过宽
  }

  function renderOutboundRows() {                              // 当前页出库明细
    const rows = report.outbound?.items || [];                // 明细
    const body = el("wms-out-body");                           // 表体
    if (!rows.length) { body.innerHTML = '<tr><td colspan="8" class="hint">没有符合筛选条件的出库行。</td></tr>'; return; }   // 空结果
    body.innerHTML = rows.map((row) => `<tr>
      <td>${shortTime(row.created_at)}</td>
      <td><b>${escapeHtml(row.biz_id)}</b><small class="report-cell-sub">行 ${escapeHtml(row.line_id)}</small></td>
      <td><button class="report-sku-link" data-wms-inv-sku="${escapeHtml(row.sku)}" type="button">${escapeHtml(row.sku)}</button></td>
      <td class="num">${number(row.qty)}</td><td>${escapeHtml(row.status)}</td>
      <td>${row.cancelled ? '<span class="report-risk low">已取消</span>' : "—"}</td>
      <td>${row.is_error ? `<span class="report-risk out">${escapeHtml(row.error_type || "异常")}</span>` : "—"}</td>
      <td>${escapeHtml(row.note || "")}</td></tr>`).join("");   // 原始备注仅展示 WMS 文本
    body.querySelectorAll("[data-wms-inv-sku]").forEach((button) => {   // 出库反查库存
      button.onclick = () => {                                 // 切回库存并按 SKU 搜索
        switchTab("inventory");                                // 库存页签
        el("wms-q").value = button.dataset.wmsInvSku;           // 关键词
        report.page = 0;                                       // 第一页
        loadInventory();                                       // 查询
      };
    });
  }

  function renderPager() {                                     // 分页状态与按钮
    const data = report.tab === "inventory" ? report.inventory : report.outbound;   // 当前数据
    if (!data?.batch) {                                        // 无批次时不显示“第 1/1 页 共 0 行”
      el("wms-page-info").textContent = "尚未导入该类数据";       // 明确缺失
      el("wms-prev").disabled = true; el("wms-next").disabled = true;   // 禁用翻页
      return;
    }
    const total = Number(data.total || 0);                     // 筛选后总行数
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));   // 总页数
    const current = Math.min(report.page + 1, pages);          // 当前页
    el("wms-page-info").textContent = `第 ${current} / ${pages} 页 · 共 ${number(total)} 行 · 每页 ${PAGE_SIZE} 行`;   // 明确总数
    el("wms-prev").disabled = report.page <= 0 || report.loading;   // 首页禁用
    el("wms-next").disabled = report.page + 1 >= pages || report.loading;   // 末页禁用
  }

  function renderEmpty() {                                     // 两类批次均无数据时的空状态
    const noInv = !report.inventory?.batch;                    // 无库存批次
    const noOut = !report.outbound?.batch;                     // 无出库批次
    const empty = noInv && noOut;                              // 两边都空才显示整页空态
    el("wms-export").disabled = noInv;                          // 无库存批次不导出只有表头的文件
    el("wms-empty").hidden = !empty;                           // 显示空态
    el("wms-kpis").hidden = false;                             // 单类缺失时仍显示另一类，缺失项用 —
    document.querySelector(".report-analytics").hidden = empty;   // 两类都无才隐藏图表
    if (noInv) el("wms-inv-body").innerHTML = '<tr><td colspan="9" class="hint">暂无库存批次；请由工程师或管理员导入。</td></tr>';   // 库存空
    if (noOut) el("wms-out-body").innerHTML = '<tr><td colspan="8" class="hint">暂无出库批次；请由工程师或管理员导入。</td></tr>';   // 出库空
    if (noOut) el("wms-trend").innerHTML = '<p class="hint">尚未导入出库批次，不按零出库绘制。</p>';   // 趋势缺失
    if (noOut) el("wms-sku-risks").innerHTML = '<tr><td colspan="5" class="hint">暂无出库批次。</td></tr>';   // 风险表缺失
    if (noInv) el("wms-categories").innerHTML = '<p class="hint">尚未导入库存批次，不按零库存绘制。</p>';   // 分类缺失
  }

  async function loadInventory() {                             // 加载库存页
    const params = { ...inventoryParams(), limit: PAGE_SIZE, offset: report.page * PAGE_SIZE };   // 分页参数
    const data = await api("/wms/inventory?" + query(params));  // 请求后端
    report.inventory = data;                                   // 保存
    report.categories = data.categories || [];                 // 分类汇总
    const options = data.categories.map((row) => row.category).filter(Boolean);   // 当前批次分类
    const selected = el("wms-category").value;                  // 保留用户选择
    el("wms-category").innerHTML = '<option value="">全部分类</option>' + options.map((name) =>
      `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("");   // 重建分类选项
    el("wms-category").value = selected;                        // 选中仍存在的分类
    renderInventoryRows();                                     // 明细
    renderCategories();                                        // 分类图
    renderKpis();                                              // KPI 同时使用出库缓存
    renderPager();                                             // 分页
    batchLabel(data.batch, report.outbound?.batch);            // 批次
    return data;                                               // 供组合加载复用
  }

  async function loadOutbound() {                              // 加载出库页
    const params = { ...outboundParams(), limit: PAGE_SIZE, offset: report.page * PAGE_SIZE };   // 分页参数
    const data = await api("/wms/outbound?" + query(params));   // 请求后端
    report.outbound = data;                                    // 保存
    renderOutboundRows();                                      // 明细
    renderTrend();                                             // 趋势
    renderSkuRisks();                                          // SKU 风险
    renderKpis();                                              // KPI
    renderPager();                                             // 分页
    batchLabel(report.inventory?.batch, data.batch);           // 批次
    return data;                                               // 供组合加载复用
  }

  async function loadAll() {                                   // 首次或刷新时同时加载两类数据
    if (report.loading) return;                                // 防止重复请求
    report.loading = true;                                     // 锁
    setError("");                                              // 清错误
    renderPager();                                             // 禁用分页
    try {
      const invParams = { ...inventoryParams(), limit: PAGE_SIZE, offset: report.tab === "inventory" ? report.page * PAGE_SIZE : 0 };   // 库存分页
      const outParams = { ...outboundParams(), limit: PAGE_SIZE, offset: report.tab === "outbound" ? report.page * PAGE_SIZE : 0 };   // 出库分页
      const [inv, out] = await Promise.all([                   // 两类数据独立查询、并行加载
        api("/wms/inventory?" + query(invParams)),
        api("/wms/outbound?" + query(outParams)),
      ]);
      report.inventory = inv;                                  // 库存
      report.outbound = out;                                   // 出库
      report.categories = inv.categories || [];                // 分类
      renderAll();                                             // 统一渲染
      report.loaded = true;                                    // 标记已加载
    } catch (err) {
      setError(`${err.code || "E_REPORT"}：${err.message}`);    // 显示权限或网络错误
    } finally {
      report.loading = false;                                  // 解锁
      renderPager();                                           // 恢复按钮
    }
  }

  function renderAll() {                                       // 全量重绘
    if (!report.inventory || !report.outbound) return;         // 数据未齐不渲染
    const options = (report.inventory.categories || []).map((row) => row.category).filter(Boolean);   // 分类选项
    const selected = el("wms-category").value;                  // 当前分类
    el("wms-category").innerHTML = '<option value="">全部分类</option>' + options.map((name) =>
      `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("");   // 防注入
    el("wms-category").value = selected;                        // 保留筛选
    renderKpis();                                              // 指标
    renderTrend();                                             // 趋势
    renderCategories();                                        // 分类
    renderSkuRisks();                                          // 风险 SKU
    renderInventoryRows();                                     // 库存表
    renderOutboundRows();                                      // 出库表
    renderPager();                                             // 分页
    batchLabel(report.inventory.batch, report.outbound.batch);  // 来源
    renderEmpty();                                             // 空态
  }

  function switchTab(tab) {                                    // 切换库存/出库页签
    report.tab = tab;                                          // 记录
    report.page = 0;                                           // 每个页签独立从第一页开始
    const inventory = tab === "inventory";                     // 是否库存
    el("wms-tab-inventory").classList.toggle("active", inventory);   // 高亮
    el("wms-tab-outbound").classList.toggle("active", !inventory);    // 高亮
    el("wms-tab-inventory").setAttribute("aria-selected", String(inventory));   // 无障碍状态
    el("wms-tab-outbound").setAttribute("aria-selected", String(!inventory));   // 无障碍状态
    el("wms-inv-filters").hidden = !inventory;                 // 筛选区
    el("wms-out-filters").hidden = inventory;                  // 筛选区
    el("wms-inv-table").hidden = !inventory;                   // 表格
    el("wms-out-table").hidden = inventory;                    // 表格
    el("wms-export").hidden = !inventory;                      // 导出仅库存
    el("wms-export").disabled = inventory && !report.inventory?.batch;   // 无库存批次时禁止导出空表
    renderPager();                                             // 按当前类型重算
  }

  async function search(tab) {                                 // 筛选按钮
    report.tab = tab;                                          // 保证当前类型
    report.page = 0;                                           // 回到第一页
    setError("");                                              // 清错
    try {
      if (tab === "inventory") await loadInventory();          // 库存筛选
      else await loadOutbound();                               // 出库筛选
      renderEmpty();                                           // 更新空态
    } catch (err) { setError(`${err.code}：${err.message}`); }  // 失败保留旧数据
  }

  async function changePage(delta) {                           // 上一页/下一页
    report.page = Math.max(0, report.page + delta);            // 不允许负偏移
    try {
      if (report.tab === "inventory") await loadInventory();   // 库存翻页
      else await loadOutbound();                               // 出库翻页
    } catch (err) { setError(`${err.code}：${err.message}`); }   // 错误提示
  }

  async function exportInventory() {                           // 下载当前筛选库存 CSV
    if (!can("reportRead")) return;                            // 所有合法角色均可读
    const params = query(inventoryParams());                   // 与当前筛选一致
    const token = getToken();                                  // 登录令牌
    const headers = { "X-Role": state.role };                  // 演示角色头
    if (token) headers.Authorization = "Bearer " + token;      // 登录态
    try {
      const response = await fetch("/v1/wms/export/inventory?" + params, { headers });   // 原生存取文件
      if (!response.ok) {                                      // 错误可能是统一 JSON
        const payload = await response.json().catch(() => null);   // 尝试解析
        throw new Error(payload?.error?.msg || `导出失败（${response.status}）`);   // 中文错误
      }
      const blob = await response.blob();                      // 二进制 CSV
      const url = URL.createObjectURL(blob);                   // 临时下载地址
      const link = document.createElement("a");                // 动态链接
      link.href = url;                                         // 文件地址
      link.download = "wms-inventory.csv";                     // 文件名
      document.body.appendChild(link);                         // Firefox 需要挂载
      link.click();                                            // 触发下载
      link.remove();                                           // 清理节点
      setTimeout(() => URL.revokeObjectURL(url), 1000);         // 延迟释放，避免下载中断
    } catch (err) { setError(err.message); }                   // 显示错误
  }

  async function importCsv() {                                 // 读取文件并提交文本
    if (!can("wmsImport")) {                                   // 前端兜底，后端仍会校验
      el("wms-import-result").textContent = "当前岗位没有导入权限；仅工程师或管理员可建立新批次。";   // 明确提示
      return;
    }
    const file = el("wms-file").files?.[0];                    // 选中的文件
    if (!file) { el("wms-import-result").textContent = "请先选择 UTF-8 编码的 CSV 文件。"; return; }   // 未选文件
    if (file.size > 20 * 1024 * 1024) {                        // 与后端 20MB 限制一致
      el("wms-import-result").textContent = "文件超过 20MB，请先按日期或仓库拆分后导入。"; return;   // 拒绝超大文件
    }
    const kind = el("wms-import-kind").value;                  // inventory/outbound
    const button = el("wms-import-btn");                       // 按钮
    button.disabled = true;                                    // 防止重复提交
    el("wms-import-result").textContent = `正在读取 ${file.name} 并校验列名…`;   // 进度
    try {
      const content = await file.text();                       // 浏览器按 UTF-8 读取；支持 BOM
      const result = await api(`/wms/import/${kind}`, { method: "POST",
        body: { filename: file.name, content } });             // 发送 CSV 全文
      el("wms-import-result").textContent = `导入成功：${result.batch_id}，${result.rows} 行` +
        (result.skipped ? `，跳过重复 ${result.skipped} 行` : "") + "。报表已切换到最新批次。";   // 批次结果
      report.page = 0;                                         // 新批次回第一页
      // 原因：旧批次的关键词/日期/SKU 在新批次可能不存在，导入后保留筛选会被误读为导入失败
      if (kind === "inventory") {                              // 新库存快照清空库存筛选
        el("wms-q").value = ""; el("wms-category").value = ""; el("wms-risk").value = "";   // 重置
      } else {                                                 // 新出库批次清空出库筛选
        el("wms-date-from").value = ""; el("wms-date-to").value = ""; el("wms-out-sku").value = "";   // 重置
      }
      switchTab(kind === "inventory" ? "inventory" : "outbound");   // 切到刚导入的数据类型
      await loadAll();                                         // 刷新两类报表
    } catch (err) {
      el("wms-import-result").textContent = `${err.code || "E_IMPORT"}：${err.message}`;   // 显示具体行号
    } finally { button.disabled = false; }                     // 恢复按钮
  }

  function renderInsight(data) {                               // 渲染 Agent 诊断
    const sourceNames = { rules: "确定性规则", llm: "已校验模型诊断", rules_fallback: "规则降级" };   // 来源中文
    el("wms-agent-meta").innerHTML = `<span class="report-source ${data.source === "llm" ? "real" : "demo"}">${sourceNames[data.source] || escapeHtml(data.source)}</span>
      <span>trace_id：<code>${escapeHtml(data.trace_id || "未生成")}</code></span>
      <span>prompt：wms-insight-v1</span>`;                    // 审计信息
    el("wms-agent-summary").textContent = data.summary || "无结论";   // 总结
    const findings = data.findings || [];                      // 发现列表
    el("wms-findings").innerHTML = findings.map((item) => `<article class="report-finding ${escapeHtml(item.severity)}">
      <div><span class="report-severity ${escapeHtml(item.severity)}">${{ info: "提示", warning: "关注", critical: "紧急" }[item.severity] || escapeHtml(item.severity)}</span>
        <b>${escapeHtml(item.title)}</b></div>
      <p>${escapeHtml(item.recommendation)}</p>
      <small>责任建议：${escapeHtml(item.owner)} · SKU：${(item.skus || []).map(escapeHtml).join("、") || "见指标"}</small>
      <small class="report-evidence">证据：${(item.evidence || []).map(escapeHtml).join(" / ")}</small>
    </article>`).join("") || '<p class="hint">当前批次没有命中规则异常。</p>';   // 无发现也是真实结果
    const questions = data.questions || [];                    // 待人工确认
    el("wms-questions").innerHTML = questions.length ? `<h4>需要人工确认</h4><ul>${questions.map((q) => `<li>${escapeHtml(q)}</li>`).join("")}</ul>` : "";   // 问题列表
    const quality = data.data_quality || [];                   // 数据质量
    el("wms-quality").innerHTML = quality.map((q) => `<li>${escapeHtml(q)}</li>`).join("");   // 口径与来源
    if (data.note) {                                           // 降级原因或模型说明
      const li = document.createElement("li");                 // 单独追加，避免覆盖质量口径
      li.textContent = data.note;                              // 后端截断的错误说明
      el("wms-quality").appendChild(li);                      // 显示
    }
  }

  async function runAgent() {                                  // 请求 Harness 诊断
    const button = el("wms-agent-run");                        // 按钮
    button.disabled = true;                                    // 防重复
    button.textContent = "正在核对证据…";                       // 进度
    el("wms-agent-meta").textContent = "SQL 汇总已完成，Agent 正在生成可追溯诊断…";   // 状态
    try {
      const data = await api("/wms/agent/insight", { method: "POST" });   // 无请求体
      renderInsight(data);                                     // 渲染
    } catch (err) {
      el("wms-agent-meta").textContent = `${err.code || "E_AGENT"}：${err.message}`;   // 失败原因
    } finally {
      button.disabled = false;                                 // 恢复
      button.textContent = "重新生成诊断";                      // 可再次运行
    }
  }

  function initReport() {                                      // 绑定报表页事件，仅执行一次
    if (!el("wms-refresh") || el("wms-refresh").dataset.bound) return;   // 防止重复绑定
    el("wms-refresh").dataset.bound = "1";                     // 标记
    el("wms-refresh").onclick = loadAll;                       // 刷新
    el("wms-inv-search").onclick = () => search("inventory");   // 库存筛选
    el("wms-out-search").onclick = () => search("outbound");    // 出库筛选
    el("wms-inv-reset").onclick = () => {                      // 重置库存
      el("wms-q").value = ""; el("wms-category").value = ""; el("wms-risk").value = "";   // 清空
      search("inventory");                                     // 重查
    };
    el("wms-out-reset").onclick = () => {                      // 重置出库
      el("wms-date-from").value = ""; el("wms-date-to").value = ""; el("wms-out-sku").value = "";   // 清空
      search("outbound");                                      // 重查
    };
    document.querySelectorAll("[data-wms-tab]").forEach((button) => {   // 页签
      button.onclick = () => switchTab(button.dataset.wmsTab);   // 切换
    });
    el("wms-prev").onclick = () => changePage(-1);              // 上一页
    el("wms-next").onclick = () => changePage(1);               // 下一页
    el("wms-export").onclick = exportInventory;                 // 导出
    el("wms-import-btn").onclick = importCsv;                   // 导入
    el("wms-agent-run").onclick = runAgent;                     // Agent
    el("wms-q").addEventListener("keydown", (event) => {       // 关键词回车查询
      if (event.key === "Enter") search("inventory");           // 不触发表单提交
    });
    el("wms-out-sku").addEventListener("keydown", (event) => {  // SKU 回车查询
      if (event.key === "Enter") search("outbound");            // 查询
    });
  }

  window.WmsReport = {                                         // 暴露最小路由接口给 app.js
    init: initReport,                                          // 初始化事件
    load: loadAll,                                             // 切到报表页时加载
    resetPage: () => { report.page = 0; },                      // 角色切换后回到第一页
  };
})();
