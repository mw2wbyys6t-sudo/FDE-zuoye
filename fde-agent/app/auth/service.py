# -*- coding: utf-8 -*-
"""会话服务：账号来自配置（只存口令摘要），令牌为随机串并带有效期与角色。"""

import hashlib                                              # 口令摘要
import secrets                                              # 令牌随机源
import threading                                            # 单进程内会话表加锁
from datetime import datetime, timedelta, timezone          # 有效期计算
from typing import Any, Dict, List, Optional, Tuple        # 类型标注


class AuthError(Exception):                                 # 登录异常，携带错误码与提示
    def __init__(self, code: str, msg: str):                # 构造
        """保存错误码与中文说明。

        入参：code 错误码；msg 说明。
        出参：无。
        失败行为：无。
        """
        super().__init__(msg)                                # 交给基类
        self.code = code                                     # 错误码
        self.msg = msg                                       # 说明


def sha256_hex(text: str) -> str:                           # 口令摘要
    """计算字符串的 sha256 十六进制摘要。

    入参：text 原文。
    出参：小写十六进制摘要。
    失败行为：不抛异常。
    """
    return hashlib.sha256(text.encode("utf-8")).hexdigest()   # 演示项目用摘要而非 bcrypt，避免额外依赖


class SessionStore:                                         # 进程内会话表
    def __init__(self, config: Dict[str, Any]):             # 构造
        """从配置读取账号表、有效期与失败锁定阈值。

        入参：config 已加载的配置字典。
        出参：无。
        失败行为：配置缺省时使用内置默认值，不抛异常。
        """
        block = config.get("auth", {}) or {}                 # 鉴权配置块
        self.ttl = timedelta(minutes=int(block.get("session_ttl_minutes", 120)))   # 令牌有效期
        self.max_failed = int(block.get("max_failed_attempts", 5))                 # 失败上限
        self.lockout = int(block.get("lockout_seconds", 300))                      # 冷却秒数
        self.allow_role_header = bool(block.get("allow_role_header", True))        # 是否允许 X-Role 直连
        self.users: Dict[str, Dict[str, str]] = {}           # 账号表：username -> {digest, role, display_name}
        for item in block.get("users", []) or []:            # 逐条装载
            name = str(item.get("username", "")).strip()     # 账号名
            digest = str(item.get("password_sha256", "")).strip().lower()   # 口令摘要
            role = str(item.get("role", "")).strip()         # 绑定角色
            if not name or not digest or not role:           # 残缺配置直接跳过，避免半残账号
                continue                                     # 跳过
            self.users[name] = {"digest": digest, "role": role,
                                "display_name": str(item.get("display_name", name))}   # 装载
        self._sessions: Dict[str, Dict[str, Any]] = {}       # 有效会话：token -> 会话
        self._fails: Dict[str, Dict[str, Any]] = {}          # 失败计数：username -> {count, until}
        self._lock = threading.Lock()                        # 保护两张表

    def login(self, username: str, password: str) -> Dict[str, Any]:   # 登录
        """校验账号口令并签发令牌。

        入参：username 账号；password 明文口令。
        出参：{"token","expires_at","user":{"username","role","display_name"}}。
        失败行为：账号不存在/口令错误抛 AuthError(E_UNAUTHORIZED)；超过失败上限抛 AuthError(E_LOCKED)。
        """
        name = (username or "").strip()                      # 归一化账号
        if not name or not password:                         # 空值不查表，避免探测
            raise AuthError(E_UNAUTHORIZED_CODE, "账号或口令为空")   # 统一失败
        with self._lock:                                     # 保护失败计数与会话写入
            now = datetime.now(timezone.utc)                 # 当前时间
            fail = self._fails.get(name)                     # 失败记录
            # 原因：冷却期内即便口令正确也拒绝，否则限流失效，暴力尝试仍可继续
            if fail and fail["until"] > now:                 # 仍在冷却
                left = int((fail["until"] - now).total_seconds()) + 1   # 剩余秒数
                raise AuthError(E_LOCKED_CODE, "失败次数过多，请 %d 秒后再试" % left)   # 提示等待
            user = self.users.get(name)                      # 取账号
            # 原因：账号不存在与口令错误必须返回同一提示，否则页面可被用于枚举有效账号
            if user is None or not secrets.compare_digest(user["digest"], sha256_hex(password)):   # 校验失败
                rec = self._fails.setdefault(name, {"count": 0, "until": now})   # 取或建记录
                rec["count"] += 1                            # 累加失败
                if rec["count"] >= self.max_failed:          # 达到上限
                    rec["until"] = now + timedelta(seconds=self.lockout)   # 进入冷却
                    rec["count"] = 0                         # 计数归零，冷却结束后重新开始
                raise AuthError(E_UNAUTHORIZED_CODE, "账号或口令不正确")   # 同一提示
            token = secrets.token_urlsafe(24)                # 随机令牌，不可猜测
            expires = now + self.ttl                         # 过期时间
            self._sessions[token] = {"username": name, "role": user["role"],   # 会话内容
                                     "display_name": user["display_name"],
                                     "issued_at": now.isoformat(),
                                     "expires_at": expires.isoformat()}       # 签发时间
            self._fails.pop(name, None)                      # 成功后清零失败记录
            return {"token": token, "expires_at": expires.isoformat(),
                    "user": {"username": name, "role": user["role"],
                             "display_name": user["display_name"]}}          # 返回给前端

    def verify(self, token: str) -> Optional[Dict[str, Any]]:   # 校验令牌
        """按令牌取回会话。

        入参：token 令牌串。
        出参：会话字典（含 username/role/display_name/expires_at），无效返回 None。
        失败行为：不抛异常；过期会话顺带清理。
        """
        if not token:                                        # 空令牌
            return None                                      # 视为未登录
        with self._lock:                                     # 保护读取与清理
            sess = self._sessions.get(token)                 # 取会话
            if sess is None:                                 # 不存在
                return None                                  # 未登录
            # 原因：有效期在服务器侧判定，前端拿到的过期时间只用于提示，不能作为凭据
            if datetime.fromisoformat(sess["expires_at"]) <= datetime.now(timezone.utc):   # 已过期
                self._sessions.pop(token, None)              # 顺手清理
                return None                                  # 视为未登录
            return dict(sess)                                # 返回副本，避免外部改写

    def logout(self, token: str) -> bool:                    # 注销
        """销毁令牌。

        入参：token 令牌串。
        出参：是否确实存在并被销毁。
        失败行为：不抛异常，幂等返回 False。
        """
        with self._lock:                                     # 保护删除
            return self._sessions.pop(token, None) is not None   # 幂等

    def accounts(self) -> List[Tuple[str, str, str]]:        # 账号概览
        """列出可登录账号的展示信息（不含口令与摘要）。

        入参：无。
        出参：[(username, display_name, role)]，按账号名排序。
        失败行为：不抛异常。
        """
        return sorted((k, v["display_name"], v["role"]) for k, v in self.users.items())   # 仅暴露非敏感字段


# 错误码字面量集中在接口层，此处用常量别名避免 auth 反向依赖 api
E_UNAUTHORIZED_CODE = "E_UNAUTHORIZED"                       # 未登录/凭据无效
E_LOCKED_CODE = "E_LOCKED"                                   # 登录冷却
