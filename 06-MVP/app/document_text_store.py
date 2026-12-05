from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_CONVERSATION_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")


class DocumentTextStoreError(RuntimeError):
    """解析文本读写失败；message 不包含本地路径。"""


class DocumentTextStore:
    """会话级解析文本存储：data/conversations/<conversation_id>/<doc_id>.json。

    这些文本只用于当前实例的解析/证据定位，不进入 HF Dataset，
    不写入对话记忆快照；会话或单篇文献删除时清理。
    """

    def __init__(self, data_dir: str | Path):
        self._root = Path(data_dir) / "conversations"
        self._lock = threading.RLock()

    @staticmethod
    def _validate_conversation_id(conversation_id: str) -> str:
        if not isinstance(conversation_id, str) or not _CONVERSATION_ID_PATTERN.fullmatch(
            conversation_id
        ):
            raise ValueError("非法会话 ID")
        return conversation_id

    @staticmethod
    def _validate_document_id(document_id: int) -> int:
        if isinstance(document_id, bool) or not isinstance(document_id, int) or document_id <= 0:
            raise ValueError("非法文献 ID")
        return document_id

    def _conversation_dir(self, conversation_id: str, *, create: bool = False) -> Path:
        conversation_id = self._validate_conversation_id(conversation_id)
        directory = self._root / conversation_id
        if create:
            directory.mkdir(parents=True, exist_ok=True)
        return directory

    def _path(self, conversation_id: str, document_id: int) -> Path:
        document_id = self._validate_document_id(document_id)
        return self._conversation_dir(conversation_id) / f"{document_id}.json"

    def save(self, conversation_id: str, document_id: int, payload: dict[str, Any]) -> None:
        if not isinstance(payload, dict):
            raise DocumentTextStoreError("解析文本格式不正确")

        conversation_id = self._validate_conversation_id(conversation_id)
        document_id = self._validate_document_id(document_id)
        data = dict(payload)
        data["version"] = int(data.get("version") or 1)
        data["conversation_id"] = conversation_id
        data["document_id"] = document_id
        data["saved_at"] = datetime.now(timezone.utc).isoformat()

        with self._lock:
            directory = self._conversation_dir(conversation_id, create=True)
            target = directory / f"{document_id}.json"
            temp_name: str | None = None
            try:
                with tempfile.NamedTemporaryFile(
                    mode="w",
                    encoding="utf-8",
                    suffix=".tmp",
                    prefix=f"{document_id}-",
                    dir=directory,
                    delete=False,
                ) as handle:
                    temp_name = handle.name
                    json.dump(data, handle, ensure_ascii=False, separators=(",", ":"))
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(temp_name, target)
            except (OSError, TypeError, ValueError) as exc:
                if temp_name:
                    try:
                        Path(temp_name).unlink(missing_ok=True)
                    except OSError:
                        pass
                raise DocumentTextStoreError("解析文本保存失败") from exc

    def load(self, conversation_id: str, document_id: int) -> dict[str, Any] | None:
        path = self._path(conversation_id, document_id)
        if not path.is_file():
            return None
        try:
            with self._lock:
                content = path.read_text(encoding="utf-8")
            data = json.loads(content)
        except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise DocumentTextStoreError("解析文本读取失败") from exc
        if not isinstance(data, dict):
            raise DocumentTextStoreError("解析文本格式不正确")
        return data

    def delete(self, conversation_id: str, document_id: int) -> bool:
        path = self._path(conversation_id, document_id)
        with self._lock:
            try:
                if not path.exists():
                    return False
                path.unlink()
                return True
            except OSError as exc:
                raise DocumentTextStoreError("解析文本删除失败") from exc

    def delete_conversation(self, conversation_id: str) -> None:
        conversation_id = self._validate_conversation_id(conversation_id)
        directory = self._root / conversation_id
        with self._lock:
            if not directory.exists():
                return
            try:
                shutil.rmtree(directory)
            except OSError as exc:
                raise DocumentTextStoreError("会话解析文本清理失败") from exc

    def delete_all(self) -> None:
        with self._lock:
            if not self._root.exists():
                return
            try:
                shutil.rmtree(self._root)
            except OSError as exc:
                raise DocumentTextStoreError("解析文本清理失败") from exc
