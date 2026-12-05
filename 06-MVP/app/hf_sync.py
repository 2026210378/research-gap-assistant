from __future__ import annotations

import json
import logging
import tempfile
import threading
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

SNAPSHOT_FILENAME = "conversations.json"


class HFConversationSync:
    """把对话记忆快照同步到外部私有 HF Dataset。

    - 本地开发：HF_ENDPOINT=https://hf-mirror.com
    - HF Space 运行时：HF_ENDPOINT=https://huggingface.co（平台内网可访问）
    - 未配置或不可用时由调用方降级为本地/内存，并在界面提示。
    """

    def __init__(self, token: str, repo_id: str, endpoint: str):
        self.token = token
        self.repo_id = repo_id
        self.endpoint = endpoint.rstrip("/")
        self.available = bool(token and repo_id)
        self.last_error = ""
        self._lock = threading.Lock()

    def pull(self) -> dict[str, Any] | None:
        if not self.available:
            return None
        with self._lock:
            try:
                from huggingface_hub import hf_hub_download

                path = hf_hub_download(
                    repo_id=self.repo_id,
                    filename=SNAPSHOT_FILENAME,
                    repo_type="dataset",
                    token=self.token,
                    endpoint=self.endpoint,
                )
                return json.loads(Path(path).read_text(encoding="utf-8"))
            except Exception as exc:  # 文件不存在/网络不可用
                self.last_error = str(exc)[:300]
                logger.warning("HF conversation memory pull failed: %s", self.last_error)
                return None

    def push(self, snapshot: dict[str, Any]) -> bool:
        if not self.available:
            return False
        with self._lock:
            try:
                from huggingface_hub import HfApi

                api = HfApi(endpoint=self.endpoint, token=self.token)
                with tempfile.NamedTemporaryFile(
                    "w", suffix=".json", delete=False, encoding="utf-8"
                ) as handle:
                    json.dump(snapshot, handle, ensure_ascii=False, indent=2)
                    temp_path = handle.name
                try:
                    api.upload_file(
                        path_or_fileobj=temp_path,
                        path_in_repo=SNAPSHOT_FILENAME,
                        repo_id=self.repo_id,
                        repo_type="dataset",
                        commit_message="sync conversation memory",
                    )
                finally:
                    Path(temp_path).unlink(missing_ok=True)
                self.last_error = ""
                return True
            except Exception as exc:
                self.last_error = str(exc)[:300]
                logger.warning("HF conversation memory push failed: %s", self.last_error)
                return False
