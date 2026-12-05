from __future__ import annotations

import logging
import threading
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from .llm import AnalysisError
from .store import utc_now

logger = logging.getLogger(__name__)

ANALYSIS_PHASES = {"extract", "gaps", "topics", "finalizing"}
ACTIVE_STATUSES = {"queued", "running"}
DAILY_ANALYSIS_LIMIT = 3


class JobConflictError(RuntimeError):
    """已有分析任务运行。"""


class DailyLimitError(RuntimeError):
    """每日分析次数已用完。"""


def _utc_date() -> str:
    return datetime.now(timezone.utc).date().isoformat()


class JobProgress:
    def __init__(self, manager: "JobManager", job_id: str) -> None:
        self._manager = manager
        self._job_id = job_id

    def set_phase(self, phase: str) -> None:
        normalized = phase if phase in ANALYSIS_PHASES else "extract"
        self._manager._update_job(
            self._job_id,
            phase=normalized,
            clear_title=normalized != "extract",
        )

    def set_total(self, total: int) -> None:
        self._manager._update_job(self._job_id, total=max(0, int(total)))

    def document_started(self, title: str) -> None:
        self._manager._update_job(self._job_id, current_title=str(title or "")[:500])

    def document_finished(self) -> None:
        self._manager._increment_completed(self._job_id)

    def set_tokens(self, tokens: int) -> None:
        self._manager._update_job(self._job_id, tokens=max(0, int(tokens)))


class JobManager:
    """进程内单账号分析任务状态与每日限额。"""

    def __init__(self, daily_limit: int = DAILY_ANALYSIS_LIMIT) -> None:
        self._lock = threading.RLock()
        self._daily_limit = max(1, int(daily_limit))
        self._daily_date = _utc_date()
        self._daily_count = 0
        self._states: dict[str, dict[str, Any]] = {}
        self._states_by_job: dict[str, dict[str, Any]] = {}
        self._active_job_id: str | None = None

    def _reset_daily_if_needed(self) -> None:
        today = _utc_date()
        if today != self._daily_date:
            self._daily_date = today
            self._daily_count = 0

    def _active_state(self) -> dict[str, Any] | None:
        if not self._active_job_id:
            return None
        state = self._states_by_job.get(self._active_job_id)
        if not state or state["status"] not in ACTIVE_STATUSES:
            self._active_job_id = None
            return None
        return state

    def start(
        self,
        conversation_id: str,
        total_documents: int,
        work: Callable[[JobProgress], Any],
    ) -> dict[str, Any]:
        with self._lock:
            self._reset_daily_if_needed()
            if self._active_state() is not None:
                raise JobConflictError("已有分析任务正在运行，请稍后再试")
            if self._daily_count >= self._daily_limit:
                raise DailyLimitError(
                    f"今日分析次数已用完（每日最多 {self._daily_limit} 次），请明日再试"
                )
            self._daily_count += 1
            job_id = "job-" + uuid.uuid4().hex
            now = utc_now()
            state = {
                "job_id": job_id,
                "conversation_id": conversation_id,
                "status": "queued",
                "phase": "extract",
                "completed": 0,
                "total": max(0, int(total_documents)),
                "current_title": "",
                "tokens": 0,
                "result_ready": False,
                "error": "",
                "started_at": now,
                "updated_at": now,
            }
            self._states[conversation_id] = state
            self._states_by_job[job_id] = state
            self._active_job_id = job_id
            progress = JobProgress(self, job_id)
            thread = threading.Thread(
                target=self._run,
                args=(job_id, progress, work),
                name=f"analysis-{job_id}",
                daemon=True,
            )
            thread.start()
            return dict(state)

    def _run(
        self,
        job_id: str,
        progress: JobProgress,
        work: Callable[[JobProgress], Any],
    ) -> None:
        with self._lock:
            state = self._states_by_job.get(job_id)
            if not state:
                return
            state["status"] = "running"
            state["updated_at"] = utc_now()
        try:
            work(progress)
        except AnalysisError as exc:
            self._fail(job_id, str(exc))
        except Exception:
            logger.warning("Analysis job crashed type=%s", "unexpected")
            self._fail(job_id, "分析失败，请稍后重试")
        else:
            self._complete(job_id)

    def _update_job(
        self,
        job_id: str,
        *,
        phase: str | None = None,
        total: int | None = None,
        current_title: str | None = None,
        tokens: int | None = None,
        clear_title: bool = False,
    ) -> None:
        with self._lock:
            state = self._states_by_job.get(job_id)
            if not state or state["status"] not in ACTIVE_STATUSES:
                return
            if phase is not None:
                state["phase"] = phase
            if total is not None:
                state["total"] = max(0, int(total))
            if tokens is not None:
                state["tokens"] = max(0, int(tokens))
            if clear_title:
                state["current_title"] = ""
            elif current_title is not None:
                state["current_title"] = current_title
            state["updated_at"] = utc_now()

    def _increment_completed(self, job_id: str) -> None:
        with self._lock:
            state = self._states_by_job.get(job_id)
            if not state or state["status"] not in ACTIVE_STATUSES:
                return
            state["completed"] = min(
                int(state["total"]), int(state["completed"]) + 1
            )
            if int(state["completed"]) >= int(state["total"]):
                state["current_title"] = ""
            state["updated_at"] = utc_now()

    def _complete(self, job_id: str) -> None:
        with self._lock:
            state = self._states_by_job.get(job_id)
            if not state:
                return
            state["status"] = "completed"
            state["phase"] = "finalizing"
            state["completed"] = int(state["total"])
            state["current_title"] = ""
            state["result_ready"] = True
            state["error"] = ""
            state["updated_at"] = utc_now()
            if self._active_job_id == job_id:
                self._active_job_id = None

    def _fail(self, job_id: str, error: str) -> None:
        with self._lock:
            state = self._states_by_job.get(job_id)
            if not state:
                return
            state["status"] = "failed"
            state["result_ready"] = False
            state["error"] = str(error or "分析失败，请稍后重试")[:2000]
            state["updated_at"] = utc_now()
            if self._active_job_id == job_id:
                self._active_job_id = None

    def get_state(self, conversation_id: str) -> dict[str, Any] | None:
        with self._lock:
            state = self._states.get(conversation_id)
            return dict(state) if state else None

    def daily_count(self) -> int:
        with self._lock:
            self._reset_daily_if_needed()
            return self._daily_count
