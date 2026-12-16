# -*- coding: utf-8 -*-
"""知识库接口：入库、检索、统计三个端点，全部走统一响应与角色闸门。"""

from pathlib import Path                                   # 路径校验
from typing import Any, Dict, List, Optional                # 类型标注
from fastapi import APIRouter, Depends, HTTPException, Query   # 路由与依赖
from pydantic import BaseModel, Field                       # 请求体契约
from app.api.envelope import ok                             # 统一响应
from app.deps import ALLOWED_ROLES, KB, ROLE_DEP            # 依赖单例
from app.domain.models import Dimension                     # 维度枚举
from app.harness.guards import GuardError, check_permission   # 权限闸门
from app.knowledge.ingest import parse_ledger_file          # 台账解析
from app.knowledge.retrieve import Retriever                # 检索器

router = APIRouter(prefix="/v1/kb", tags=["kb"])            # 路由前缀


class IngestRequest(BaseModel):                             # 入库请求
    path: str = Field(min_length=3, max_length=500)         # 台账文件路径


class SearchRequest(BaseModel):                             # 检索请求
    query: str = Field(min_length=1, max_length=200)        # 查询串
    dimension: Optional[Dimension] = None                   # 维度过滤
    version: Optional[str] = Field(default=None, max_length=16)   # 版本过滤
    top_k: int = Field(default=5, ge=1, le=20)              # 返回条数


@router.get("/stats")                                       # 统计
def stats(role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """返回知识库统计。

    入参：role 由请求头注入。
    出参：统一三键结构。
    失败行为：不抛异常。
    """
    try:                                                     # 权限校验
        check_permission(role, ALLOWED_ROLES)   # 任意合法角色可读统计
    except GuardError as exc:                                # 无权限
        raise HTTPException(status_code=403, detail=exc.msg)  # 交给统一处理器
    return ok(KB.stats())                                 # 返回统计


def _fact_brief(fact) -> Dict[str, Any]:                       # 对外事实摘要
    """裁剪事实字段，避免把受访者姓名和本地来源路径带到页面。

    入参：fact 领域事实对象。
    出参：仅含业务原文与追溯所需字段的字典。
    失败行为：不抛异常。
    """
    return {"fact_id": fact.fact_id, "statement": fact.statement,
            "dimension": fact.dimension.value, "confidence": fact.confidence.value,
            "version": fact.version, "source_type": fact.source_type}


@router.get("/facts")                                        # 批量事实依据
def list_facts(ids: str = Query(default="f00,f02,f12,f31,f51,f53", max_length=300),
               role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """按编号批量返回当前角色可见的访谈事实，供经营基线与口径卡片追溯。

    入参：ids 逗号分隔的事实编号；role 角色。
    出参：统一三键结构，data.items 只含存在且对该角色可见的事实。
    失败行为：无合法角色 403；未知或不可见编号直接省略，不泄露其内容。
    """
    check_permission(role, ALLOWED_ROLES)                    # 白名单
    wanted = {item.strip() for item in ids.split(",") if item.strip()}   # 去重编号
    items = [_fact_brief(fact) for fact in KB.facts
             if fact.fact_id in wanted and role in fact.roles_visible]   # 可见且裁剪后返回
    return ok({"items": items, "count": len(items)})          # 统一结构


@router.get("/facts/{fact_id}")                              # 单条事实依据
def get_fact(fact_id: str, role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """按编号返回当前角色可见的访谈事实，供页面指标追溯原文。

    入参：fact_id 事实编号（如 f00）；role 角色。
    出参：统一三键结构，data 含事实原文、来源、证据等级与可见角色。
    失败行为：不存在或对当前角色不可见均返回 404 语义，避免借编号探测受限事实。
    """
    check_permission(role, ALLOWED_ROLES)                    # 白名单
    fact = next((item for item in KB.facts if item.fact_id == fact_id), None)   # 查找
    if fact is None or role not in fact.roles_visible:        # 不存在或不可见
        raise HTTPException(status_code=404, detail="事实不存在或对当前角色不可见")   # 统一错误体
    return ok(_fact_brief(fact))                              # 返回裁剪后的业务原文


@router.post("/ingest")                                     # 入库
def ingest(body: IngestRequest, role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """把台账文件灌入知识库并落盘。

    入参：body 含文件路径；role 需为 engineer 或 admin。
    出参：统一三键结构，data 含 facts 与 chunks 数量。
    失败行为：文件不存在返回 400；无权限返回 403。
    """
    try:                                                     # 权限校验
        # 原因：入库会改变检索结果与可见性配置，属高影响操作，只允许工程与管理员角色执行
        check_permission(role, ALLOWED_ROLES, require_write=True,
                         write_roles=["engineer", "admin"])   # 收紧写权限
    except GuardError as exc:                                # 无权限
        raise HTTPException(status_code=403, detail=exc.msg)  # 转统一结构
    path = Path(body.path)                                   # 路径对象
    if not path.exists() or path.suffix.lower() not in (".md", ".txt"):   # 只接受文本台账
        raise HTTPException(status_code=400, detail="仅支持已存在的 .md/.txt 台账文件")   # 拒绝
    facts = parse_ledger_file(str(path))                     # 解析台账
    result = KB.ingest(facts)                             # 入库
    KB.save()                                             # 落盘
    return ok({"ingested": result, "stats": KB.stats()})   # 返回统计


@router.post("/search")                                     # 检索
def search(body: SearchRequest, role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """按角色与维度检索知识片段。

    入参：body 查询条件；role 由请求头注入。
    出参：统一三键结构，data.hits 为命中列表。
    失败行为：查询为空返回空列表；无权限返回 403。
    """
    try:                                                     # 权限校验
        check_permission(role, ALLOWED_ROLES)   # 任意合法角色可检索
    except GuardError as exc:                                # 无权限
        raise HTTPException(status_code=403, detail=exc.msg)  # 转统一结构
    retriever = Retriever(KB)                                # 构造检索器
    hits = retriever.search(body.query, role=role, top_k=body.top_k,
                            dimension=body.dimension, version=body.version)   # 执行检索
    return ok({"hits": [h.model_dump() for h in hits], "count": len(hits)})   # 返回
