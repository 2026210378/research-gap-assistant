from __future__ import annotations

import base64
import logging
import threading
import time
from dataclasses import dataclass
from typing import Protocol

import httpx

from .config import settings

# HTTPX 在 INFO 级别记录请求 URL；百度 OCR 的 access_token 在查询参数中，
# 不能进入运行日志。
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

BAIDU_TOKEN_URL = "https://aip.baidubce.com/oauth/2.0/token"
BAIDU_OCR_API_BASE = "https://aip.baidubce.com/rest/2.0/ocr/v1"


@dataclass(frozen=True)
class OCRResult:
    """一次 OCR 调用的结果；网络/鉴权/额度错误放在 error 中。"""

    text: str = ""
    error: str = ""
    retryable: bool = False

    @property
    def ok(self) -> bool:
        return not self.error


class OCRClient(Protocol):
    @property
    def configured(self) -> bool: ...

    def recognize(self, image_bytes: bytes) -> OCRResult: ...


class BaiduOCRClient:
    """百度 OCR 通用文字识别高精度版客户端。

    只把 Key/Secret 保存在实例内，不写日志、不放入返回文本。
    access_token 在过期前复用，遇到鉴权失效时清空缓存。
    """

    def __init__(
        self,
        api_key: str,
        secret: str,
        endpoint: str = "accurate_basic",
        timeout: float = 30.0,
    ) -> None:
        self._api_key = api_key.strip()
        self._secret = secret.strip()
        self._endpoint = endpoint.strip()
        self._client = httpx.Client(timeout=timeout)
        self._token_lock = threading.Lock()
        self._token = ""
        self._token_expires_at = 0.0

    @property
    def configured(self) -> bool:
        return bool(self._api_key and self._secret and self._endpoint)

    @property
    def endpoint_url(self) -> str:
        endpoint = self._endpoint.strip()
        if endpoint.startswith("http://") or endpoint.startswith("https://"):
            return endpoint
        return f"{BAIDU_OCR_API_BASE}/{endpoint.strip('/')}"

    def _clear_token(self) -> None:
        with self._token_lock:
            self._token = ""
            self._token_expires_at = 0.0

    def _get_access_token(self) -> tuple[str, str, bool]:
        now = time.monotonic()
        if self._token and now < self._token_expires_at:
            return self._token, "", False

        with self._token_lock:
            now = time.monotonic()
            if self._token and now < self._token_expires_at:
                return self._token, "", False
            try:
                response = self._client.post(
                    BAIDU_TOKEN_URL,
                    data={
                        "grant_type": "client_credentials",
                        "client_id": self._api_key,
                        "client_secret": self._secret,
                    },
                )
            except httpx.HTTPError:
                return "", "OCR 鉴权请求失败，请检查网络连接", True

            if response.status_code != 200:
                retryable = response.status_code == 429 or response.status_code >= 500
                return "", f"OCR 鉴权失败（HTTP {response.status_code}）", retryable

            try:
                payload = response.json()
            except ValueError:
                return "", "OCR 鉴权响应格式异常", True

            token = payload.get("access_token") if isinstance(payload, dict) else None
            if not token:
                error_code = ""
                if isinstance(payload, dict):
                    error_code = payload.get("error") or payload.get("error_code") or ""
                suffix = f"（{error_code}）" if error_code else ""
                return "", f"OCR 鉴权失败{suffix}", False

            try:
                expires_in = int(payload.get("expires_in") or 3600)
            except (TypeError, ValueError):
                expires_in = 3600
            # 提前 60 秒失效；有效期很短时也至少缓存 5 秒。
            cache_seconds = max(5, expires_in - 60)
            self._token = str(token)
            self._token_expires_at = time.monotonic() + cache_seconds
            return self._token, "", False

    def recognize(self, image_bytes: bytes) -> OCRResult:
        if not self.configured:
            return OCRResult(error="百度 OCR 未配置，请部署者检查服务端环境变量")
        if not image_bytes:
            return OCRResult(error="OCR 图片为空")

        token, token_error, token_retryable = self._get_access_token()
        if token_error:
            return OCRResult(error=token_error, retryable=token_retryable)

        encoded_image = base64.b64encode(image_bytes).decode("ascii")
        try:
            response = self._client.post(
                self.endpoint_url,
                params={"access_token": token},
                data={
                    "image": encoded_image,
                    "language_type": "CHN_ENG",
                    "detect_direction": "true",
                },
            )
        except httpx.HTTPError:
            return OCRResult(error="OCR 请求失败，请检查网络连接", retryable=True)

        try:
            payload = response.json()
        except ValueError:
            retryable = response.status_code == 429 or response.status_code >= 500
            if response.status_code != 200:
                return OCRResult(
                    error=f"OCR 服务异常（HTTP {response.status_code}）",
                    retryable=retryable,
                )
            return OCRResult(error="OCR 返回格式异常", retryable=True)

        error_code = payload.get("error_code") if isinstance(payload, dict) else None
        if error_code not in (None, 0, "0"):
            try:
                code_number = int(error_code)
            except (TypeError, ValueError):
                code_number = -1

            if code_number in {110, 111}:
                self._clear_token()
                return OCRResult(error="OCR 鉴权已失效，请稍后重试")
            if code_number in {1, 2, 4, 13, 17, 18, 19}:
                return OCRResult(
                    error="OCR 服务暂时不可用或调用受限，请稍后重试",
                    retryable=True,
                )
            message = str(payload.get("error_msg") or "未知错误")[:200]
            return OCRResult(error=f"OCR 识别失败（错误码 {error_code}）：{message}")

        if response.status_code != 200:
            retryable = response.status_code == 429 or response.status_code >= 500
            return OCRResult(
                error=f"OCR 服务异常（HTTP {response.status_code}）",
                retryable=retryable,
            )

        words = []
        if isinstance(payload, dict):
            words = payload.get("words_result") or []
        lines: list[str] = []
        if isinstance(words, list):
            for item in words:
                if not isinstance(item, dict):
                    continue
                line = str(item.get("words") or "").strip()
                if line:
                    lines.append(line)
        return OCRResult(text="\n".join(lines))


_default_client: BaiduOCRClient | None = None
_default_client_lock = threading.Lock()


def get_ocr_client() -> BaiduOCRClient:
    """返回进程内复用的 OCR 客户端，以复用 access_token 缓存。"""
    global _default_client
    if _default_client is None:
        with _default_client_lock:
            if _default_client is None:
                _default_client = BaiduOCRClient(
                    api_key=settings.baidu_ocr_api_key,
                    secret=settings.baidu_ocr_secret,
                    endpoint=settings.baidu_ocr_endpoint,
                )
    return _default_client
