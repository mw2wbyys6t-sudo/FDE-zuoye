# -*- coding: utf-8 -*-
"""三维仿真场景接口：下发场景配置、执行扫码判定、调用本地模型生成现场解释。

设计要点：
1. 判定仍由确定性规则引擎给出（可解释、可回放），模型只负责把理由说成人话；
2. 模型调用全部在本后端完成，前端只拿结构化结果，不直连推理服务；
3. 模型不可用或超时时自动降级为规则文案，并在响应里标注来源，避免演示中断。
"""

import time                                                   # 计时
from typing import Any, Dict, List                             # 类型标注

from fastapi import APIRouter, Depends, HTTPException           # 路由与依赖
from fastapi.responses import JSONResponse                     # 自定义错误响应
from pydantic import BaseModel, Field                          # 请求体

from app import errors as E                                    # 错误码
from app.api.envelope import fail, ok                           # 统一响应
from app.deps import ALLOWED_ROLES, CONFIG, EXEC, ROLE_DEP      # 单例与角色依赖
from app.execution.models import ScanContext                    # 判定上下文
from app.harness.guards import GuardError, check_permission      # 权限闸门
from app.model import factory                                   # 模型工厂

router = APIRouter(prefix="/v1/demo", tags=["demo"])            # 路由前缀
SCAN_ROLES = ("operator", "engineer", "admin")                  # 允许执行扫码判定的角色
EXPLAIN_SYSTEM = ("你是仓内复核助手。根据给定的规则命中结果，用一句中文说明拣货员下一步该做什么，"
                  "不超过 30 字。只输出这一句，不得编造单号、金额或规则之外的信息。")   # 系统提示词


class ScanIn(BaseModel):                                        # 扫码请求
    biz_id: str = Field(min_length=3, max_length=40)            # 场景中的业务编号


def _cases() -> List[Dict[str, Any]]:                           # 读取场景样本
    """从配置读取仿真样本。

    入参：无。
    出参：样本列表（缺省为空列表）。
    失败行为：配置缺失时返回空列表，不抛异常。
    """
    return list(CONFIG.get("demo", {}).get("cases", []) or [])   # 配置内样本


def _case(biz_id: str) -> Dict[str, Any]:                       # 按编号取样本
    """查找指定业务编号的仿真样本。

    入参：biz_id 业务编号。
    出参：样本字典；找不到返回空字典。
    失败行为：不抛异常。
    """
    for item in _cases():                                       # 线性查找，样本量很小
        if str(item.get("biz_id")) == biz_id:                   # 命中
            return dict(item)                                   # 返回副本，避免调用方改写配置
    return {}                                                   # 未命中


def _ctx(case: Dict[str, Any]) -> ScanContext:                  # 样本转判定上下文
    """把配置样本转成规则引擎上下文。

    入参：case 样本字典。
    出参：ScanContext。
    失败行为：字段缺失时使用默认值，非法值由 pydantic 抛出。
    """
    return ScanContext(
        biz_id=str(case.get("biz_id", "")),                     # 业务编号
        sku=str(case.get("sku", "")),                           # 实际扫描 SKU
        base_sku=str(case.get("base_sku", case.get("sku", ""))),  # 同系列基础编号
        spec=str(case.get("spec", "")),                         # 当前规格
        neighbor_specs=[str(x) for x in case.get("neighbor_specs", []) or []],   # 相邻货位规格
        cancelled=bool(case.get("cancelled", False)),           # 是否已取消
        cancel_seen_ago_min=case.get("cancel_seen_ago_min"),    # 取消事件滞后分钟
        note_text=str(case.get("note_text", "")),               # 随单说明
        note_attached=bool(case.get("note_attached", True)),    # 说明是否结构化交接
        system_available=bool(case.get("system_available", True)),   # 关键系统是否可用
        data_asof=str(case.get("data_asof", "")),               # 数据截止时间
    )


def _guard(role: str, roles=SCAN_ROLES) -> None:                # 权限校验
    """校验角色是否允许访问仿真接口。

    入参：role 角色；roles 允许的角色集合。
    出参：无。
    失败行为：无权限时抛 403，由统一异常处理器转成三键结构。
    """
    try:                                                        # 复用统一闸门
        check_permission(role, ALLOWED_ROLES)                   # 白名单
        if role not in roles:                                   # 岗位限制
            raise GuardError(E.E_PERM, "该角色不允许访问仿真场景")   # 拒绝
    except GuardError as exc:                                   # 拦截
        raise HTTPException(status_code=403, detail=exc.msg)    # 统一转 HTTP


def _explain(case: Dict[str, Any], decision: Dict[str, Any]) -> Dict[str, Any]:   # 生成现场解释
    """调用本地模型把规则命中结果转成一句话，失败即降级。

    入参：case 样本；decision 规则判定（已序列化）。
    出参：{"text","source","latency_ms"}。
    失败行为：不抛异常，任何失败都降级为规则文案。
    """
    rule_text = "；".join(r.get("message", "") for r in decision.get("reasons", [])) or "本票未命中规则，可直接放行"   # 规则原话
    client = factory.build_client(CONFIG)                       # 按配置构造客户端（fake 时为 None）
    if client is None:                                          # 未接真实模型
        return {"text": rule_text, "source": "rules", "latency_ms": 0}   # 直接用规则文案
    user = ("业务编号：%s\n扫描 SKU：%s\n规格：%s\n相邻货位规格：%s\n取消状态：%s\n"
            "规则命中：%s\n请给现场一句处置建议。" % (
                case.get("biz_id", ""), case.get("sku", ""), case.get("spec", ""),
                "、".join(case.get("neighbor_specs", []) or []) or "无",
                "已取消" if case.get("cancelled") else "正常", rule_text))   # 只喂结构化事实，不含价格
    started = time.perf_counter()                               # 计时起点
    try:                                                        # 调用模型
        text = client.complete(EXPLAIN_SYSTEM, user).strip()     # 单轮补全
        text = text.replace("\n", " ")[:120]                     # 压成一行并截断
        source = "llm" if text else "rules"                      # 空回复按规则处理
        return {"text": text or rule_text, "source": source,
                "latency_ms": round((time.perf_counter() - started) * 1000, 1)}   # 返回结果
    except Exception:                                           # 超时、连接失败、结构异常
        return {"text": rule_text, "source": "fallback",
                "latency_ms": round((time.perf_counter() - started) * 1000, 1)}   # 降级


@router.get("/scene")                                           # 场景配置
def scene(role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """下发三维场景所需的全部数据。

    入参：role 角色（只读，任意白名单角色可看）。
    出参：统一三键结构，data 含仓库、工位、样本与模型信息。
    失败行为：无权限 403。
    """
    _guard(role, tuple(ALLOWED_ROLES))                          # 场景数据对全部白名单角色可见
    demo = CONFIG.get("demo", {}) or {}                          # 场景配置块
    cases = []                                                   # 对外样本（脱敏后）
    for item in _cases():                                        # 逐条整理
        cases.append({"biz_id": item.get("biz_id"), "sku": item.get("sku"),
                      "spec": item.get("spec", ""), "zone": item.get("zone", ""),
                      "note": item.get("note_text", "")})        # 只给前端渲染需要的字段
    return ok({"warehouse": demo.get("warehouse", "仿真仓"),
               "stations": demo.get("stations", []),
               "cases": cases,
               "rules": demo.get("rules", []),
               "model": factory.describe(CONFIG)})               # 模型信息随场景下发，便于顶栏展示


@router.post("/scan")                                            # 扫码判定
def scan(body: ScanIn, role: str = Depends(ROLE_DEP)) -> Any:
    """对一次扫码执行规则判定，并生成现场解释。

    入参：body.biz_id 业务编号；role 角色。
    出参：统一三键结构，data 含判定、解释、耗时与模型信息。
    失败行为：无权限 403；编号不存在 404。
    """
    _guard(role)                                                 # 权限
    case = _case(body.biz_id)                                    # 取样本
    if not case:                                                 # 不存在
        return JSONResponse(status_code=404,
                            content=fail(E.E_SCHEMA, "场景中不存在该业务编号：%s" % body.biz_id))   # 明确提示
    started = time.perf_counter()                                # 总计时
    decision = EXEC.scan(_ctx(case)).model_dump()                 # 规则判定（可解释、可回放）
    explain = _explain(case, decision)                            # 模型解释（失败即降级）
    return ok({"biz_id": case.get("biz_id"), "zone": case.get("zone", ""),
               "sku": case.get("sku"), "spec": case.get("spec", ""),
               "decision": decision, "explain": explain,
               "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
               "model": factory.describe(CONFIG)})                # 统一返回


@router.get("/llm/health")                                       # 模型健康
def llm_health(role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """探测后端推理服务与目标模型是否就绪。

    入参：role 角色。
    出参：统一三键结构，data 为探测结果。
    失败行为：无权限 403；探测失败通过 data.reachable=false 表达。
    """
    _guard(role)                                                 # 权限
    return ok(factory.probe(CONFIG))                              # 返回探测结果


@router.post("/warmup")                                          # 预热
def warmup(role: str = Depends(ROLE_DEP)) -> Dict[str, Any]:
    """预热本地模型，避免首次扫码时等模型加载。

    入参：role 角色。
    出参：统一三键结构，data 含 warmed 与 latency_ms。
    失败行为：无权限 403；模型不可用时 warmed=false，不抛异常。
    """
    _guard(role)                                                 # 权限
    client = factory.build_client(CONFIG)                        # 取客户端
    if client is None:                                           # fake 模式无需预热
        return ok({"warmed": False, "reason": "provider=fake", "latency_ms": 0})
    started = time.perf_counter()                                # 计时
    try:                                                         # 发一条最小请求，触发模型加载
        client.complete("只回复 OK。", "OK")
        return ok({"warmed": True, "reason": "", "latency_ms": round((time.perf_counter() - started) * 1000, 1)})
    except Exception as exc:                                     # 预热失败不影响主流程
        return ok({"warmed": False, "reason": str(exc)[:120],
                   "latency_ms": round((time.perf_counter() - started) * 1000, 1)})
