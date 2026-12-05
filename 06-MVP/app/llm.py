from __future__ import annotations

import json
import re
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

import httpx

from .config import settings


class AnalysisError(RuntimeError):
    """可直接展示给用户的分析/LLM 错误，不包含密钥、提示词或全文。"""


@dataclass(frozen=True)
class LLMResponse:
    text: str
    input_tokens: int = 0
    output_tokens: int = 0
    purpose: str = ""


class DeepSeekClient:
    """DeepSeek Anthropic 兼容 Messages API 客户端。"""

    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
        model: str | None = None,
        *,
        timeout: float = 120.0,
        max_retries: int = 2,
        retry_backoff: tuple[float, ...] = (1.0, 2.0),
        on_usage: Callable[[int], None] | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        self._api_key = (api_key if api_key is not None else settings.deepseek_api_key).strip()
        self._base_url = (
            base_url if base_url is not None else settings.deepseek_base_url
        ).rstrip("/")
        self._model = (model if model is not None else settings.deepseek_model).strip()
        self._timeout = float(timeout)
        self._max_retries = max(0, int(max_retries))
        self._retry_backoff = retry_backoff
        self._on_usage = on_usage
        self._client = http_client or httpx.Client(timeout=self._timeout)
        self._lock = threading.RLock()
        self._input_tokens = 0
        self._output_tokens = 0
        self._calls: list[dict[str, Any]] = []

    @property
    def model(self) -> str:
        return self._model

    @property
    def total_tokens(self) -> int:
        with self._lock:
            return self._input_tokens + self._output_tokens

    def token_usage(self) -> dict[str, Any]:
        with self._lock:
            return {
                "input": self._input_tokens,
                "output": self._output_tokens,
                "total": self._input_tokens + self._output_tokens,
                "calls": [dict(call) for call in self._calls],
            }

    def _messages_url(self) -> str:
        return f"{self._base_url}/v1/messages"

    def _retry_error(self, status_code: int | None, timed_out: bool = False) -> AnalysisError:
        if timed_out:
            return AnalysisError("DeepSeek 请求超时，请稍后重试")
        if status_code == 401:
            return AnalysisError("DeepSeek Key 无效，请部署者检查环境变量")
        if status_code == 402:
            return AnalysisError("DeepSeek 额度不足，请部署者检查环境变量")
        if status_code == 429:
            return AnalysisError("DeepSeek 调用频率受限，请稍后重试")
        if status_code is not None and status_code >= 500:
            return AnalysisError("DeepSeek 服务暂时不可用，请稍后重试")
        if status_code is not None:
            return AnalysisError(
                f"DeepSeek 请求失败（HTTP {status_code}），请部署者检查模型与服务配置"
            )
        return AnalysisError("DeepSeek 网络请求失败，请稍后重试")

    def _record_usage(self, purpose: str, input_tokens: int, output_tokens: int) -> None:
        input_tokens = max(0, int(input_tokens or 0))
        output_tokens = max(0, int(output_tokens or 0))
        with self._lock:
            self._input_tokens += input_tokens
            self._output_tokens += output_tokens
            self._calls.append(
                {
                    "purpose": purpose,
                    "model": self._model,
                    "input_tokens": input_tokens,
                    "output_tokens": output_tokens,
                    "total_tokens": input_tokens + output_tokens,
                }
            )
            total = self._input_tokens + self._output_tokens
        if self._on_usage is not None:
            self._on_usage(total)

    def complete(
        self,
        prompt: str,
        *,
        system: str = "",
        max_tokens: int = 8000,
        purpose: str = "analysis",
    ) -> LLMResponse:
        if not self._api_key:
            raise AnalysisError("DeepSeek Key 未配置，请部署者检查环境变量")
        if not prompt.strip():
            raise AnalysisError("分析提示词为空")

        payload: dict[str, Any] = {
            "model": self._model,
            "max_tokens": max(8000, int(max_tokens)),
            "temperature": 0.2,
            "messages": [{"role": "user", "content": prompt}],
        }
        if system:
            payload["system"] = system

        attempt = 0
        thinking_enabled = True
        while True:
            status_code: int | None = None
            timed_out = False
            request_payload = dict(payload)
            if thinking_enabled:
                request_payload["thinking"] = {"type": "disabled"}
            try:
                response = self._client.post(
                    self._messages_url(),
                    headers={
                        "x-api-key": self._api_key,
                        "anthropic-version": "2023-06-01",
                        "content-type": "application/json",
                    },
                    json=request_payload,
                )
                status_code = int(response.status_code)
                if status_code in {400, 422} and thinking_enabled:
                    # 某些兼容端点不识别 thinking 参数；去掉后重试一次。
                    thinking_enabled = False
                    continue
                if status_code in {401, 402}:
                    raise self._retry_error(status_code)
                if status_code == 429 or status_code >= 500:
                    if attempt < self._max_retries:
                        self._sleep_before_retry(attempt)
                        attempt += 1
                        continue
                    raise self._retry_error(status_code)
                if status_code >= 400:
                    raise self._retry_error(status_code)
                try:
                    data = response.json()
                except ValueError as exc:
                    raise AnalysisError("DeepSeek 返回格式异常，请稍后重试") from exc
                break
            except httpx.TimeoutException as exc:
                timed_out = True
                if attempt < self._max_retries:
                    self._sleep_before_retry(attempt)
                    attempt += 1
                    continue
                raise self._retry_error(None, timed_out=True) from exc
            except httpx.TransportError as exc:
                if attempt < self._max_retries:
                    self._sleep_before_retry(attempt)
                    attempt += 1
                    continue
                raise self._retry_error(None) from exc
            except httpx.HTTPError as exc:
                raise self._retry_error(None) from exc

        if not isinstance(data, dict):
            raise AnalysisError("DeepSeek 返回格式异常，请稍后重试")
        content = data.get("content")
        texts: list[str] = []
        if isinstance(content, str):
            texts.append(content)
        elif isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text":
                    text = block.get("text")
                    if isinstance(text, str):
                        texts.append(text)
        text = "\n".join(texts).strip()
        if not text:
            raise AnalysisError("DeepSeek 未返回有效文本，请稍后重试")

        usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
        try:
            input_tokens = int(usage.get("input_tokens") or 0)
            output_tokens = int(usage.get("output_tokens") or 0)
        except (TypeError, ValueError):
            input_tokens = output_tokens = 0
        self._record_usage(purpose, input_tokens, output_tokens)
        return LLMResponse(
            text=text,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            purpose=purpose,
        )

    def _sleep_before_retry(self, attempt: int) -> None:
        if not self._retry_backoff:
            return
        delay = self._retry_backoff[min(attempt, len(self._retry_backoff) - 1)]
        if delay > 0:
            time.sleep(delay)

    def complete_json(
        self,
        prompt: str,
        *,
        validate: Callable[[dict[str, Any]], None],
        system: str = "",
        max_tokens: int = 8000,
        purpose: str = "analysis",
    ) -> dict[str, Any]:
        """调用模型并解析 JSON；解析/schema 失败时带错误信息修复重试 1 次。"""
        try:
            response = self.complete(
                prompt, system=system, max_tokens=max_tokens, purpose=purpose
            )
            parsed = extract_json_object(response.text)
            validate(parsed)
            return parsed
        except AnalysisError:
            raise
        except Exception as exc:
            first_error = self._validation_error(exc)

        previous = locals().get("response")
        previous_text = previous.text if isinstance(previous, LLMResponse) else ""
        repair_prompt = (
            f"{prompt}\n\n"
            f"上一次输出未通过 JSON/schema 校验：{first_error}\n"
            "请修正后只返回完整 JSON 对象，不要代码围栏、不要解释。\n"
            "上一次输出：\n"
            f"{previous_text[:12000]}"
        )
        try:
            repaired = self.complete(
                repair_prompt,
                system=system,
                max_tokens=max_tokens,
                purpose=f"{purpose}:repair",
            )
            parsed = extract_json_object(repaired.text)
            validate(parsed)
            return parsed
        except AnalysisError:
            raise
        except Exception as exc:
            raise AnalysisError(
                f"模型输出格式校验失败：{self._validation_error(exc)}"
            ) from exc

    @staticmethod
    def _validation_error(exc: Exception) -> str:
        message = str(exc).strip() or exc.__class__.__name__
        return message[:300]


def extract_json_object(text: str) -> dict[str, Any]:
    """去代码围栏并截取首个 { 到末个 } 的 JSON 对象。"""
    raw = str(text or "").strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw, flags=re.IGNORECASE)
    raw = re.sub(r"\s*```$", "", raw)
    start = raw.find("{")
    end = raw.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("未找到 JSON 对象")
    candidate = raw[start : end + 1]
    try:
        parsed = json.loads(candidate)
    except json.JSONDecodeError as exc:
        raise ValueError("JSON 解析失败") from exc
    if not isinstance(parsed, dict):
        raise ValueError("JSON 顶层必须是对象")
    return parsed
