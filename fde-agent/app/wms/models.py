# -*- coding: utf-8 -*-
"""WMS 报表契约：库存行、出库行、导入结果与 Agent 诊断结构。"""

from typing import List, Optional                       # 类型标注
from pydantic import BaseModel, Field, ConfigDict        # 强校验


class InventoryRow(BaseModel):                           # 库存明细
    model_config = ConfigDict(extra="ignore")           # 允许 WMS 导出带额外列
    sku: str = Field(min_length=1, max_length=64)         # 商品编码
    name: str = Field(default="未命名商品", max_length=120)  # 品名
    category: str = Field(default="未分类", max_length=60)   # 分类
    location: str = Field(default="未分配库位", max_length=60)  # 库位
    on_hand: int = Field(ge=0)                           # 现有库存
    locked: int = Field(default=0, ge=0)                 # 锁定/占用
    safety_stock: int = Field(default=0, ge=0)           # 安全库存
    unit: str = Field(default="件", max_length=12)        # 单位
    updated_at: str = Field(default="", max_length=40)    # WMS 数据时间


class OutboundRow(BaseModel):                            # 出库/拣选明细
    model_config = ConfigDict(extra="ignore")            # 忽略无关导出列
    biz_id: str = Field(min_length=1, max_length=64)      # 出库单号/波次号
    line_id: str = Field(min_length=1, max_length=40)     # 行号
    sku: str = Field(min_length=1, max_length=64)         # 商品编码
    qty: int = Field(gt=0)                               # 数量
    created_at: str = Field(min_length=4, max_length=40)  # 业务时间
    status: str = Field(default="completed", max_length=30)  # WMS 原始状态
    cancelled: bool = False                              # 是否取消行
    is_error: bool = False                               # 是否人工确认错发/异常
    error_type: str = Field(default="", max_length=60)    # 异常类型
    note: str = Field(default="", max_length=200)         # 备注（避免客户隐私）


class CsvImportIn(BaseModel):                            # 前端读取文件后的 JSON 内容
    filename: str = Field(default="wms-export.csv", max_length=160)  # 文件名
    content: str = Field(min_length=1, max_length=20_000_000)  # CSV 文本，限制约 20MB
    source_name: str = Field(default="WMS CSV 导入", max_length=120)  # 来源说明


class ReportQuery(BaseModel):                            # 报表筛选（仅用于文档化）
    q: str = ""                                          # SKU/品名/库位关键词
    category: str = ""                                   # 分类
    risk: str = ""                                       # low/out
    date_from: str = ""                                  # YYYY-MM-DD
    date_to: str = ""                                    # YYYY-MM-DD
    limit: int = 100                                     # 分页大小
    offset: int = 0                                      # 偏移


class AgentFinding(BaseModel):                           # 单条诊断
    title: str = Field(min_length=2, max_length=120)      # 标题
    severity: str = Field(pattern=r"^(info|warning|critical)$")  # 等级
    evidence: List[str] = Field(default_factory=list)     # 报表指标路径
    skus: List[str] = Field(default_factory=list)         # 涉及 SKU，必须存在于本批数据
    recommendation: str = Field(min_length=2, max_length=400)  # 建议
    owner: str = Field(default="仓储主管", max_length=40)   # 建议责任岗


class ReportInsight(BaseModel):                          # Agent 诊断结果
    summary: str = Field(min_length=2, max_length=500)    # 总体结论
    findings: List[AgentFinding] = Field(default_factory=list)  # 发现
    questions: List[str] = Field(default_factory=list)    # 需人工确认的数据问题
    data_quality: List[str] = Field(default_factory=list)  # 数据质量说明
