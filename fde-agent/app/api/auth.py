# -*- coding: utf-8 -*-
"""角色鉴权：优先用登录令牌解析角色，演示模式下兼容 X-Role 直连。"""

from typing import Any, Dict, List, Optional                # 类型标注
from fastapi import Header, HTTPException                   # 依赖注入与异常

from app.auth.service import SessionStore                   # 会话表（可为 None 表示不启用登录）


def _bearer(authorization: str) -> str:                      # 提取令牌
    """从 Authorization 头中取出 Bearer 令牌。

    入参：authorization 请求头原文。
    出参：令牌字符串，缺失或格式不符时返回空串。
    失败行为：不抛异常。
    """
    text = (authorization or "").strip()                     # 去空白
    if text.lower().startswith("bearer "):                   # 标准前缀
        return text[7:].strip()                              # 取后半段
    return ""                                                # 其它形式视为未携带


def make_role_dependency(config: Dict[str, Any], sessions: Optional[SessionStore] = None):   # 生成角色依赖
    """根据配置构造 FastAPI 依赖，解析并校验收请求角色。

    入参：config 为已加载的配置字典；sessions 为会话表，缺省表示只认 X-Role。
    出参：一个可注入的依赖函数，返回角色字符串。
    失败行为：既无有效令牌又无合法 X-Role 时抛 HTTPException(403)，由全局处理器转成三键结构。
    """
    allowed: List[str] = config.get("app", {}).get("allowed_roles", [])   # 读取角色白名单
    allow_header = bool(config.get("auth", {}).get("allow_role_header", True))   # 是否允许请求头直连

    def _dep(x_role: str = Header(default="", alias="X-Role"),                       # 演示直连通道
             authorization: str = Header(default="", alias="Authorization")) -> str:
        """解析请求身份。

        入参：x_role 为请求头 X-Role；authorization 为登录令牌。
        出参：合法角色字符串。
        失败行为：无有效凭据或角色不在白名单时抛 403；这一层必须卡住，否则下游权限判断全部失效。
        """
        # 原因：令牌优先于请求头，避免带登录态时仍被旧演示头覆盖身份
        if sessions is not None:                             # 启用会话校验
            sess = sessions.verify(_bearer(authorization))   # 校验令牌
            if sess is not None:                             # 登录态有效
                role = sess["role"]                          # 取会话绑定角色
                if role not in allowed:                      # 配置与白名单不一致
                    raise HTTPException(status_code=403, detail="角色未授权")   # 直接拒绝
                return role                                  # 通过
        if allow_header and x_role:                          # 演示与自动化直连通道
            if x_role not in allowed:                        # 白名单校验
                raise HTTPException(status_code=403, detail="角色未授权")       # 直接拒绝
            return x_role                                    # 通过
        # 原因：没有任何凭据时必须拒绝，不能默认放行给某个角色
        raise HTTPException(status_code=403, detail="未登录或会话已过期")        # 拒绝
    return _dep                                             # 返回可注入依赖
