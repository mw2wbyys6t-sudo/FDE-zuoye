# -*- coding: utf-8 -*-
"""登录接口：账号口令换会话令牌，令牌换角色，退出即销毁。

设计要点：
1. 口令只以 sha256 摘要存于 config.yaml，接口层不接触明文存储；
2. 令牌为服务器侧会话，前端只保存字符串，有效期由后端判定；
3. 保留 X-Role 直连通道（配置可关），供自动化测试与离线演示使用。
"""

from typing import Any, Dict, Optional                      # 类型标注

from fastapi import APIRouter, Header                       # 路由与请求头
from fastapi.responses import JSONResponse                  # 自定义状态码
from pydantic import BaseModel, Field                       # 请求体

from app.api.envelope import fail, ok                        # 统一响应
from app.auth.service import E_LOCKED_CODE, E_UNAUTHORIZED_CODE, AuthError   # 鉴权异常
from app.deps import SESSIONS                                # 会话单例

router = APIRouter(prefix="/v1/auth", tags=["auth"])         # 路由前缀


class LoginIn(BaseModel):                                    # 登录请求体
    username: str = Field(min_length=2, max_length=32)       # 账号
    password: str = Field(min_length=4, max_length=64)       # 口令


def _bearer(authorization: str) -> str:                      # 提取令牌
    """从 Authorization 头中取出 Bearer 令牌。

    入参：authorization 请求头原文，形如 "Bearer xxx"。
    出参：令牌字符串，缺失或格式不符时返回空串。
    失败行为：不抛异常。
    """
    text = (authorization or "").strip()                     # 去空白
    if text.lower().startswith("bearer "):                   # 标准前缀
        return text[7:].strip()                              # 取后半段
    return ""                                                # 其它形式一律视为未携带


@router.post("/login")                                       # 登录
def login(body: LoginIn) -> Dict[str, Any]:
    """校验账号口令并签发令牌。

    入参：body.username 账号；body.password 明文口令。
    出参：统一三键结构，data 含 token、expires_at 与 user{username,role,display_name}。
    失败行为：凭据无效返回 401 + E_UNAUTHORIZED；连续失败过多返回 423 + E_LOCKED。
    """
    try:                                                     # 统一把业务异常翻译成响应
        data = SESSIONS.login(body.username, body.password)   # 校验并签发
    except AuthError as exc:                                  # 已知失败
        status = 423 if exc.code == E_LOCKED_CODE else 401    # 锁定给 423，其余 401
        return JSONResponse(status_code=status, content=fail(exc.code, exc.msg))   # 统一错误体
    return ok(data)                                           # 成功


@router.get("/me")                                           # 当前会话
def me(authorization: str = Header(default="", alias="Authorization")) -> Any:
    """按令牌返回当前登录用户。

    入参：authorization 为 Authorization 请求头。
    出参：统一三键结构，data 含 username/role/display_name/expires_at。
    失败行为：令牌缺失或过期返回 401 + E_UNAUTHORIZED，前端据此跳回登录页。
    """
    sess: Optional[Dict[str, Any]] = SESSIONS.verify(_bearer(authorization))   # 校验令牌
    if sess is None:                                          # 未登录
        return JSONResponse(status_code=401,
                            content=fail(E_UNAUTHORIZED_CODE, "未登录或会话已过期"))   # 401
    return ok({"username": sess["username"], "role": sess["role"],
               "display_name": sess["display_name"], "expires_at": sess["expires_at"]})   # 会话摘要


@router.post("/logout")                                      # 退出
def logout(authorization: str = Header(default="", alias="Authorization")) -> Dict[str, Any]:
    """销毁当前令牌。

    入参：authorization 为 Authorization 请求头。
    出参：统一三键结构，data.closed 表示是否确实销毁了一个有效会话。
    失败行为：不抛异常，令牌无效时同样返回成功，保证前端可重复调用。
    """
    closed = SESSIONS.logout(_bearer(authorization))           # 幂等销毁
    return ok({"closed": closed})                              # 结果


@router.get("/accounts")                                     # 演示账号清单
def accounts() -> Dict[str, Any]:
    """列出可登录账号的展示信息，供登录页做演示账号提示。

    入参：无。
    出参：统一三键结构，data.items 为 [{username,display_name,role}]，不含口令与摘要。
    失败行为：不抛异常；账号表为空时返回空列表。
    """
    # 原因：这是合成演示环境，账号名与角色本身就是演示内容；真实部署应删除该接口
    items = [{"username": u, "display_name": d, "role": r} for u, d, r in SESSIONS.accounts()]
    return ok({"items": items, "count": len(items)})            # 统一结构
