# -*- coding: utf-8 -*-
"""首次演示时导入合成 WMS 报表；已有批次时默认跳过，不覆盖真实导入。"""

from pathlib import Path                                     # 路径

from app.wms.api import STORE                                 # 报表单例
from app.wms.csv_import import parse_inventory, parse_outbound  # CSV 适配

DATA = Path(__file__).resolve().parents[1] / "data" / "sample"


def seed(force: bool = False) -> dict:
    """导入库存与出库演示数据。

    入参：force=True 时即使已有批次也追加一个新演示批次。
    出参：inventory/outbound 的 skipped 或导入结果。
    失败行为：演示文件缺失或格式错误时抛异常。
    """
    result = {}
    inv_file = DATA / "wms_inventory_demo.csv"
    out_file = DATA / "wms_outbound_demo.csv"
    if force or not STORE.latest_batch("inventory"):
        rows = parse_inventory(inv_file.read_text(encoding="utf-8"))
        result["inventory"] = STORE.import_inventory(rows, "SYNTHETIC_DEMO", inv_file.name)
    else:
        result["inventory"] = {"skipped": True}
    if force or not STORE.latest_batch("outbound"):
        rows = parse_outbound(out_file.read_text(encoding="utf-8"))
        result["outbound"] = STORE.import_outbound(rows, "SYNTHETIC_DEMO", out_file.name)
    else:
        result["outbound"] = {"skipped": True}
    return result


if __name__ == "__main__":
    print(seed())
