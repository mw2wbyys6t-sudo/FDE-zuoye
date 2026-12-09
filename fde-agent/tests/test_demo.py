# -*- coding: utf-8 -*-
"""三维仿真接口测试：场景下发、扫码判定、异常编号、角色权限与静态页。"""

from fastapi.testclient import TestClient                     # 进程内客户端
from app.main import app                                       # 应用

client = TestClient(app)                                       # 全局客户端
HEAD = {"X-Role": "engineer"}                                  # 演示角色：工程（可扫码）


def test_scene_returns_cases_and_model():                       # 场景下发
    """验证场景接口返回样本、工位与模型信息。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    resp = client.get("/v1/demo/scene", headers=HEAD)            # 拉场景
    assert resp.status_code == 200                               # 成功
    body = resp.json()                                           # 解析
    assert body["ok"] is True                                    # 统一结构
    data = body["data"]
    assert len(data["cases"]) >= 6                               # 至少 6 条样本
    assert any(s["id"] == "check" for s in data["stations"])     # 复核台存在
    assert data["model"]["provider"] in ("fake", "open_compatible", "openai_compatible")   # 提供方合法


def test_scan_pass_case():                                       # 正常票
    """验证正常样本判为放行且带解释。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    resp = client.post("/v1/demo/scan", headers=HEAD, json={"biz_id": "W26-1001"})   # 扫码
    assert resp.status_code == 200                               # 成功
    data = resp.json()["data"]
    assert data["decision"]["level"] == "pass"                   # 放行
    assert data["explain"]["text"]                               # 有中文解释
    assert data["elapsed_ms"] >= 0                               # 耗时字段存在


def test_scan_hold_on_cancelled():                               # 取消单
    """验证已取消样本判为挂起并带 R2 理由。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    data = client.post("/v1/demo/scan", headers=HEAD, json={"biz_id": "W26-1003"}).json()["data"]   # 扫码
    assert data["decision"]["level"] == "hold"                   # 挂起
    assert data["decision"]["requires_human"] is True             # 需人工
    assert any(r["rule_id"] == "R2" for r in data["decision"]["reasons"])   # 命中取消规则
    assert data["decision"]["human_role"] == "planner"            # 交波次计划员


def test_scan_hint_on_spec_and_note():                           # 提示类
    """验证规格差异与说明未随单判为提示。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    spec = client.post("/v1/demo/scan", headers=HEAD, json={"biz_id": "W26-1002"}).json()["data"]
    note = client.post("/v1/demo/scan", headers=HEAD, json={"biz_id": "W26-1004"}).json()["data"]
    assert spec["decision"]["level"] == "hint"                   # 规格差异
    assert any(r["rule_id"] == "R1" for r in spec["decision"]["reasons"])
    assert note["decision"]["level"] == "hint"                   # 说明未随单
    assert any(r["rule_id"] == "R3" for r in note["decision"]["reasons"])


def test_scan_unknown_biz_returns_404():                          # 异常编号
    """验证不存在的业务编号返回 404 与统一错误体。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    resp = client.post("/v1/demo/scan", headers=HEAD, json={"biz_id": "W99-9999"})   # 不存在
    assert resp.status_code == 404                               # 未找到
    assert resp.json()["ok"] is False                            # 失败结构
    assert "不存在" in resp.json()["error"]["msg"]                # 中文提示


def test_viewer_cannot_scan():                                  # 权限
    """验证只读角色不能执行扫码判定。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    resp = client.post("/v1/demo/scan", headers={"X-Role": "viewer"}, json={"biz_id": "W26-1001"})   # 只读角色
    assert resp.status_code == 403                               # 拒绝


def test_warmup_returns_envelope():                              # 预热
    """验证预热接口在 fake 模式下安全返回。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    resp = client.post("/v1/demo/warmup", headers=HEAD)           # 无请求体
    assert resp.status_code == 200                                # 成功
    data = resp.json()["data"]
    assert "warmed" in data and "latency_ms" in data              # 字段齐全


def test_scene_page_served():                                   # 静态页
    """验证三维仿真页面与本地依赖可访问。

    入参：无。
    出参：无。
    失败行为：断言失败即测试失败。
    """
    assert client.get("/ui/scene.html").status_code == 200        # 页面
    assert client.get("/ui/vendor/three.min.js").status_code == 200   # Three.js
    assert client.get("/ui/scene.js").status_code == 200          # 场景脚本
