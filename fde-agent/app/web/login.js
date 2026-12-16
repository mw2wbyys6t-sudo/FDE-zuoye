// 登录页：账号口令换令牌，成功后写入本机会话并进入控制台
const $ = (sel) => document.querySelector(sel);                 // 选择器简写
const KEY_TOKEN = "fde.token";                                  // 令牌存储键
const KEY_USER = "fde.user";                                    // 用户信息存储键

// 演示口令规则：与 config.yaml 中演示账号保持一致，仅用于一键填表
const DEMO_PASSWORD = (name) => name + "@Fde2026";              // 演示口令生成规则

// 统一请求：登录接口不需要令牌，故不注入 Authorization
async function api(path, body) {
  const resp = await fetch("/v1" + path, {                      // 拼接前缀
    method: body ? "POST" : "GET",                              // 有体即 POST
    headers: body ? { "Content-Type": "application/json" } : {}, // 有体才设类型
    body: body ? JSON.stringify(body) : undefined,              // 序列化
  });
  const payload = await resp.json().catch(() => ({ ok: false, error: { code: "E_PARSE", msg: "响应不是 JSON" } }));
  if (!payload.ok) {                                            // 业务失败
    const err = new Error(payload.error?.msg || "请求失败");     // 可读原因
    err.code = payload.error?.code || "E_UNKNOWN";              // 错误码
    throw err;                                                  // 交给调用方
  }
  return payload.data;                                          // 业务数据
}

// 展示错误：优先给出后端原文，冷却类错误直接展示剩余秒数
function showError(text) {
  const el = $("#login-error");                                 // 错误节点
  el.textContent = text;                                        // 文案
  el.hidden = !text;                                            // 空则隐藏
}

// 已登录直接进入控制台，避免重复登录
async function skipIfLoggedIn() {
  const token = localStorage.getItem(KEY_TOKEN);                // 取令牌
  if (!token) return;                                           // 未登录
  try {                                                         // 令牌可能已过期
    await api("/auth/me");                                      // 服务端校验
    location.replace("./index.html");                           // 有效则跳转
  } catch (err) {                                               // 过期或无效
    localStorage.removeItem(KEY_TOKEN);                         // 清理
    localStorage.removeItem(KEY_USER);                          // 清理
    showError("上次会话已过期，请重新登录");                      // 提示
  }
}

// 渲染演示账号：点击即填账号与口令，减少演示现场输入
async function loadAccounts() {
  try {
    const data = await api("/auth/accounts");                   // 拉账号清单
    const box = $("#accounts");                                 // 容器
    box.innerHTML = "";                                         // 清空
    data.items.forEach((item) => {                              // 逐个渲染
      const btn = document.createElement("button");             // 账号卡片
      btn.type = "button";                                      // 不触发表单提交
      btn.className = "acc";                                    // 样式
      const roleNames = { operator: "复核员", safety: "班组长 / 安全岗", engineer: "算法与数据工程", admin: "系统管理员", viewer: "只读参观" };   // 岗位中文化
      btn.innerHTML = "<b>" + item.display_name + "</b><span>" +
        item.username + " · " + (roleNames[item.role] || item.role) + "</span>";   // 名称 + 账号岗位
      btn.onclick = () => {                                     // 点击填表
        $("#username").value = item.username;                   // 账号
        $("#password").value = DEMO_PASSWORD(item.username);    // 演示口令
        showError("");                                          // 清掉旧错误
      };
      box.appendChild(btn);                                     // 挂载
    });
  } catch (err) {                                               // 清单失败不阻塞登录
    $("#accounts").innerHTML = '<p class="hint">账号清单加载失败，可手动输入账号与口令。</p>';
  }
}

// 提交登录
async function submit(event) {
  event.preventDefault();                                       // 阻止表单默认提交
  const btn = $("#btn-login");                                  // 按钮
  const username = $("#username").value.trim();                 // 账号
  const password = $("#password").value;                        // 口令
  showError("");                                                // 清空错误
  if (!username || !password) {                                 // 前端先挡空值
    showError("请填写账号与口令");
    return;
  }
  btn.disabled = true;                                          // 防重复提交
  btn.textContent = "登录中…";                                   // 进度提示
  try {
    const data = await api("/auth/login", { username, password });   // 换令牌
    localStorage.setItem(KEY_TOKEN, data.token);                // 存令牌
    localStorage.setItem(KEY_USER, JSON.stringify(data.user));  // 存用户信息
    location.replace("./index.html");                           // 进入控制台
  } catch (err) {                                               // 失败回显
    showError(err.code === "E_LOCKED" ? err.message : "登录失败：" + err.message);
    btn.disabled = false;                                       // 恢复按钮
    btn.textContent = "登录";                                    // 恢复文案
  }
}

$("#login-form").addEventListener("submit", submit);            // 绑定提交
skipIfLoggedIn();                                               // 进入页面先判断会话
loadAccounts();                                                 // 渲染演示账号
