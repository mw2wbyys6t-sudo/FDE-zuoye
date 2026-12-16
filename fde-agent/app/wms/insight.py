# -*- coding: utf-8 -*-
"""报表 Agent：确定性计算候选与证据，模型只负责组织中文诊断。"""

import json                                                 # 模型输入/输出
import re                                                   # 提取解释中的数字
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP   # 精确比较报表数字
from typing import Any, Dict, List, Set                     # 类型

from app.wms.models import AgentFinding, ReportInsight       # 契约

# 证据只允许指向报表中真实存在的指标或明细字段，避免“看起来有出处”的任意路径
EVIDENCE_PATHS = {
    "inventory.kpis.sku_count", "inventory.kpis.location_rows", "inventory.kpis.on_hand",
    "inventory.kpis.locked", "inventory.kpis.available", "inventory.kpis.out_rows",
    "inventory.kpis.low_rows", "inventory.kpis.available_rate", "inventory.items[].sku",
    "inventory.items[].available", "inventory.items[].risk",
    "outbound.kpis.lines", "outbound.kpis.orders", "outbound.kpis.qty",
    "outbound.kpis.cancelled_lines", "outbound.kpis.error_lines",
    "outbound.kpis.cancel_rate", "outbound.kpis.error_rate", "outbound.items[].sku",
    "outbound.items[].qty", "outbound.items[].cancelled", "outbound.items[].error_type",
    "outbound.sku_risks",
}
# 只提取独立数字：SKU、单号、R1、500ml 等标识符或规格不参与“经营指标数字”校验
NUMBER_RE = re.compile(r"(?<![A-Za-z0-9_.-])\d[\d,]*(?:\.\d+)?(?![A-Za-z0-9_-])")


def build_rule_insight(inventory: Dict[str, Any], outbound: Dict[str, Any]) -> Dict[str, Any]:
    """根据报表结果生成可核对的规则诊断。

    入参：inventory/outbound 为 WmsStore 聚合结果。
    出参：ReportInsight 字典，所有数字来自报表，SKU 均存在于本批明细。
    失败行为：空批次跳过对应发现，不抛异常。
    """
    findings: List[Dict[str, Any]] = []
    questions: List[str] = []
    quality: List[str] = []
    inv_items = inventory.get("items", [])
    # 原因：低库存要按 SKU 聚合，避免同 SKU 多库位重复预警；这里保留最紧急的库位明细
    low = [x for x in inv_items if x.get("risk") in ("low", "out")]
    if low:
        skus = sorted({x["sku"] for x in low})[:6]
        out_count = sum(1 for x in low if x["risk"] == "out")
        findings.append({
            "title": "库存不足与缺货需先补齐补货口径",
            "severity": "critical" if out_count else "warning",
            "evidence": ["inventory.kpis.out_rows", "inventory.kpis.low_rows", "inventory.items[].available"],
            "skus": skus,
            "recommendation": "先核对在途、锁定与库位实物；缺货 SKU 暂停按可用量承诺，低库存 SKU 由仓储主管确认补货优先级。",
            "owner": "库存计划员 / 仓储主管",
        })
    # 规格/数量判断使用当前筛选后的异常明细；全量分析时由 API 提高明细上限
    error_rows = [x for x in outbound.get("items", []) if x.get("is_error")]
    spec_skus = sorted({x["sku"] for x in error_rows if "规格" in (x.get("error_type") or "")})[:6]
    qty_skus = sorted({x["sku"] for x in error_rows if "数量" in (x.get("error_type") or "")})[:6]
    cancel_skus = sorted({x["sku"] for x in outbound.get("items", []) if x.get("cancelled")})[:6]
    if spec_skus:
        findings.append({
            "title": "规格错拿集中在相近包装 SKU",
            "severity": "warning",
            "evidence": ["outbound.kpis.error_lines", "outbound.items[].error_type"],
            "skus": spec_skus,
            "recommendation": "核对相邻货位与包装标签，把这些 SKU 纳入 R1 规格差异提示和首件复核；不得由系统自动改库存。",
            "owner": "复核班组长",
        })
    if qty_skus:
        findings.append({
            "title": "数量类异常需要检查复核与称重环节",
            "severity": "warning",
            "evidence": ["outbound.kpis.error_lines", "outbound.items[].qty"],
            "skus": qty_skus,
            "recommendation": "按单号+行号回看拣选、复核和装车数量，区分少发、多发与录入错误；先确认分母是否含取消行。",
            "owner": "复核班组长 / 配送站长",
        })
    if cancel_skus:
        findings.append({
            "title": "取消行仍占用拣选与复核资源",
            "severity": "info",
            "evidence": ["outbound.kpis.cancelled_lines", "outbound.kpis.cancel_rate"],
            "skus": cancel_skus,
            "recommendation": "核对 OMS 取消时间与装车侧可见时间，取消单必须记录接手人、原因和确认时间；不要直接计入错发。",
            "owner": "波次计划员",
        })
    if outbound.get("kpis", {}).get("error_lines", 0) and not outbound.get("items"):
        questions.append("异常明细超过当前页，需导出全量或缩小日期范围核对。")
    if not inventory.get("batch"):
        quality.append("尚未导入库存批次，本次诊断不包含库存结论。")
    elif not inventory["batch"].get("source", "").startswith("WMS"):
        quality.append("当前库存来自合成演示批次，不能作为真实补货依据。")
    if not outbound.get("batch"):
        quality.append("尚未导入出库批次，本次诊断不包含出库结论。")
    elif not outbound["batch"].get("source", "").startswith("WMS"):
        quality.append("当前出库来自合成演示批次，错误标注仅用于演示统计。")
    quality.append("错误率口径=人工确认异常行数/出库明细行数；取消率口径=取消行数/出库明细行数，不等同于订单错发率。")
    if inventory.get("batch"):                                # 只有已接入的数据才问对应口径
        questions.append("库存快照时间与 WMS 锁定字段是否同口径？")
    if outbound.get("batch"):
        questions.append("出库统计是否应剔除取消行与测试单？")
    inv_kpis = inventory.get("kpis", {})                       # 库存指标简写
    out_kpis = outbound.get("kpis", {})                        # 出库指标简写
    inv_text = (f"本批库存 {inv_kpis.get('sku_count', 0)} 个 SKU，"
                f"缺货库位 {inv_kpis.get('out_rows', 0)} 个、低库存库位 {inv_kpis.get('low_rows', 0)} 个"
                if inventory.get("batch") else "尚未导入库存批次")   # 缺失不能说成零库存
    out_text = (f"出库 {out_kpis.get('lines', 0)} 行，"
                f"人工确认异常 {out_kpis.get('error_lines', 0)} 行、取消 "
                f"{out_kpis.get('cancelled_lines', 0)} 行"
                if outbound.get("batch") else "尚未导入出库批次")    # 缺失不等于零出库
    summary = (inv_text + "；" + out_text + "。"
               "Agent 仅依据已接入报表给出排查建议，不直接调整库存或审批异常。")
    return ReportInsight(summary=summary, findings=findings[:6],
                         questions=questions[:5], data_quality=quality).model_dump()


def _report_numbers(inventory: Dict[str, Any], outbound: Dict[str, Any]) -> Set[Decimal]:
    """汇总报表允许被模型引用的数字集合。

    入参：inventory/outbound 聚合结果与明细。
    出参：统一为十进制的数字集合，比率同时保留小数与百分数形式。
    失败行为：空值与非法数字跳过，不阻断其他证据校验。
    """
    values: Set[Decimal] = set()

    def add(value: Any) -> None:
        """登记一个标量及其百分比形式。

        入参：value 报表数字。出参：无。失败行为：非法值直接忽略。
        """
        if isinstance(value, bool) or value is None or value == "":   # 布尔不是指标数字
            return
        try:
            number = Decimal(str(value).replace(",", ""))               # 兼容千分位字符串
        except (InvalidOperation, ValueError):
            return
        values.add(number)
        if 0 <= number <= 1:                                            # 0.2593 与 25.93% 都允许
            values.add((number * 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))

    for report in (inventory, outbound):
        for value in (report.get("kpis") or {}).values():
            add(value)
    for row in inventory.get("items", []):
        for key in ("on_hand", "locked", "available", "safety_stock"):
            add(row.get(key))
    for row in outbound.get("items", []):
        add(row.get("qty"))
    for row in outbound.get("trend", []):
        for key in ("lines", "qty", "cancelled", "errors"):
            add(row.get(key))
    for row in outbound.get("sku_risks", []):
        for key in ("lines", "qty", "cancelled", "errors"):
            add(row.get(key))
    for row in inventory.get("categories", []):
        for key in ("sku_count", "on_hand", "available"):
            add(row.get(key))
    return values


def validate_agent_output(payload: Dict[str, Any], inventory: Dict[str, Any],
                          outbound: Dict[str, Any]) -> Dict[str, Any]:
    """校验模型诊断中的 SKU、证据路径与解释数字，禁止编造经营指标。

    入参：payload 模型输出；inventory/outbound 报表。
    出参：校验并裁剪后的字典。
    失败行为：SKU 不存在、证据路径未登记或出现报表外数字时抛 ValueError，由调用方降级。
    """
    known_skus = {x["sku"] for x in inventory.get("items", [])} | {x["sku"] for x in outbound.get("items", [])}
    allowed_numbers = _report_numbers(inventory, outbound)
    insight = ReportInsight.model_validate(payload)
    texts = [insight.summary] + list(insight.questions) + list(insight.data_quality)
    for finding in insight.findings:
        if any(sku not in known_skus for sku in finding.skus):
            raise ValueError("Agent 引用了报表中不存在的 SKU")
        if any(path not in EVIDENCE_PATHS for path in finding.evidence):
            raise ValueError("Agent 引用了未登记的证据路径")
        texts.extend([finding.title, finding.recommendation, finding.owner])
    # 原因：仅校验 SKU 和路径仍可能让模型在摘要里编造“异常 99 行”，因此解释中的独立数字也必须能在报表中找到
    for text in texts:
        for token in NUMBER_RE.findall(text):
            try:
                number = Decimal(token.replace(",", ""))
            except InvalidOperation:
                raise ValueError("Agent 输出了无法核对的数字：%s" % token)
            if number not in allowed_numbers:
                raise ValueError("Agent 输出了报表外数字：%s" % token)
    return insight.model_dump()


def build_prompt(inventory: Dict[str, Any], outbound: Dict[str, Any]) -> str:
    """构造只含聚合与异常行的模型输入。

    入参：两个报表结果。出参：中文 JSON 提示词。
    失败行为：不抛异常；不传客户姓名、电话等无关信息。
    """
    compact = {
        "inventory_kpis": inventory.get("kpis", {}),
        "outbound_kpis": outbound.get("kpis", {}),
        "low_stock": [{"sku": x["sku"], "available": x["available"], "safety_stock": x["safety_stock"]}
                      for x in inventory.get("items", []) if x.get("risk") != "ok"][:12],
        "sku_risks": outbound.get("sku_risks", [])[:10],
    }
    return ("以下是 WMS 报表聚合结果。只能依据其中数字与 SKU，不得编造。"
            "请输出 JSON：summary 字符串；findings 数组（title/severity/evidence/skus/recommendation/owner）；"
            "questions 字符串数组；data_quality 字符串数组。severity 只能是 info/warning/critical，"
            "evidence 只能使用给定的 inventory.kpis.*、outbound.kpis.*、inventory.items[].*、outbound.items[].* 证据路径，"
            "所有数字必须原样取自输入（百分比可用对应百分数），不要自行计算或四舍五入；"
            "建议不得包含自动改库存或自动审批。\n"
            + json.dumps(compact, ensure_ascii=False))
