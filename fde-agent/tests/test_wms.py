# -*- coding: utf-8 -*-
"""WMS 报表测试：真实 CSV 适配、SQL 口径、权限、导出与 Agent 证据边界。"""

import csv                                                     # 解析导出内容
import io                                                      # 内存文本流
import json                                                    # 构造模型输出
from pathlib import Path                                       # 示例数据路径

import pytest                                                   # 测试夹具
from fastapi.testclient import TestClient                     # 进程内客户端

from app.harness.trace import TraceWriter                      # 临时追踪目录
from app.main import app                                       # 应用
from app.model.fake import FakeClient                          # 可编排模型输出
from app.wms import api                                        # 路由单例可替换
from app.wms.csv_import import CsvFormatError, parse_inventory, parse_outbound   # CSV 解析
from app.wms.insight import build_rule_insight, validate_agent_output   # 诊断校验
from app.wms.models import OutboundRow                         # 去重测试构造行
from app.wms.store import WmsStore                             # 独立报表库

client = TestClient(app)                                       # 全局 HTTP 客户端
DATA = Path(__file__).resolve().parents[1] / "data" / "sample"   # 演示 CSV 目录


def _headers(role: str) -> dict:                               # 构造角色请求头
    """返回测试用角色头。

    入参：role 岗位名。出参：请求头。失败行为：不抛异常。
    """
    return {"X-Role": role}                                    # 测试保留 X-Role 通道


def _load_samples(store: WmsStore) -> None:                    # 导入两批演示数据
    """把 data/sample 的库存与出库写入指定仓库。

    入参：store 临时报表库。出参：无。失败行为：示例格式错误时测试失败。
    """
    inv_text = (DATA / "wms_inventory_demo.csv").read_text(encoding="utf-8")   # 库存文本
    out_text = (DATA / "wms_outbound_demo.csv").read_text(encoding="utf-8")    # 出库文本
    store.import_inventory(parse_inventory(inv_text), "SYNTHETIC_DEMO", "inventory.csv")   # 库存批次
    store.import_outbound(parse_outbound(out_text), "SYNTHETIC_DEMO", "outbound.csv")     # 出库批次


@pytest.fixture()
def wms(tmp_path, monkeypatch):                                # 隔离的报表环境
    """为每个用例创建临时数据库、追踪器和 fake 模型配置。

    入参：tmp_path 临时目录；monkeypatch 替换路由全局依赖。
    出参：包含 store/trace_dir 的字典。
    失败行为：数据库初始化失败即终止用例。
    """
    store = WmsStore(str(tmp_path / "wms.db"))                  # 每个用例独立 SQLite
    _load_samples(store)                                       # 装入可核对的演示批次
    trace_dir = tmp_path / "trace"                             # 独立追踪目录
    monkeypatch.setattr(api, "STORE", store)                   # 路由使用临时库
    monkeypatch.setattr(api, "TRACE", TraceWriter(str(trace_dir)))   # 路由使用临时追踪
    monkeypatch.setattr(api.factory, "build_client", lambda config: None)   # 默认走规则模型
    return {"store": store, "trace_dir": trace_dir}            # 供断言使用


def test_chinese_csv_aliases_and_boolean():                    # 中文表头适配
    """验证 WMS 常见中文列名与是否标记可正确解析。

    入参：无。出参：无。失败行为：字段映射或布尔解析错误即失败。
    """
    inv = parse_inventory("商品编码,商品名称,分类,库位,现有库存,锁定库存,安全库存\n"
                          "SKU-T1,测试商品,食品,B-01,12,2,5\n")   # 中文库存表头
    assert inv[0].sku == "SKU-T1"                              # 编码映射
    assert inv[0].on_hand == 12 and inv[0].locked == 2         # 数字映射
    out = parse_outbound("单号,行号,商品编码,数量,出库时间,是否取消,是否异常,异常类型\n"
                         "SO-T1,1,SKU-T1,3,2026-12-16T10:00:00,是,否,\n")   # 中文出库表头
    assert out[0].biz_id == "SO-T1" and out[0].qty == 3        # 单号与数量
    assert out[0].cancelled is True and out[0].is_error is False   # 中文是否标记


def test_csv_missing_column_bad_number_and_negative():        # 错误不静默跳过
    """验证缺列、非法数字和负库存均明确报错。

    入参：无。出参：无。失败行为：未抛 CsvFormatError 即失败。
    """
    with pytest.raises(CsvFormatError, match="缺少必需列"):    # 缺现有库存列
        parse_inventory("sku,name\nSKU-T1,测试\n")             # 不完整文件
    with pytest.raises(CsvFormatError, match="第 2 行"):       # 行号必须准确
        parse_inventory("sku,on_hand\nSKU-T1,abc\n")           # 非数字库存
    with pytest.raises(CsvFormatError, match="第 2 行"):       # 负数被契约拒绝
        parse_inventory("sku,on_hand\nSKU-T1,-1\n")           # 负库存
    with pytest.raises(CsvFormatError, match="第 2 行"):       # 出库数量必须为正
        parse_outbound("biz_id,line_id,sku,qty,created_at\nSO,1,SKU-T1,0,2026-12-16\n")   # 零数量


def test_outbound_duplicate_lines_are_skipped(tmp_path):      # 同单同行去重
    """验证同一批次内单号+行号重复时只保留首行。

    入参：tmp_path 临时目录。出参：无。失败行为：重复行未计数或未跳过即失败。
    """
    store = WmsStore(str(tmp_path / "dup.db"))                 # 独立数据库
    row = OutboundRow(biz_id="SO-D1", line_id="1", sku="SKU-D1", qty=2, created_at="2026-12-16")   # 原始行
    result = store.import_outbound([row, row], "WMS_CSV_IMPORT", "dup.csv")   # 导入重复两行
    assert result["rows"] == 1 and result["skipped"] == 1      # 仅入库一行
    assert store.outbound_report()["kpis"]["lines"] == 1       # 统计不重复


def test_inventory_kpi_risk_and_filters(wms):                  # 库存统计口径
    """验证库存总量、缺货/低库存判定、关键词、分类、风险和分页。

    入参：wms 隔离环境。出参：无。失败行为：任一 SQL 聚合或筛选错误即失败。
    """
    data = client.get("/v1/wms/inventory?limit=50", headers=_headers("viewer")).json()["data"]   # 全量库存
    kpi = data["kpis"]                                         # 指标
    assert kpi["sku_count"] == 18 and kpi["location_rows"] == 18   # SKU 与库位行数
    assert kpi["on_hand"] == 2695 and kpi["locked"] == 222 and kpi["available"] == 2473   # 数量口径
    assert kpi["out_rows"] == 2 and kpi["low_rows"] == 5       # 缺货与低库存
    assert data["batch"]["source"] == "SYNTHETIC_DEMO"        # 合成来源可见
    out = client.get("/v1/wms/inventory?risk=out", headers=_headers("viewer")).json()["data"]   # 缺货筛选
    assert out["total"] == 2 and all(x["risk"] == "out" for x in out["items"])   # 仅缺货
    low = client.get("/v1/wms/inventory?risk=low", headers=_headers("viewer")).json()["data"]   # 低库存筛选
    assert low["total"] == 5 and all(x["risk"] == "low" for x in low["items"])   # 仅低库存
    searched = client.get("/v1/wms/inventory?q=A550", headers=_headers("viewer")).json()["data"]   # 关键词
    assert searched["total"] == 1 and searched["items"][0]["sku"] == "SKU-A550"   # 命中 SKU
    category = client.get("/v1/wms/inventory?category=%E9%A5%AE%E6%96%99",
                          headers=_headers("viewer")).json()["data"]   # 分类筛选
    assert category["total"] == 7                              # 饮料 7 个库位
    page = client.get("/v1/wms/inventory?limit=5&offset=5", headers=_headers("viewer")).json()["data"]   # 分页
    assert page["total"] == 18 and len(page["items"]) == 5     # 总数不受分页影响


def test_outbound_kpi_trend_and_date_filter(wms):              # 出库统计口径
    """验证出库行、订单、取消/异常率、日趋势、SKU 风险和日期闭区间。

    入参：wms 隔离环境。出参：无。失败行为：统计值或筛选范围错误即失败。
    """
    data = client.get("/v1/wms/outbound?limit=100", headers=_headers("operator")).json()["data"]   # 全量出库
    kpi = data["kpis"]                                         # 指标
    assert kpi["lines"] == 27 and kpi["orders"] == 19 and kpi["qty"] == 494   # 行、单、数量
    assert kpi["cancelled_lines"] == 6 and kpi["error_lines"] == 7   # 取消与异常
    assert kpi["cancel_rate"] == 0.2222 and kpi["error_rate"] == 0.2593   # 分母均为明细行
    assert len(data["trend"]) == 7 and len(data["sku_risks"]) == 8   # 7 天与 8 个风险 SKU
    day = client.get("/v1/wms/outbound?date_from=2026-12-16&date_to=2026-12-16",
                     headers=_headers("operator")).json()["data"]   # 单日闭区间
    assert day["kpis"]["lines"] == 6 and day["kpis"]["orders"] == 4   # 12 月 16 日 6 行 4 单
    assert day["kpis"]["cancelled_lines"] == 1 and day["kpis"]["error_lines"] == 2   # 当日取消与异常
    sku = client.get("/v1/wms/outbound?sku=SKU-A550", headers=_headers("safety")).json()["data"]   # SKU 筛选
    assert sku["kpis"]["lines"] == 3 and sku["kpis"]["error_lines"] == 3   # A550 共 3 行，均为规格异常


def test_import_permissions_and_new_batch(wms, tmp_path):      # 导入权限与批次
    """验证只读岗位不能导入，工程/管理员可创建来源为 WMS 的新批次。

    入参：wms 隔离环境；tmp_path 临时目录。出参：无。失败行为：越权未拒绝或批次错误即失败。
    """
    body = {"filename": "small.csv", "content": "sku,name,on_hand,locked,safety_stock\n"
            "SKU-NEW,新商品,9,1,2\n"}                           # 最小合法库存文件
    for role in ("viewer", "operator", "safety"):              # 三个只读岗位
        resp = client.post("/v1/wms/import/inventory", headers=_headers(role), json=body)   # 尝试导入
        assert resp.status_code == 403 and resp.json()["error"]["code"] == "E_PERM"   # 必须拒绝
    engineer = client.post("/v1/wms/import/inventory", headers=_headers("engineer"), json=body)   # 工程师导入
    assert engineer.status_code == 200, engineer.text          # 允许导入
    batch = engineer.json()["data"]                             # 新批次结果
    assert batch["rows"] == 1 and batch["batch_id"].startswith("inv-")   # 行数与编号
    latest = client.get("/v1/wms/inventory", headers=_headers("admin")).json()["data"]   # 最新批次
    assert latest["total"] == 1 and latest["batch"]["source"] == "WMS_CSV_IMPORT"   # 不覆盖旧批次历史
    bad = client.post("/v1/wms/import/inventory", headers=_headers("admin"),
                      json={"filename": "bad.csv", "content": "sku\nSKU-X\n"})   # 缺必需列
    assert bad.status_code == 400                               # 格式错误返回 400


def test_export_inventory_csv_bom_and_filter(wms):             # CSV 导出
    """验证导出带 UTF-8 BOM、中文表头，并遵守关键词筛选。

    入参：wms 隔离环境。出参：无。失败行为：编码、表头或筛选结果错误即失败。
    """
    resp = client.get("/v1/wms/export/inventory?q=A550", headers=_headers("viewer"))   # 导出单个 SKU
    assert resp.status_code == 200                             # 成功
    assert resp.content.startswith(b"\xef\xbb\xbf")             # Excel 中文需要 BOM
    text = resp.content.decode("utf-8-sig")                    # 去 BOM 后解码
    rows = list(csv.reader(io.StringIO(text)))                 # 解析 CSV
    assert rows[0][:4] == ["SKU", "品名", "分类", "库位"]       # 中文表头
    assert len(rows) == 2 and rows[1][0] == "SKU-A550"          # 仅导出筛选行
    assert "attachment; filename=wms-inventory.csv" in resp.headers["content-disposition"]   # 附件头


def test_export_neutralizes_spreadsheet_formula(wms, monkeypatch):   # 导出安全
    """验证以等号开头的 WMS 文本不会成为 Excel 公式。

    入参：wms 隔离环境；monkeypatch 替换为含危险品名的报表行。
    出参：无。失败行为：导出原样保留公式文本即失败。
    """
    dangerous = {"sku": "=HYPERLINK(\"http://invalid\")", "name": "+1", "category": "-分类",
                 "location": "@库位", "on_hand": 1, "locked": 0, "available": 1,
                 "safety_stock": 0, "risk": "ok", "unit": "件", "updated_at": ""}   # 四类公式前缀
    monkeypatch.setattr(api.STORE, "export_inventory", lambda **filters: [dangerous])   # 不改样本库
    resp = client.get("/v1/wms/export/inventory", headers=_headers("viewer"))   # 导出
    rows = list(csv.reader(io.StringIO(resp.content.decode("utf-8-sig"))))   # 解析
    assert rows[1][0].startswith("'=") and rows[1][1] == "'+1"               # SKU 与品名被转文本
    assert rows[1][2] == "'-分类" and rows[1][3] == "'@库位"                 # 分类与库位同样处理


def test_agent_fake_uses_runner_trace_and_known_skus(wms):     # fake 也走 Harness
    """验证无模型时规则诊断仍经过 Runner，返回 trace 且不引用未知 SKU。

    入参：wms 隔离环境。出参：无。失败行为：trace 缺失、来源错误或 SKU 越界即失败。
    """
    resp = client.post("/v1/wms/agent/insight", headers=_headers("viewer"))   # 请求诊断
    assert resp.status_code == 200, resp.text                  # 不阻断报表
    data = resp.json()["data"]                                 # 诊断
    assert data["source"] == "rules" and data["trace_id"]       # 规则来源与追踪号
    assert data["findings"] and data["data_quality"]          # 有发现与口径说明
    known = {x["sku"] for x in wms["store"].inventory_report(limit=1000)["items"]}   # 本批 SKU
    assert all(sku in known for item in data["findings"] for sku in item["skus"])   # 不得编造商品
    trace_file = wms["trace_dir"] / (data["trace_id"] + ".jsonl")   # 对应追踪文件
    assert trace_file.exists()                                 # fake 路径也必须落 trace
    events = [json.loads(line) for line in trace_file.read_text(encoding="utf-8").splitlines()]   # 读取事件
    assert any(event.get("status") == "ok" for event in events)   # 契约校验成功
    assert any(event.get("prompt_version") == "wms-insight-v1" for event in events)   # 提示词版本可追溯


def test_agent_invalid_sku_and_number_fallback(wms, monkeypatch):   # 证据越界降级
    """验证模型输出未知 SKU 或报表外数字时校验失败，接口显式返回规则降级。

    入参：wms 隔离环境；monkeypatch 注入假模型。出参：无。失败行为：越界内容被接受即失败。
    """
    inventory = wms["store"].inventory_report(limit=1000)      # 库存报表
    outbound = wms["store"].outbound_report(limit=1000)        # 出库报表
    valid = build_rule_insight(inventory, outbound)            # 先取合法规则结构
    bad_sku = json.loads(json.dumps(valid, ensure_ascii=False))   # 深拷贝避免互相污染
    bad_sku["findings"][0]["skus"] = ["SKU-NOT-IN-BATCH"]       # 植入不存在商品
    with pytest.raises(ValueError, match="不存在的 SKU"):       # 直接校验必须拒绝
        validate_agent_output(bad_sku, inventory, outbound)     # 未知 SKU
    bad_number = json.loads(json.dumps(valid, ensure_ascii=False))   # 第二份副本
    bad_number["summary"] = "本批人工确认异常 999 行。"          # 植入报表外数字
    with pytest.raises(ValueError, match="报表外数字"):         # 数字也必须可核对
        validate_agent_output(bad_number, inventory, outbound)   # 幻觉数字
    monkeypatch.setattr(api.factory, "build_client",
                        lambda config: FakeClient([json.dumps(bad_sku, ensure_ascii=False)]))   # 接口返回越界输出
    resp = client.post("/v1/wms/agent/insight", headers=_headers("engineer"))   # 调用接口
    assert resp.status_code == 200                             # 降级不阻断
    data = resp.json()["data"]                                 # 响应
    assert data["source"] == "rules_fallback" and data["degraded"] is True   # 明确降级
    assert data["trace_id"] and "不存在的 SKU" in data["note"]   # 可定位原因


def test_empty_report_does_not_fabricate(tmp_path, monkeypatch):   # 空批次
    """验证没有任何批次时返回 empty，而不是伪造零库存或演示数据。

    入参：tmp_path 临时目录；monkeypatch 替换空仓库。出参：无。失败行为：空库出现明细即失败。
    """
    empty = WmsStore(str(tmp_path / "empty.db"))               # 不导入任何批次
    monkeypatch.setattr(api, "STORE", empty)                   # 路由使用空库
    data = client.get("/v1/wms/overview", headers=_headers("viewer")).json()["data"]   # 总览
    assert data["inventory"]["empty"] is True and data["outbound"]["empty"] is True   # 两类均空
    assert data["inventory"]["items"] == [] and data["outbound"]["items"] == []   # 无明细
    insight = client.post("/v1/wms/agent/insight", headers=_headers("viewer")).json()["data"]   # 空库诊断
    assert "尚未导入库存批次" in insight["summary"] and "尚未导入出库批次" in insight["summary"]   # 不把缺失说成零
    assert any("不包含库存结论" in item for item in insight["data_quality"])   # 明确缺少库存证据
