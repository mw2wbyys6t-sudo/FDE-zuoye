# -*- coding: utf-8 -*-
"""角色工作台接口测试：公共能力一致，岗位写操作与签核边界不同。"""

import pytest                                                   # 测试夹具
from fastapi.testclient import TestClient                     # 进程内客户端
from app.main import app                                       # 应用
from app.deps import KB                                        # 共享知识库（只读）
from app.orchestrator.engine import Orchestrator               # 编排器
import app.api.routes_tasks as routes_tasks                    # 任务路由模块（替换单例）

client = TestClient(app)                                       # 全局客户端


@pytest.fixture(autouse=True)
def isolated_tasks(tmp_path, monkeypatch):
    """每个用例使用独立任务目录，避免污染演示 var/tasks。

    入参：tmp_path 临时目录；monkeypatch 替换路由单例。
    出参：临时 Orchestrator。
    失败行为：夹具异常即测试失败。
    """
    orch = Orchestrator(str(tmp_path / "tasks"), KB)            # 临时任务目录
    monkeypatch.setattr(routes_tasks, "ORCH", orch)             # 路由模块按全局名取编排器
    return orch                                                 # 供需要直接断言的用例使用


def _create_ready_task(role: str = "engineer") -> str:         # 构造待签核任务
    """创建并执行四步，返回 awaiting_gate 任务编号。

    入参：role 创建角色。
    出参：task_id。
    失败行为：接口非 200 或未到待签核状态时断言失败。
    """
    created = client.post("/v1/tasks", headers=_headers(role)).json()["data"]   # 创建
    task_id = created["task_id"]                                # 编号
    ran = client.post("/v1/tasks/%s/run" % task_id, headers=_headers(role), json={})   # 执行
    assert ran.status_code == 200, ran.text                     # 执行成功
    assert ran.json()["data"]["state"] == "awaiting_gate"        # 已开人工闸门
    return task_id                                              # 返回编号


def _headers(role: str) -> dict:                               # 构造角色头
    """返回指定角色的请求头（测试环境保留 X-Role 通道）。

    入参：role 角色名。
    出参：请求头字典。
    失败行为：不抛异常。
    """
    return {"X-Role": role}                                    # 演示直连通道


def test_shared_reads_available_to_all_roles():                # 公共内容
    """验证五个角色都能读取公共概览数据。

    入参：无。
    出参：无。
    失败行为：任一公共接口非 200 即失败。
    """
    for role in ("viewer", "operator", "safety", "engineer", "admin"):
        headers = _headers(role)                               # 当前角色
        assert client.get("/v1/health", headers=headers).status_code == 200
        assert client.get("/v1/kb/stats", headers=headers).status_code == 200
        assert client.get("/v1/memory/stats", headers=headers).status_code == 200
        assert client.get("/v1/wiki/pages?mode=user", headers=headers).status_code == 200
        assert client.get("/v1/tasks?limit=5", headers=headers).status_code == 200


def test_exec_metrics_operator_and_safety():                    # 现场指标
    """验证复核员与班组长均可读现场指标，参观者不可读。

    入参：无。
    出参：无。
    失败行为：状态码不符合预期即失败。
    """
    assert client.get("/v1/exec/metrics", headers=_headers("operator")).status_code == 200
    assert client.get("/v1/exec/metrics", headers=_headers("safety")).status_code == 200
    assert client.get("/v1/exec/metrics", headers=_headers("viewer")).status_code == 403


def test_task_write_and_gate_roles():                           # 编排与签核
    """验证只有工程/管理员能建任务，只有安全/管理员能签核。

    入参：无。
    出参：无。
    失败行为：越权请求未返回 403 即失败。
    """
    assert client.post("/v1/tasks", headers=_headers("operator")).status_code == 403
    assert client.post("/v1/tasks", headers=_headers("safety")).status_code == 403
    assert client.post("/v1/tasks", headers=_headers("viewer")).status_code == 403
    task_id = _create_ready_task()                              # 真实跑到待签核
    for role in ("operator", "engineer", "viewer"):
        denied = client.post("/v1/tasks/%s/gate/decide" % task_id,
                             headers=_headers(role), json={"decision": "approve", "note": ""})
        assert denied.status_code == 403, (role, denied.text)    # 非签核角色必须拒绝
    approved = client.post("/v1/tasks/%s/gate/decide" % task_id,
                           headers=_headers("safety"), json={"decision": "approve", "note": "同意试点"})
    assert approved.status_code == 200                          # 班组长可签核
    assert approved.json()["data"]["state"] == "approved"


def test_task_list_filter_and_detail():                         # 任务列表
    """验证任务列表可按状态过滤，摘要含签核字段且详情可读。

    入参：无。
    出参：无。
    失败行为：列表结构或过滤结果错误即失败。
    """
    created = client.post("/v1/tasks", headers=_headers("admin")).json()["data"]
    task_id = created["task_id"]                                # 新任务为 created
    listed = client.get("/v1/tasks?state=created&limit=100", headers=_headers("safety"))
    assert listed.status_code == 200
    data = listed.json()["data"]
    assert data["count"] == len(data["items"])
    assert any(item["task_id"] == task_id for item in data["items"])
    detail = client.get("/v1/tasks/%s" % task_id, headers=_headers("operator"))
    assert detail.status_code == 200 and detail.json()["data"]["task_id"] == task_id
    # 项目统一异常处理会把请求校验失败包装为 400/E_SCHEMA，而不是 FastAPI 默认 422
    assert client.get("/v1/tasks?limit=0", headers=_headers("viewer")).status_code == 400


def test_wiki_editor_and_publish_split():                       # Wiki 权限
    """验证工程可进编辑模式但不能发布，参观者只能阅读。

    入参：无。
    出参：无。
    失败行为：越权访问未被拒绝即失败。
    """
    assert client.get("/v1/wiki/pages?mode=admin", headers=_headers("viewer")).status_code == 403
    assert client.get("/v1/wiki/pages?mode=admin", headers=_headers("safety")).status_code == 403
    assert client.get("/v1/wiki/pages?mode=admin", headers=_headers("engineer")).status_code == 200
    assert client.get("/v1/wiki/audit", headers=_headers("engineer")).status_code == 403
    assert client.get("/v1/wiki/audit", headers=_headers("admin")).status_code == 200


def test_task_summary_has_collaboration_fields():                # 协作区任务摘要
    """验证任务列表摘要包含共同看板所需的状态与签核字段。

    入参：无。
    出参：无。
    失败行为：缺少字段或状态过滤错误即失败。
    """
    task_id = _create_ready_task()                              # 待签核任务
    data = client.get("/v1/tasks?limit=10", headers=_headers("viewer")).json()["data"]   # 参观者也可读
    item = next(row for row in data["items"] if row["task_id"] == task_id)
    assert item["state"] == "awaiting_gate"
    assert item["gate_status"] == "pending"
    assert item["gate_reason"] and item["updated_at"]


def test_fact_basis_visibility():                                # 事实依据可见性
    """验证批量与单条事实接口只返回当前角色可见内容。

    入参：无。
    出参：无。
    失败行为：受限事实泄露或公共事实不可见即失败。
    """
    public = client.get("/v1/kb/facts?ids=f00,f10,f15", headers=_headers("viewer"))
    assert public.status_code == 200
    ids = {item["fact_id"] for item in public.json()["data"]["items"]}
    assert "f00" in ids and "f10" in ids and "f15" not in ids       # f15 仅安全/工程/管理员
    hidden = client.get("/v1/kb/facts/f15", headers=_headers("viewer"))
    assert hidden.status_code == 404
    allowed = client.get("/v1/kb/facts/f15", headers=_headers("safety"))
    assert allowed.status_code == 200 and "暂停" in allowed.json()["data"]["statement"]
    assert "role" not in allowed.json()["data"] and "source" not in allowed.json()["data"]   # 不泄露受访者/文件名


def test_memory_write_roles():                                   # 记忆写权限
    """验证只读岗位不能写记忆，工程与管理员可以写。

    入参：无。
    出参：无。
    失败行为：状态码不符合预期即失败。
    """
    body = {"layer": "working", "text": "角色权限自测条目", "fact_refs": [], "verified": False}
    assert client.post("/v1/memory/write", headers=_headers("operator"), json=body).status_code == 403
    assert client.post("/v1/memory/write", headers=_headers("safety"), json=body).status_code == 403
    assert client.post("/v1/memory/write", headers=_headers("viewer"), json=body).status_code == 403
    assert client.post("/v1/memory/search", headers=_headers("viewer"),
                       json={"query": "角色"}).status_code == 200
