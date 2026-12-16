# -*- coding: utf-8 -*-
"""WMS CSV 字段适配：支持常见中英文列名，缺必需列时明确报错。"""

import csv                                                     # CSV 解析
import io                                                      # 文本流
from typing import Any, Dict, List, Tuple                     # 类型

from app.wms.models import InventoryRow, OutboundRow            # 契约


class CsvFormatError(ValueError):
    """CSV 表头、编码或行值错误。"""


INV_ALIASES = {
    "sku": ("sku", "商品编码", "货品编码", "物料编码", "货号"),
    "name": ("name", "商品名称", "品名", "货品名称"),
    "category": ("category", "分类", "品类"),
    "location": ("location", "库位", "货位", "储位"),
    "on_hand": ("on_hand", "库存", "现有库存", "实物库存", "库存量"),
    "locked": ("locked", "锁定库存", "占用库存", "已分配"),
    "safety_stock": ("safety_stock", "安全库存", "补货下限"),
    "unit": ("unit", "单位", "计量单位"),
    "updated_at": ("updated_at", "更新时间", "数据时间", "快照时间"),
}
OUT_ALIASES = {
    "biz_id": ("biz_id", "单号", "出库单号", "波次号", "订单号"),
    "line_id": ("line_id", "行号", "订单行号", "明细行号"),
    "sku": ("sku", "商品编码", "货品编码", "物料编码", "货号"),
    "qty": ("qty", "数量", "出库数量", "拣选数量", "件数"),
    "created_at": ("created_at", "时间", "出库时间", "扫描时间", "业务时间", "日期"),
    "status": ("status", "状态", "订单状态", "出库状态"),
    "cancelled": ("cancelled", "是否取消", "取消标记", "已取消"),
    "is_error": ("is_error", "是否异常", "是否错发", "错发标记"),
    "error_type": ("error_type", "异常类型", "错发类型"),
    "note": ("note", "备注", "异常说明"),
}
TRUTHY = {"1", "true", "yes", "y", "是", "已取消", "异常", "错发"}


def _header_map(fieldnames: List[str], aliases: Dict[str, Tuple[str, ...]]) -> Dict[str, str]:
    """建立内部字段到真实表头的映射。

    入参：fieldnames CSV 表头；aliases 别名表。
    出参：内部字段->原表头。
    失败行为：缺少必需字段时抛 CsvFormatError。
    """
    normalized = {str(name).strip().lower(): name for name in fieldnames or []}
    mapping = {}
    missing = []
    required = {"sku", "on_hand"} if aliases is INV_ALIASES else {"biz_id", "line_id", "sku", "qty", "created_at"}
    for field, candidates in aliases.items():
        for candidate in candidates:
            if candidate.lower() in normalized:
                mapping[field] = normalized[candidate.lower()]
                break
        if field in required and field not in mapping:
            missing.append(field)
    if missing:
        raise CsvFormatError("缺少必需列：" + ",".join(missing) + "；请按模板导出")
    return mapping


def _to_int(value: Any, default: int = 0) -> int:
    """把 CSV 数字转整数，允许 12.0 与千分位。

    入参：value 原值；default 空值默认。
    出参：整数。
    失败行为：非法数字抛 CsvFormatError，不静默改成 0。
    """
    text = str(value if value is not None else "").strip().replace(",", "")
    if not text:
        return default
    try:
        return int(float(text))
    except ValueError:
        raise CsvFormatError("数字字段含非法值：%s" % text)


def _bool(value: Any) -> bool:
    """解析布尔/中文标记。

    入参：value 原值。出参：是否真。失败行为：空值为假。
    """
    return str(value or "").strip().lower() in TRUTHY


def parse_inventory(content: str) -> List[InventoryRow]:
    """解析库存 CSV 文本。

    入参：content UTF-8/带 BOM 的 CSV。
    出参：库存行列表。
    失败行为：空文件、缺列、负数或非法行抛 CsvFormatError，并指出行号。
    """
    reader = csv.DictReader(io.StringIO(content.lstrip("﻿")))
    mapping = _header_map(reader.fieldnames or [], INV_ALIASES)
    rows = []
    for line, raw in enumerate(reader, start=2):
        if not any(str(v or "").strip() for v in raw.values()):
            continue
        data = {field: raw.get(column, "") for field, column in mapping.items()}
        try:
            rows.append(InventoryRow(
                sku=str(data.get("sku", "")).strip(), name=str(data.get("name") or "未命名商品").strip(),
                category=str(data.get("category") or "未分类").strip(),
                location=str(data.get("location") or "未分配库位").strip(),
                on_hand=_to_int(data.get("on_hand")), locked=_to_int(data.get("locked")),
                safety_stock=_to_int(data.get("safety_stock")),
                unit=str(data.get("unit") or "件").strip(), updated_at=str(data.get("updated_at") or "").strip()))
        except Exception as exc:
            raise CsvFormatError("库存第 %d 行错误：%s" % (line, exc))
    return rows


def parse_outbound(content: str) -> List[OutboundRow]:
    """解析出库明细 CSV。

    入参：content CSV 文本。
    出参：出库行列表。
    失败行为：缺列、数量非正、日期缺失等抛 CsvFormatError。
    """
    reader = csv.DictReader(io.StringIO(content.lstrip("﻿")))
    mapping = _header_map(reader.fieldnames or [], OUT_ALIASES)
    rows = []
    for line, raw in enumerate(reader, start=2):
        if not any(str(v or "").strip() for v in raw.values()):
            continue
        data = {field: raw.get(column, "") for field, column in mapping.items()}
        try:
            rows.append(OutboundRow(
                biz_id=str(data.get("biz_id", "")).strip(), line_id=str(data.get("line_id", "")).strip(),
                sku=str(data.get("sku", "")).strip(), qty=_to_int(data.get("qty")),
                created_at=str(data.get("created_at", "")).strip(),
                status=str(data.get("status") or "completed").strip(),
                cancelled=_bool(data.get("cancelled")), is_error=_bool(data.get("is_error")),
                error_type=str(data.get("error_type") or "").strip(),
                note=str(data.get("note") or "").strip()))
        except Exception as exc:
            raise CsvFormatError("出库第 %d 行错误：%s" % (line, exc))
    return rows
