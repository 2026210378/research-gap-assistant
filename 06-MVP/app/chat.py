from __future__ import annotations

import json
from typing import Any, Callable

from .config import settings
from .llm import AnalysisError, DeepSeekClient
from .store import ConversationStore


class ChatError(RuntimeError):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


class ChatService:
    def __init__(
        self,
        store: ConversationStore,
        *,
        client_factory: Callable[[], DeepSeekClient] | None = None,
        history_limit: int = 50,
    ) -> None:
        self._store = store
        self._client_factory = client_factory or (lambda: DeepSeekClient())
        self._history_limit = max(1, int(history_limit))

    def reply(self, conversation_id: str, message: str) -> dict[str, Any]:
        conversation = self._store.get_conversation(conversation_id)
        if not conversation:
            raise ChatError("会话不存在", 404)
        result = self._store.get_result(conversation_id)
        if result is None:
            raise ChatError("分析结果不存在，请先完成分析", 404)
        if not settings.deepseek_api_key.strip():
            raise ChatError("DeepSeek Key 未配置，请部署者检查环境变量", 503)

        message = str(message or "").strip()
        if not (1 <= len(message) <= 2000):
            raise ChatError("消息长度需为 1–2000 字", 400)

        documents = [
            {
                "id": int(document["id"]),
                "title": document.get("title") or "",
                "authors": list(document.get("authors") or []),
                "year": document.get("year"),
                "journal": document.get("journal") or "",
                "doi": document.get("doi") or "",
                "volume": document.get("volume") or "",
                "issue": document.get("issue") or "",
                "pages": document.get("pages") or "",
                "abstract": document.get("abstract") or "",
                "status": document.get("status") or "",
            }
            for document in self._store.list_documents(conversation_id)
        ]
        evidence = [
            {
                "id": item.get("id"),
                "document_title": item.get("document_title"),
                "page_no": item.get("page_no"),
                "para_no": item.get("para_no"),
                "quote": item.get("quote"),
                "status": item.get("status"),
            }
            for item in result.get("evidence") or []
            if isinstance(item, dict)
        ]
        gaps = [
            {
                "id": item.get("id"),
                "type": item.get("type"),
                "description": item.get("description") or item.get("desc"),
                "evidence_ids": item.get("evidence_ids") or item.get("refs") or [],
            }
            for item in result.get("gaps") or []
            if isinstance(item, dict)
        ]
        topics = [
            {
                "id": item.get("id"),
                "title": item.get("title"),
                "research_question": item.get("research_question") or item.get("q"),
                "entry_point": item.get("entry_point") or item.get("entry"),
                "gap_ids": item.get("gap_ids") or [],
                "evidence_ids": item.get("evidence_ids") or [],
                "metrics": item.get("metrics") or {},
                "design": item.get("design") or {},
            }
            for item in result.get("topics") or []
            if isinstance(item, dict)
        ]
        history = self._store.list_messages(
            conversation_id, limit=self._history_limit
        )
        language = str(conversation.get("language") or "zh")
        language_name = "English" if language.lower().startswith("en") else "简体中文"

        context = {
            "conversation": {
                "name": conversation.get("name"),
                "topic": conversation.get("topic"),
                "language": language,
            },
            "documents": documents,
            "gaps": gaps,
            "topics": topics,
            "evidence": evidence,
        }
        history_text = "\n".join(
            f"{item['role']}: {item['content'][:2000]}"
            for item in history
            if item.get("role") in {"user", "ai"}
        )
        prompt = (
            "以下是当前会话的文献元数据、分析结果摘要和最近对话记忆。"
            "文献全文和页文本不在上下文中，不得声称读取了全文。\n"
            f"会话上下文（JSON）：\n{json.dumps(context, ensure_ascii=False)}\n\n"
            f"最近 {len(history)} 条对话记忆：\n{history_text or '（无）'}\n\n"
            f"用户新问题：{message}"
        )
        system = (
            "你是文献研究助手。只能依据提供的当前会话上下文和最近对话回答；"
            "不得联网检索，不得修改、补造或覆盖分析结果、缺口、证据或选题。"
            "历史对话只是对话记忆，不是新证据；引用证据时必须使用上下文中已有的 "
            "evidence ID 和 quote，不得编造。回答使用"
            f"{language_name}。"
        )
        client = self._client_factory()
        response = client.complete(prompt, system=system, max_tokens=4000, purpose="chat")
        reply = response.text.strip()
        if not reply:
            raise AnalysisError("AI 未返回有效回答，请稍后重试")

        self._store.add_message(conversation_id, "user", message)
        message_id = self._store.add_message(conversation_id, "ai", reply)
        return {
            "reply": reply,
            "tokens": int(response.input_tokens + response.output_tokens),
            "message_id": message_id,
        }
