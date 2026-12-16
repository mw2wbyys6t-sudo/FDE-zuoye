# -*- coding: utf-8 -*-
"""WMS 报表 API：库存、出库、导入、导出与 Agent 经营诊断。"""

import csv                                                     # CSV 导出
import io                                                      # 内存文本流
import json                                                    # fake 规则结果序列化
from typing import Any, Dict, Optional                        # 类型

from fastapi import APIRouter, Depends, HTTPException, Query   # 路由
from fastapi.responses import StreamingResponse                # CSV 下载

from app.api.envelope import ok                                # 统一响应
from app import errors as E                                    # 错误码
from app.deps import ALLOWED_ROLES, CONFIG, ROLE_DEP, TRACE    # 配置与追踪
from app.config import get                                     # 路径配置
from app.harness.guards import GuardError, check_permission      # 权限闸门
from app.harness.runner import RunSpec, Runner                 # Harness 执行器
from app.model import factory                                  # 模型工厂
from app.model.fake import FakeClient                          # 无模型时回放规则 JSON，仍经过 Runner
from app.wms.csv_import import CsvFormatError, parse_inventory, parse_outbound   # CSV 适配
from app.wms.insight import build_prompt, build_rule_insight, validate_agent_output   # 诊断
from app.wms.models import CsvImportIn, ReportInsight          # 契约
from app.wms.store import WmsStore                             # 存储

router = APIRouter(prefix="/v1/wms", tags=["wms"])              # 路由前缀
STORE = WmsStore(get(CONFIG, "app.wms_db", "./var/wms/report.db"))   # 报表库单例
WRITE_ROLES = ("engineer", "admin")                            # 导入批次角色
READ_ROLES = tuple(ALLOWED_ROLES)                               # 所有合法岗位可读汇总


def _guard(role: str, write: bool = False) -> None:
    """校验报表读取或导入权限。

    入参：role 角色；write 是否需要导入权限。
    出参：无。
    失败行为：无权限抛 HTTPException(403)。
    """
    try:
        check_permission(role, READ_ROLES, require_write=write, write_roles=WRITE_ROLES)
    except GuardError as exc:
        raise HTTPException(status_code=403, detail=exc.msg)


def _inventory(q: str = "", category: str = "", risk: str = "", limit: int = 100, offset: int = 0):
    """读取库存报表，供内部复用。

    入参：筛选与分页。出参：报表字典。失败行为：数据库异常向上抛。
    """
    return STORE.inventory_report(q=q, category=category, risk=risk, limit=limit, offset=offset)


def _outbound(date_from: str = "", date_to: str = "", sku: str = "", limit: int = 100, offset: int = 0):
    """读取出库报表，供内部复用。

    入参：筛选与分页。出参：报表字典。失败行为：数据库异常向上抛。
    """
    return STORE.outbound_report(date_from=date_from, date_to=date_to, sku=sku, limit=limit, offset=offset)


@router.get("/overview")                                       # 经营总览
def overview(date_from: str = "", date_to: str = "", role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """一次返回库存与出库 KPI、趋势和风险，供报表首屏使用。

    入参：日期闭区间；role 角色。
    出参：统一三键结构，data 含 inventory/outbound/generated_by。
    失败行为：无权限 403；无批次时 empty=true。
    """
    _guard(role)
    inventory = _inventory(limit=200)
    outbound = _outbound(date_from=date_from, date_to=date_to, limit=200)
    return ok({"inventory": inventory, "outbound": outbound,
               "generated_by": role, "currency": None, "note": "报表不含金额，避免虚构成本与售价"})


@router.get("/inventory")                                      # 库存明细
def inventory(q: str = "", category: str = "", risk: str = Query(default="", pattern=r"^(|low|out)$"),
              limit: int = Query(default=50, ge=1, le=500), offset: int = Query(default=0, ge=0),
              role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """按 SKU、品名、库位和风险筛选库存明细。

    入参：q/category/risk/limit/offset；role。
    出参：库存 KPI、分类、明细分页与批次。
    失败行为：无权限 403。
    """
    _guard(role)
    return ok(_inventory(q, category, risk, limit, offset))


@router.get("/outbound")                                       # 出库明细
def outbound(date_from: str = "", date_to: str = "", sku: str = "",
             limit: int = Query(default=50, ge=1, le=500), offset: int = Query(default=0, ge=0),
             role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """按日期与 SKU 查询出库、取消和人工异常明细。

    入参：日期闭区间、SKU、分页；role。
    出参：KPI、日趋势、SKU 风险、明细分页与批次。
    失败行为：无权限 403。
    """
    _guard(role)
    return ok(_outbound(date_from, date_to, sku, limit, offset))


@router.post("/import/{kind}")                                 # 导入 CSV 文本
def import_csv(kind: str, body: CsvImportIn, role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """导入库存或出库 CSV，创建新的可追溯批次。

    入参：kind=inventory/outbound；body 含文件名与 CSV 全文；role 需工程/管理员。
    出参：批次编号、行数、跳过重复数。
    失败行为：格式错误 400；无权限 403；空数据 400。
    """
    _guard(role, write=True)
    if kind not in ("inventory", "outbound"):
        raise HTTPException(status_code=400, detail="kind 只能是 inventory 或 outbound")
    try:
        if kind == "inventory":
            rows = parse_inventory(body.content)
            result = STORE.import_inventory(rows, "WMS_CSV_IMPORT", body.filename)
        else:
            rows = parse_outbound(body.content)
            result = STORE.import_outbound(rows, "WMS_CSV_IMPORT", body.filename)
    except (CsvFormatError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return ok(result)


@router.get("/export/inventory")                               # 导出当前筛选库存
def export_inventory(q: str = "", category: str = "", risk: str = "",
                     role: str = Depends(ROLE_DEP)) -> StreamingResponse:
    """把当前筛选下的全部库存行导出为带 BOM 的 CSV。

    入参：与库存筛选一致；role。
    出参：text/csv 附件。
    失败行为：无权限 403；无数据仍返回仅表头文件。
    """
    _guard(role)
    rows = STORE.export_inventory(q=q, category=category, risk=risk)
    buffer = io.StringIO()
    buffer.write("﻿")
    writer = csv.writer(buffer)
    writer.writerow(["SKU", "品名", "分类", "库位", "现有库存", "锁定库存", "可用库存", "安全库存", "风险", "单位", "数据时间"])
    def safe_csv(value: Any) -> Any:
        """防止 WMS 文本以 = + - @ 开头时被 Excel 当作公式执行。

        入参：value 待导出的单元格。
        出参：危险文本前加单引号；数字与普通文本原样返回。
        失败行为：None 转为空串，不抛异常。
        """
        if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
            return "'" + value                                # 前缀单引号让 Excel 按文本处理
        return "" if value is None else value                 # 数字保持数值类型
    for x in rows:
        writer.writerow([safe_csv(x["sku"]), safe_csv(x["name"]), safe_csv(x["category"]),
                         safe_csv(x["location"]), x["on_hand"], x["locked"],
                         x["available"], x["safety_stock"], x["risk"],
                         safe_csv(x["unit"]), safe_csv(x["updated_at"])])
    return StreamingResponse(iter([buffer.getvalue()]), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": "attachment; filename=wms-inventory.csv"})


@router.post("/agent/insight")                                  # Harness 报表诊断
def agent_insight(role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """基于当前库存与出库批次生成 Agent 诊断，所有数字先由 SQL 算出。

    入参：role 任意合法岗位。
    出参：summary/findings/questions/data_quality + source/trace_id。
    失败行为：模型不可用或输出越界时降级规则结果，不阻断报表。
    """
    _guard(role)
    inventory = _inventory(limit=1000)
    outbound = _outbound(limit=1000)
    fallback = lambda: build_rule_insight(inventory, outbound)
    rule_data = fallback()
    real_client = factory.build_client(CONFIG)
    is_rules = real_client is None                             # fake 与真实模型共用 Runner，保证契约和 trace 一致
    # 原因：fake 不能绕过 Runner，否则演示环境没有 prompt_version、schema 校验和可回放 trace
    client = real_client or FakeClient([json.dumps(rule_data, ensure_ascii=False)])
    runner = Runner(client, TRACE, max_retry=1)
    spec = RunSpec(step="wms_report_insight", prompt_version="wms-insight-v1",
                   schema=ReportInsight, system="你是仓储运营分析助手，只能使用给定报表数据。",
                   user=build_prompt(inventory, outbound), fallback=fallback)
    trace_id = ""                                              # 预先初始化，证据校验异常时也能带回追踪号
    try:
        result = runner.run(spec)
        trace_id = result["trace_id"]                           # Runner 生成的追踪号先保存
        try:
            checked = validate_agent_output(result["data"], inventory, outbound)
        except ValueError as exc:                              # 证据/数字越界单独留痕，便于审计模型失败原因
            TRACE.write({"trace_id": result["trace_id"], "step": spec.step,
                         "status": "evidence_rejected", "error": str(exc)[:200]})
            raise
        if result["degraded"]:                                 # Runner 已重试耗尽并给出规则降级数据
            return ok({**rule_data, "source": "rules_fallback", "trace_id": result["trace_id"],
                       "degraded": True, "note": "模型调用失败，已降级为确定性规则结果"})
        return ok({**checked, "source": "rules" if is_rules else "llm",
                   "trace_id": result["trace_id"], "degraded": False,
                   "note": "当前未接入大模型；诊断由确定性规则生成，数字来自报表" if is_rules else ""})
    except Exception as exc:                                   # 模型/校验失败必须可用且显式降级
        failed_trace = getattr(exc, "trace_id", "") or trace_id   # RunnerError 优先，其次已执行的 trace
        return ok({**rule_data, "source": "rules_fallback", "trace_id": failed_trace,
                   "degraded": True,
                   "note": "模型诊断未通过证据校验，已降级为规则结果：%s" % str(exc)[:120]})
