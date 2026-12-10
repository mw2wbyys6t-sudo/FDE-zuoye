# -*- coding: utf-8 -*-
"""登录接口测试：令牌签发、会话校验、令牌换角色与旧通道兼容。"""

from fastapi.testclient import TestClient                     # 进程内客户端
from app.main import app                                       # 应用
from app.auth.service import AuthError, SessionStore           # 会话逻辑（用于锁定用例）

client = TestClient(app)                                       # 全局客户端


def _login(username: str) -> str:                              # 登录并取令牌
    """按演示口令规则登录并返回令牌。

    入参：username 演示账号名。
    出参：令牌字符串。
    失败行为：登录失败时断言直接失败。
    """
    resp = client.post("/v1/auth/login",
                       json={"username": username, "password": username + "@Fde2026"})   # 演示口令
    assert resp.status_code == 200                             # 成功
    return resp.json()["data"]["token"]                        # 令牌


def test_login_returns_token_and_user():                       # 登录成功
    """验证登录返回令牌与绑定角色。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    resp = client.post("/v1/auth/login",
                       json={"username": "engineer", "password": "engineer@Fde2026"})   # 正确口令
    data = resp.json()["data"]
    assert resp.status_code == 200                              # 成功
    assert data["token"]                                        # 有令牌
    assert data["user"]["role"] == "engineer"                    # 角色来自配置
    assert data["user"]["display_name"]                          # 有展示名


def test_login_wrong_password_is_uniform():                     # 口令错误
    """验证口令错误与账号不存在返回同一提示，避免账号枚举。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    bad_pwd = client.post("/v1/auth/login", json={"username": "admin", "password": "wrong-pass"})
    no_user = client.post("/v1/auth/login", json={"username": "nobody", "password": "wrong-pass"})
    assert bad_pwd.status_code == 401 and no_user.status_code == 401     # 均为 401
    assert bad_pwd.json()["error"]["code"] == "E_UNAUTHORIZED"           # 统一错误码
    assert bad_pwd.json()["error"]["msg"] == no_user.json()["error"]["msg"]   # 同一提示


def test_me_requires_valid_token():                             # 会话校验
    """验证令牌可换回用户信息，伪造令牌返回 401。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    token = _login("leader")                                    # 班组长
    me = client.get("/v1/auth/me", headers={"Authorization": "Bearer " + token}).json()["data"]
    assert me["role"] == "safety"                                # 角色正确
    fake = client.get("/v1/auth/me", headers={"Authorization": "Bearer not-a-token"})
    assert fake.status_code == 401                               # 伪造拒绝


def test_token_controls_permissions():                         # 令牌决定权限
    """验证不同账号的令牌得到不同权限。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    viewer = _login("viewer")                                   # 只读账号
    deny = client.post("/v1/demo/scan", headers={"Authorization": "Bearer " + viewer},
                       json={"biz_id": "W26-1001"})             # 只读不得扫码
    assert deny.status_code == 403
    operator = _login("inspector")                              # 复核员
    allow = client.post("/v1/demo/scan", headers={"Authorization": "Bearer " + operator},
                        json={"biz_id": "W26-1001"})            # 复核员可扫码
    assert allow.status_code == 200


def test_no_credentials_denied():                               # 无凭据
    """验证既无令牌也无角色头时被拒绝。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    assert client.get("/v1/demo/scene").status_code == 403        # 拒绝


def test_legacy_role_header_still_works():                      # 旧通道
    """验证演示用 X-Role 直连通道仍可用（配置默认开启）。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    resp = client.get("/v1/demo/scene", headers={"X-Role": "engineer"})
    assert resp.status_code == 200                              # 兼容自动化脚本


def test_logout_invalidates_token():                            # 退出
    """验证退出后令牌立即失效。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    token = _login("admin")                                     # 管理员
    head = {"Authorization": "Bearer " + token}                  # 带令牌
    assert client.post("/v1/auth/logout", headers=head).json()["data"]["closed"] is True
    assert client.get("/v1/auth/me", headers=head).status_code == 401   # 已失效


def test_accounts_hide_secrets():                               # 账号清单
    """验证账号清单只含展示字段，不泄漏口令摘要。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    items = client.get("/v1/auth/accounts").json()["data"]["items"]
    assert len(items) >= 5                                       # 至少五个演示账号
    assert all("password_sha256" not in item and "digest" not in item for item in items)


def test_login_page_served():                                   # 登录页
    """验证登录页与脚本可访问且含关键节点。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    html = client.get("/ui/login.html").text
    assert "账号登录" in html                                     # 标题
    assert 'id="login-form"' in html                              # 表单
    assert client.get("/ui/login.js").status_code == 200           # 脚本
    assert client.get("/ui/login.css").status_code == 200          # 样式


def test_session_store_lockout():                               # 失败锁定
    """验证连续失败达到上限后进入冷却（用独立会话表，避免污染全局状态）。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    store = SessionStore({"auth": {"max_failed_attempts": 3, "lockout_seconds": 60,
                                   "users": [{"username": "u1", "password_sha256":
                                              "faffc78220d868b3e409175b19e0113e5644dee609eddf59e521bb719c5d2fce",
                                              "role": "operator", "display_name": "测试"}]}})   # 独立实例
    for _ in range(3):                                          # 连续三次错误
        try:
            store.login("u1", "bad")
        except AuthError as exc:
            assert exc.code == "E_UNAUTHORIZED"                  # 前三次是凭据错误
    try:                                                         # 第四次即便口令正确也被冷却拦截
        store.login("u1", "inspector@Fde2026")
        raise AssertionError("应当进入冷却")
    except AuthError as exc:
        assert exc.code == "E_LOCKED"                            # 冷却错误码
