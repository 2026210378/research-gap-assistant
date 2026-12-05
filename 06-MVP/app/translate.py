from __future__ import annotations

import hashlib
import threading
from typing import Any, Callable

from .config import settings
from .document_text_store import DocumentTextStore, DocumentTextStoreError
from .llm import AnalysisError, DeepSeekClient
from .store import ConversationStore

ALLOWED_SCOPES = {"title", "abstract", "conclusion", "body"}
BODY_MAX_CHARS = 20000


class TranslationError(RuntimeError):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


class TranslationService:
    def __init__(
        self,
        store: ConversationStore,
        text_store: DocumentTextStore,
        *,
        client_factory: Callable[[], DeepSeekClient] | None = None,
    ) -> None:
        self._store = store
        self._text_store = text_store
        self._client_factory = client_factory or (
            lambda: DeepSeekClient(model=settings.deepseek_light_model)
        )
        self._cache: dict[tuple[Any, ...], dict[str, Any]] = {}
        self._lock = threading.RLock()

    @staticmethod
    def _cache_key(
        conversation_id: str,
        document_id: int,
        scope: str,
        target_language: str,
        source: str,
    ) -> tuple[Any, ...]:
        source_hash = hashlib.sha256(source.encode("utf-8")).hexdigest()
        return (
            conversation_id,
            int(document_id),
            scope,
            target_language,
            source_hash,
        )

    def remember(
        self,
        conversation_id: str,
        document_id: int,
        scope: str,
        target_language: str,
        source: str,
        translated: str,
    ) -> bool:
        """把分析阶段已生成的译文放入进程内缓存；空值或非法范围跳过。"""
        if scope not in ALLOWED_SCOPES or target_language not in {"zh", "en"}:
            return False
        source = str(source or "").strip()
        translated = str(translated or "").strip()
        if not source or not translated:
            return False
        try:
            normalized_document_id = int(document_id)
        except (TypeError, ValueError):
            return False
        key = self._cache_key(
            conversation_id,
            normalized_document_id,
            scope,
            target_language,
            source,
        )
        payload = {
            "original": source,
            "translated": translated,
            "label": "AI 翻译",
            "cached": False,
        }
        with self._lock:
            self._cache[key] = payload
        return True

    def remember_analysis(
        self, conversation_id: str, result: dict[str, Any]
    ) -> int:
        """将分析结果中的 translations 写入缓存，不修改 result。

        title/abstract 的原文取 documents，conclusion 取 extraction；
        缓存的 key 与 translate() 完全一致，后续 /translate 命中不会调用 LLM。
        """
        if not isinstance(result, dict):
            return 0
        language = str(result.get("language") or "").strip().lower()
        if language.startswith("en"):
            target_language = "en"
        elif language.startswith("zh"):
            target_language = "zh"
        else:
            return 0
        try:
            documents = {
                int(document["id"]): document
                for document in self._store.list_documents(conversation_id)
                if isinstance(document, dict) and document.get("id") is not None
            }
        except Exception:
            documents = {}
        remembered = 0
        for extraction in result.get("extractions") or []:
            if not isinstance(extraction, dict):
                continue
            try:
                document_id = int(extraction.get("document_id"))
            except (TypeError, ValueError):
                continue
            translations = extraction.get("translations")
            if not isinstance(translations, dict):
                continue
            document = documents.get(document_id) or {}
            sources = {
                "title": str(document.get("title") or ""),
                "abstract": str(document.get("abstract") or ""),
                "conclusion": str(extraction.get("conclusion") or ""),
            }
            for scope in ("title", "abstract", "conclusion"):
                translated = translations.get(scope)
                if self.remember(
                    conversation_id,
                    document_id,
                    scope,
                    target_language,
                    sources[scope],
                    str(translated or ""),
                ):
                    remembered += 1
        return remembered

    def translate(
        self,
        conversation_id: str,
        document_id: int,
        scope: str,
        target_language: str,
    ) -> dict[str, Any]:
        if scope not in ALLOWED_SCOPES:
            raise TranslationError("scope 不合法")
        if target_language not in {"zh", "en"}:
            raise TranslationError("target_language 不合法")
        document = self._store.get_document(conversation_id, document_id)
        if not document:
            raise TranslationError("文献不存在", 404)

        if scope == "title":
            source = str(document.get("title") or "").strip()
        elif scope == "abstract":
            source = str(document.get("abstract") or "").strip()
        elif scope == "conclusion":
            result = self._store.get_result(conversation_id)
            if result is None:
                raise TranslationError("分析结果不存在", 404)
            conclusion = ""
            for extraction in result.get("extractions") or []:
                if not isinstance(extraction, dict):
                    continue
                try:
                    if int(extraction.get("document_id")) == int(document_id):
                        conclusion = str(extraction.get("conclusion") or "").strip()
                        break
                except (TypeError, ValueError):
                    continue
            source = conclusion
        else:
            try:
                text_data = self._text_store.load(conversation_id, document_id)
            except (DocumentTextStoreError, ValueError):
                text_data = None
            if not text_data:
                raise TranslationError("解析文本不存在", 404)
            source = str(text_data.get("full_text") or "")
            if not source:
                source = "\n\n".join(
                    str(item.get("text") or "")
                    for item in text_data.get("paragraphs") or []
                    if isinstance(item, dict)
                )
            source = source.strip()[:BODY_MAX_CHARS]

        if not source:
            raise TranslationError("该范围没有可翻译文本")

        cache_key = self._cache_key(
            conversation_id,
            int(document_id),
            scope,
            target_language,
            source,
        )
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached is not None:
                return {**cached, "cached": True}
        if not settings.deepseek_api_key.strip():
            raise TranslationError("DeepSeek Key 未配置，请部署者检查环境变量", 503)

        target_name = "English" if target_language == "en" else "简体中文"
        scope_name = {
            "title": "标题",
            "abstract": "摘要",
            "conclusion": "结论",
            "body": "正文（可能已按 20000 字符截断）",
        }[scope]
        prompt = (
            f"请把下面的学术文献{scope_name}翻译为{target_name}。"
            "只输出译文，不解释、不添加原文没有的信息；保留数字、引用、专有名词与段落结构。\n\n"
            f"原文：\n{source}"
        )
        client = self._client_factory()
        max_tokens = 16000 if scope == "body" else 4000
        response = client.complete(
            prompt,
            system="你是学术翻译器，只输出译文。",
            max_tokens=max_tokens,
            purpose="translate",
        )
        translated = response.text.strip()
        if not translated:
            raise AnalysisError("翻译结果为空，请稍后重试")
        result = {
            "original": source,
            "translated": translated,
            "label": "AI 翻译",
            "cached": False,
        }
        with self._lock:
            self._cache[cache_key] = dict(result)
        return result

    def clear_conversation(self, conversation_id: str) -> None:
        with self._lock:
            for key in [key for key in self._cache if key[0] == conversation_id]:
                self._cache.pop(key, None)

    def clear_all(self) -> None:
        with self._lock:
            self._cache.clear()
