from __future__ import annotations

import hmac

from fastapi import HTTPException, Request, status

from .config import settings


def verify_login(username: str, password: str) -> bool:
    """单演示账号校验；不做注册、邀请码、找回密码。"""
    if not settings.demo_password:
        return False
    user_ok = hmac.compare_digest(username.strip(), settings.demo_username)
    pass_ok = hmac.compare_digest(password, settings.demo_password)
    return user_ok and pass_ok


def is_authenticated(request: Request) -> bool:
    return bool(request.session.get("auth"))


def require_auth(request: Request) -> None:
    if not is_authenticated(request):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="请先登录演示账号")
