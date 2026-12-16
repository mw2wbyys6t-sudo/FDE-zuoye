# -*- coding: utf-8 -*-
"""WMS 报表存储：SQLite 批次 + 库存/出库明细，所有统计由 SQL 聚合。"""

import json                                                 # 批次元数据
import sqlite3                                              # 标准库数据库
import uuid                                                 # 批次编号
from datetime import datetime, timezone                     # 时间
from pathlib import Path                                    # 路径
from typing import Any, Dict, List, Optional, Tuple         # 类型

from app.wms.models import InventoryRow, OutboundRow         # 契约


def _now() -> str:
    """返回 UTC ISO 时间。

    入参：无。出参：时间字符串。失败行为：不抛异常。
    """
    return datetime.now(timezone.utc).isoformat()


class WmsStore:
    """库存与出库只读报表库；导入采用新批次，不覆盖历史批次。"""

    def __init__(self, path: str = "var/wms/report.db"):
        """初始化数据库表。

        入参：path SQLite 文件路径。
        出参：无。
        失败行为：目录或数据库不可写时抛异常，避免静默使用空报表。
        """
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as conn:
            conn.executescript("""
            CREATE TABLE IF NOT EXISTS batches(
              batch_id TEXT PRIMARY KEY, kind TEXT NOT NULL, source TEXT NOT NULL,
              filename TEXT NOT NULL, row_count INTEGER NOT NULL, created_at TEXT NOT NULL,
              meta TEXT NOT NULL DEFAULT '{}'
            );
            CREATE TABLE IF NOT EXISTS inventory(
              id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT NOT NULL,
              sku TEXT NOT NULL, name TEXT, category TEXT, location TEXT,
              on_hand INTEGER, locked INTEGER, safety_stock INTEGER,
              unit TEXT, updated_at TEXT
            );
            CREATE TABLE IF NOT EXISTS outbound(
              id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT NOT NULL,
              biz_id TEXT NOT NULL, line_id TEXT NOT NULL, sku TEXT NOT NULL,
              qty INTEGER, created_at TEXT, status TEXT, cancelled INTEGER,
              is_error INTEGER, error_type TEXT, note TEXT,
              UNIQUE(batch_id, biz_id, line_id)
            );
            CREATE INDEX IF NOT EXISTS idx_inv_batch ON inventory(batch_id);
            CREATE INDEX IF NOT EXISTS idx_out_batch_date ON outbound(batch_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_out_sku ON outbound(batch_id, sku);
            """)

    def connect(self) -> sqlite3.Connection:
        """返回带行字典的连接。

        入参：无。出参：sqlite3.Connection。失败行为：数据库错误向上抛。
        """
        conn = sqlite3.connect(str(self.path), timeout=10)
        conn.row_factory = sqlite3.Row
        return conn

    def latest_batch(self, kind: str) -> Optional[Dict[str, Any]]:
        """读取某类数据最新批次。

        入参：kind=inventory/outbound。
        出参：批次字典或 None。失败行为：不抛异常。
        """
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM batches WHERE kind=? ORDER BY created_at DESC LIMIT 1", (kind,)).fetchone()
        if not row:
            return None
        data = dict(row)
        data["meta"] = json.loads(data.get("meta") or "{}")
        return data

    def import_inventory(self, rows: List[InventoryRow], source: str, filename: str) -> Dict[str, Any]:
        """写入新的库存快照批次。

        入参：rows 库存行；source 来源标记；filename 原始文件名。
        出参：批次摘要。
        失败行为：空列表抛 ValueError；数据库失败整批回滚。
        """
        if not rows:
            raise ValueError("库存文件没有有效数据行")
        batch_id = "inv-" + uuid.uuid4().hex[:10]
        created = _now()
        with self.connect() as conn:
            conn.execute("INSERT INTO batches VALUES(?,?,?,?,?,?,?)",
                         (batch_id, "inventory", source, filename, len(rows), created, "{}"))
            conn.executemany("""INSERT INTO inventory(batch_id,sku,name,category,location,on_hand,locked,
                safety_stock,unit,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)""",
                [(batch_id, r.sku, r.name, r.category, r.location, r.on_hand, r.locked,
                  r.safety_stock, r.unit, r.updated_at) for r in rows])
        return {"batch_id": batch_id, "rows": len(rows), "created_at": created, "kind": "inventory"}

    def import_outbound(self, rows: List[OutboundRow], source: str, filename: str) -> Dict[str, Any]:
        """写入出库批次，同单号同线号在批次内去重。

        入参：rows 出库行；source 来源；filename 文件名。
        出参：含 imported/skipped 的批次摘要。
        失败行为：空列表或全部重复抛 ValueError；数据库失败回滚。
        """
        if not rows:
            raise ValueError("出库文件没有有效数据行")
        batch_id = "out-" + uuid.uuid4().hex[:10]
        created = _now()
        seen = set()
        unique = []
        skipped = 0
        for row in rows:
            key = (row.biz_id, row.line_id)
            if key in seen:
                skipped += 1
                continue
            seen.add(key)
            unique.append(row)
        if not unique:
            raise ValueError("文件中的单号+行号均重复，未写入")
        with self.connect() as conn:
            conn.execute("INSERT INTO batches VALUES(?,?,?,?,?,?,?)",
                         (batch_id, "outbound", source, filename, len(unique), created,
                          json.dumps({"skipped_duplicates": skipped}, ensure_ascii=False)))
            conn.executemany("""INSERT INTO outbound(batch_id,biz_id,line_id,sku,qty,created_at,status,
                cancelled,is_error,error_type,note) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                [(batch_id, r.biz_id, r.line_id, r.sku, r.qty, r.created_at, r.status,
                  int(r.cancelled), int(r.is_error), r.error_type, r.note) for r in unique])
        return {"batch_id": batch_id, "rows": len(unique), "skipped": skipped,
                "created_at": created, "kind": "outbound"}

    def _inventory_filter(self, q: str, category: str, risk: str) -> Tuple[str, List[Any]]:
        """构造库存筛选 SQL。

        入参：q 关键词；category 分类；risk=low/out。
        出参：WHERE 片段与参数。失败行为：不抛异常。
        """
        clauses = ["batch_id=?"]
        args: List[Any] = []
        if q:
            clauses.append("(sku LIKE ? OR name LIKE ? OR location LIKE ?)")
            like = "%" + q + "%"
            args.extend([like, like, like])
        if category:
            clauses.append("category=?")
            args.append(category)
        if risk == "out":
            clauses.append("on_hand-locked<=0")
        elif risk == "low":
            clauses.append("on_hand-locked>0 AND on_hand<safety_stock+locked")
        return " AND ".join(clauses), args

    def inventory_report(self, q: str = "", category: str = "", risk: str = "",
                         limit: int = 100, offset: int = 0) -> Dict[str, Any]:
        """汇总当前库存批次并返回明细分页。

        入参：筛选条件与分页。
        出参：KPI、分类汇总、明细、批次。
        失败行为：无批次时返回 empty=true，不伪造零库存。
        """
        batch = self.latest_batch("inventory")
        if not batch:
            return {"empty": True, "items": [], "total": 0, "kpis": {}, "categories": [], "batch": None}
        where, args = self._inventory_filter(q.strip(), category.strip(), risk)
        args.insert(0, batch["batch_id"])
        with self.connect() as conn:
            # 原因：KPI 与明细使用同一组筛选，避免搜索某 SKU 后顶部仍显示全批总量而造成误读
            kpi = dict(conn.execute(f"""SELECT COUNT(DISTINCT sku) sku_count, COUNT(*) location_rows,
                COALESCE(SUM(on_hand),0) on_hand, COALESCE(SUM(locked),0) locked,
                COALESCE(SUM(on_hand-locked),0) available,
                COALESCE(SUM(CASE WHEN on_hand-locked<=0 THEN 1 ELSE 0 END),0) out_rows,
                COALESCE(SUM(CASE WHEN on_hand-locked>0 AND on_hand<safety_stock+locked THEN 1 ELSE 0 END),0) low_rows
                FROM inventory WHERE {where}""", args).fetchone())
            total = conn.execute(f"SELECT COUNT(*) FROM inventory WHERE {where}", args).fetchone()[0]
            rows = [dict(r) for r in conn.execute(f"""SELECT sku,name,category,location,on_hand,locked,
                safety_stock,unit,updated_at,(on_hand-locked) available,
                CASE WHEN on_hand-locked<=0 THEN 'out'
                     WHEN on_hand<safety_stock+locked THEN 'low' ELSE 'ok' END risk
                FROM inventory WHERE {where} ORDER BY
                CASE WHEN on_hand-locked<=0 THEN 0 WHEN on_hand<safety_stock+locked THEN 1 ELSE 2 END,
                sku,location LIMIT ? OFFSET ?""", args + [limit, offset]).fetchall()]
            categories = [dict(r) for r in conn.execute("""SELECT category, COUNT(DISTINCT sku) sku_count,
                SUM(on_hand) on_hand, SUM(on_hand-locked) available FROM inventory
                WHERE batch_id=? GROUP BY category ORDER BY on_hand DESC""", (batch["batch_id"],)).fetchall()]
        kpi["available_rate"] = round(kpi["available"] / kpi["on_hand"], 4) if kpi["on_hand"] else 0
        return {"empty": False, "items": rows, "total": total, "kpis": kpi,
                "categories": categories, "batch": batch}

    def outbound_report(self, date_from: str = "", date_to: str = "", sku: str = "",
                        limit: int = 100, offset: int = 0) -> Dict[str, Any]:
        """汇总最新出库批次，按日期与 SKU 聚合。

        入参：日期闭区间、SKU、分页。
        出参：KPI、日趋势、SKU 异常排行、明细、批次。
        失败行为：无批次返回 empty=true。
        """
        batch = self.latest_batch("outbound")
        if not batch:
            return {"empty": True, "items": [], "total": 0, "kpis": {}, "trend": [], "sku_risks": [], "batch": None}
        clauses = ["batch_id=?"]
        args: List[Any] = [batch["batch_id"]]
        if date_from:
            clauses.append("substr(created_at,1,10)>=?")
            args.append(date_from)
        if date_to:
            clauses.append("substr(created_at,1,10)<=?")
            args.append(date_to)
        if sku:
            clauses.append("sku=?")
            args.append(sku)
        where = " AND ".join(clauses)
        with self.connect() as conn:
            kpi = dict(conn.execute(f"""SELECT COUNT(*) lines, COUNT(DISTINCT biz_id) orders,
                COALESCE(SUM(qty),0) qty, SUM(cancelled) cancelled_lines, SUM(is_error) error_lines
                FROM outbound WHERE {where}""", args).fetchone())
            trend = [dict(r) for r in conn.execute(f"""SELECT substr(created_at,1,10) day,
                COUNT(*) lines, SUM(qty) qty, SUM(cancelled) cancelled, SUM(is_error) errors
                FROM outbound WHERE {where} GROUP BY day ORDER BY day""", args).fetchall()]
            sku_risks = [dict(r) for r in conn.execute(f"""SELECT sku, COUNT(*) lines, SUM(qty) qty,
                SUM(cancelled) cancelled, SUM(is_error) errors FROM outbound WHERE {where}
                GROUP BY sku HAVING cancelled>0 OR errors>0 ORDER BY errors DESC, cancelled DESC, lines DESC LIMIT 8""", args).fetchall()]
            total = conn.execute(f"SELECT COUNT(*) FROM outbound WHERE {where}", args).fetchone()[0]   # 筛选后总行数
            rows = [dict(r) for r in conn.execute(f"""SELECT biz_id,line_id,sku,qty,created_at,status,
                cancelled,is_error,error_type,note FROM outbound WHERE {where}
                ORDER BY created_at DESC,biz_id,line_id LIMIT ? OFFSET ?""", args + [limit, offset]).fetchall()]
        kpi["cancel_rate"] = round(kpi["cancelled_lines"] / kpi["lines"], 4) if kpi["lines"] else 0
        kpi["error_rate"] = round(kpi["error_lines"] / kpi["lines"], 4) if kpi["lines"] else 0
        return {"empty": False, "items": rows, "total": total, "kpis": kpi, "trend": trend,
                "sku_risks": sku_risks, "batch": batch}

    def sku_names(self) -> Dict[str, str]:
        """返回最新库存批次的 SKU 品名映射。

        入参：无。出参：sku->name。失败行为：无批次返回空字典。
        """
        batch = self.latest_batch("inventory")
        if not batch:
            return {}
        with self.connect() as conn:
            rows = conn.execute("SELECT sku,name FROM inventory WHERE batch_id=?", (batch["batch_id"],)).fetchall()
        return {r["sku"]: r["name"] for r in rows}

    def export_inventory(self, **filters) -> List[Dict[str, Any]]:
        """导出筛选后的全部库存行（不分页）。

        入参：与 inventory_report 相同筛选。
        出参：字典列表。失败行为：无批次返回空列表。
        """
        filters.pop("limit", None)
        filters.pop("offset", None)
        return self.inventory_report(limit=1_000_000, offset=0, **filters)["items"]
