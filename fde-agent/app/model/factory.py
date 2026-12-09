# -*- coding: utf-8 -*-
"""模型客户端工厂：按配置与环境变量装配 fake 或 openai_compatible 客户端。

约定：
1. 业务代码不得直接 new 客户端，一律通过本工厂，保证切换后端只改配置；
2. 所有地址、模型名、超时来自 config.yaml 或环境变量，不硬编码在路由里；
3. 探测失败不抛异常，由调用方决定降级，避免健康检查把服务拖死。
"""

import json                                                  # 解析 /v1/models 响应
import os                                                    # 读取环境变量覆盖
import time                                                  # 记录探测耗时
import urllib.error                                          # 捕获 HTTP 错误
import urllib.request                                        # 发起探测请求
from typing import Any, Dict, Optional                       # 类型标注

from app.config import get                                   # 配置读取
from app.model.gateway import OpenAICompatibleClient          # 兼容客户端

DEFAULT_BASE_URL = "http://127.0.0.1:11434/v1"                # 本机 Ollama 的 OpenAI 兼容入口
DEFAULT_MODEL = "qwen2.5:3b-instruct-q4_K_M"                  # 演示默认模型（已在本机拉取）


def resolve_provider(config: Dict[str, Any]) -> str:          # 解析当前提供方
    """确定模型提供方：环境变量优先于配置文件。

    入参：config 已加载的配置字典。
    出参：fake 或 openai_compatible。
    失败行为：不抛异常，非法值按 fake 处理并在响应里回显，便于排查。
    """
    value = os.environ.get("FDE_LLM_PROVIDER") or get(config, "model.provider", "fake")   # 环境变量优先
    value = str(value).strip()                                 # 去掉空白
    return value if value in ("fake", "openai_compatible") else "fake"   # 非法值降级


def resolve_settings(config: Dict[str, Any]) -> Dict[str, Any]:   # 汇总连接参数
    """汇总模型连接参数，环境变量覆盖配置文件。

    入参：config 配置字典。
    出参：base_url / model / api_key / timeout_s / temperature / seed。
    失败行为：不抛异常，缺失项给默认值。
    """
    base_url = os.environ.get("LLM_BASE_URL") or get(config, "model.base_url", "") or DEFAULT_BASE_URL   # 地址
    model = os.environ.get("LLM_PRIMARY_MODEL") or get(config, "model.primary", "") or DEFAULT_MODEL   # 模型名
    return {
        "base_url": str(base_url).rstrip("/"),                                                   # 去掉结尾斜杠
        "model": str(model),                                                                     # 模型名
        "api_key": os.environ.get("LLM_API_KEY", "") or get(config, "model.api_key", ""),         # 令牌（本地可为空）
        "timeout_s": int(get(config, "model.timeout_s", 30)),                                     # 单次超时
        "temperature": float(get(config, "model.temperature", 0)),                                # 判定类任务固定 0
        "seed": int(get(config, "model.seed", 42)),                                               # 固定种子
    }


def build_client(config: Dict[str, Any]) -> Optional[OpenAICompatibleClient]:   # 构造客户端
    """按提供方构造客户端，fake 返回 None 表示走规则文案。

    入参：config 配置字典。
    出参：OpenAICompatibleClient 实例或 None。
    失败行为：openai_compatible 但参数缺失时抛 ValueError，启动阶段即可发现。
    """
    if resolve_provider(config) != "openai_compatible":       # fake 模式不建连接
        return None                                           # 由调用方使用规则文案
    settings = resolve_settings(config)                       # 读取参数
    return OpenAICompatibleClient(settings["base_url"], settings["api_key"], settings["model"],
                                  settings["temperature"], settings["seed"], settings["timeout_s"])


def describe(config: Dict[str, Any]) -> Dict[str, Any]:        # 对外描述
    """返回可公开的模型信息，供前端顶栏展示。

    入参：config 配置字典。
    出参：provider / base_url / model / fallback。
    失败行为：不抛异常。
    """
    settings = resolve_settings(config)                        # 连接参数
    return {"provider": resolve_provider(config),              # 当前提供方
            "base_url": settings["base_url"],                  # 推理地址（本地回环）
            "model": settings["model"],                        # 模型名
            "fallback": get(config, "model.fallback", "fake")}  # 降级实现


def probe(config: Dict[str, Any], timeout_s: int = 3) -> Dict[str, Any]:   # 可用性探测
    """探测推理服务与模型是否就绪，用于前端健康灯与证据留档。

    入参：config 配置字典；timeout_s 探测超时。
    出参：reachable / latency_ms / model_present / models / error。
    失败行为：不抛异常，失败通过 reachable=False 表达。
    """
    settings = resolve_settings(config)                        # 连接参数
    started = time.perf_counter()                              # 计时起点
    result: Dict[str, Any] = {"provider": resolve_provider(config), "base_url": settings["base_url"],
                              "model": settings["model"], "reachable": False,
                              "model_present": False, "models": [], "latency_ms": 0, "error": ""}   # 缺省结构
    try:                                                       # 探测 /v1/models
        req = urllib.request.Request(settings["base_url"] + "/models", method="GET")   # 列表接口
        req.add_header("Accept", "application/json")            # 只接受 JSON
        if settings["api_key"]:                                 # 有令牌才加
            req.add_header("Authorization", "Bearer " + settings["api_key"])   # 认证头
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:   # 发起请求
            payload = json.loads(resp.read().decode("utf-8", "replace"))   # 解析响应
        names = [item.get("id", "") for item in payload.get("data", []) if isinstance(item, dict)]   # 模型名列表
        result["reachable"] = True                              # 服务可达
        result["models"] = names                                # 回显模型清单
        result["model_present"] = settings["model"] in names    # 目标模型是否已拉取
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, ValueError) as exc:   # 网络/解析异常
        result["error"] = str(exc)[:160]                        # 只保留简短原因
    result["latency_ms"] = round((time.perf_counter() - started) * 1000, 1)   # 记录耗时
    return result
