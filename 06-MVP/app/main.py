from __future__ import annotations

import asyncio
import copy
import logging
import math
import os
import re
import threading
import time
import uuid
from collections import deque
from contextlib import suppress
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile, status
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from starlette.middleware.sessions import SessionMiddleware

from .analysis import AnalysisEngine
from .auth import is_authenticated, require_auth, verify_login
from .chat import ChatError, ChatService
from .citations import build_citations
from .config import settings
from .document_text_store import DocumentTextStore, DocumentTextStoreError
from .export import ExportError, build_export
from .hf_sync import HFConversationSync
from .jobs import DailyLimitError, JobConflictError, JobManager
from .llm import AnalysisError
from .parser import MAX_PDF_PAGES, PAGE_SEPARATOR, DocumentParseError, parse_pdf
from .partition import PartitionError, PartitionService
from .similarity import compute_plagiarism
from .translate import TranslationError, TranslationService
from .search import (
    DEFAULT_SEARCH_LIMIT,
    MAX_SEARCH_LIMIT,
    AcademicSearchService,
    download_oa_pdf,
    normalize_doi,
    public_download_error,
)
from .store import ConversationStore, utc_now
from .temp_cleanup import (
    cleanup_all_runtime,
    cleanup_conversation_runtime,
    cleanup_stale_runtime,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("gap-miner")

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = Path(settings.data_dir)
DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR = DATA_DIR / "uploads"

MIN_PAPERS = 3
MAX_PAPERS_LOCAL = 100
MAX_PAPERS_PUBLIC = 60
MAX_PDF_BYTES = 50 * 1024 * 1024
MAX_PARTITION_BYTES = 5 * 1024 * 1024
UPLOAD_CHUNK_SIZE = 1024 * 1024
ANALYZABLE_STATUSES = {"success", "ocr"}
TEMP_MAX_AGE_SECONDS = 8 * 3600
TEMP_CLEANUP_INTERVAL_SECONDS = 30 * 60
MAX_ANALYSIS_LLM_CALLS = 70
RATE_LIMIT_WINDOW_SECONDS = 60
RATE_LIMIT_LOGIN = 5
RATE_LIMIT_IMPORT = 10
RATE_LIMIT_SEARCH = 20
RATE_LIMIT_CHAT = 20
RATE_LIMIT_TRANSLATE = 20
RATE_LIMIT_ANALYSIS = 10
RATE_LIMIT_MEMORY_SYNC = 10
UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
SECURITY_POLICY = (
    "default-src 'self'; script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
    "form-action 'self'; object-src 'none'"
)
_SAFE_CONVERSATION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")


class SlidingWindowRateLimiter:
    """进程内按客户端 IP + 类别计数的滑动窗口限流器。"""

    def __init__(self, window_seconds: int = RATE_LIMIT_WINDOW_SECONDS) -> None:
        self._window_seconds = max(1, int(window_seconds))
        self._events: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str, limit: int) -> int:
        """返回 0 表示放行；返回正数表示需要等待的秒数。"""
        now = time.monotonic()
        cutoff = now - self._window_seconds
        with self._lock:
            bucket = self._events.setdefault(key, deque())
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= max(1, int(limit)):
                return max(1, math.ceil(bucket[0] + self._window_seconds - now))
            bucket.append(now)
            if len(self._events) > 2048:
                stale = [
                    bucket_key
                    for bucket_key, events in self._events.items()
                    if not events or events[-1] <= cutoff
                ]
                for bucket_key in stale:
                    self._events.pop(bucket_key, None)
            return 0

    def reset(self) -> None:
        with self._lock:
            self._events.clear()


RATE_LIMITER = SlidingWindowRateLimiter()


def _client_ip(request: Request) -> str:
    client = getattr(request, "client", None)
    host = getattr(client, "host", None) if client is not None else None
    return str(host or "unknown")


def _enforce_rate_limit(
    request: Request, bucket: str, limit: int, label: str
) -> None:
    retry_after = RATE_LIMITER.hit(f"{bucket}:{_client_ip(request)}", limit)
    if retry_after:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"{label}请求过于频繁，请 {retry_after} 秒后再试",
            headers={"Retry-After": str(retry_after)},
        )


def _request_origin_allowed(request: Request) -> bool:
    """校验 unsafe 请求的 Origin/Referer 与 Host 同源；无来源头时允许非浏览器客户端。

    http/https 均可（反向代理可能让 uvicorn 看到 http、浏览器 Origin 为 https），
    但 Origin/Referer 的 host:port 必须与请求 Host 完全一致。
    """
    origin = request.headers.get("origin")
    referer = request.headers.get("referer")
    candidate = origin if origin is not None else referer
    if not candidate:
        return origin is None
    try:
        parsed = urlsplit(candidate)
    except ValueError:
        return False
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        return False
    request_host = (request.headers.get("host") or request.url.netloc or "").lower()
    if not request_host:
        return False
    return parsed.netloc.lower() == request_host


def _apply_security_headers(response: Any) -> None:
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Content-Security-Policy"] = SECURITY_POLICY
    if settings.app_env.strip().lower() == "production":
        response.headers["Strict-Transport-Security"] = (
            "max-age=31536000; includeSubDomains"
        )


app = FastAPI(
    title="文献缺口挖掘助手",
    version="0.7.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
app.add_middleware(
    SessionMiddleware,
    secret_key=settings.effective_session_secret,
    session_cookie="gap_miner_session",
    max_age=8 * 3600,
    same_site="lax",
    https_only=settings.app_env != "local",
)


@app.middleware("http")
async def security_middleware(request: Request, call_next: Any) -> Any:
    if request.method in UNSAFE_METHODS and not _request_origin_allowed(request):
        response = JSONResponse(
            status_code=status.HTTP_403_FORBIDDEN,
            content={"detail": "跨站请求校验失败，请从本站页面发起请求"},
        )
    else:
        response = await call_next(request)
    _apply_security_headers(response)
    return response


store = ConversationStore(DATA_DIR / "app.db")
document_text_store = DocumentTextStore(DATA_DIR)
hf_sync = HFConversationSync(settings.hf_token, settings.hf_dataset, settings.hf_endpoint)
search_service = AcademicSearchService()
analysis_engine = AnalysisEngine(store, document_text_store)
job_manager = JobManager()
chat_service = ChatService(store)
translation_service = TranslationService(store, document_text_store)
partition_service = PartitionService()
_temp_cleanup_task: asyncio.Task[None] | None = None


@app.on_event("startup")
def startup_sync() -> None:
    """本地为空时从外部 HF Dataset 恢复对话记忆。"""
    if not hf_sync.available:
        logger.info("HF conversation sync not configured; using local store only")
        return
    if not store.is_empty():
        logger.info("Local conversation store not empty; skip pull")
        return
    snapshot = hf_sync.pull()
    if snapshot:
        restored = store.restore(snapshot)
        logger.info("Restored %s conversations from HF Dataset", restored)


def _cleanup_stale_temp_files() -> dict[str, int]:
    """清理超过 8h 会话上限的目录、孤儿目录及 .upload-* 残留。

    只动临时文件，不删除 SQLite 记忆/元数据/结果。
    """
    try:
        stats = cleanup_stale_runtime(
            DATA_DIR,
            store.conversation_ids(),
            max_age_seconds=TEMP_MAX_AGE_SECONDS,
        )
    except Exception:
        logger.warning("Periodic temporary file cleanup failed")
        return {"removed": 0, "kept": 0, "residue_removed": 0, "errors": 1}
    if stats["removed"] or stats["residue_removed"] or stats["errors"]:
        logger.info(
            "Temporary cleanup removed=%s kept=%s residue_removed=%s errors=%s",
            stats["removed"],
            stats["kept"],
            stats["residue_removed"],
            stats["errors"],
        )
    return stats


async def _periodic_temp_cleanup() -> None:
    while True:
        await asyncio.sleep(TEMP_CLEANUP_INTERVAL_SECONDS)
        try:
            await run_in_threadpool(_cleanup_stale_temp_files)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("Periodic temporary file cleanup loop failed")


def _schedule_hf_push() -> None:
    """结果/对话写入后 best-effort 后台同步；未配置或失败不影响主流程。"""
    if not hf_sync.available:
        return

    def worker() -> None:
        try:
            hf_sync.push(store.snapshot())
        except Exception:
            logger.warning("Background HF conversation sync failed")

    threading.Thread(
        target=worker, name="hf-conversation-push", daemon=True
    ).start()


@app.on_event("startup")
async def startup_temp_cleanup() -> None:
    global _temp_cleanup_task
    # 进程重启后不存在活跃会话任务，启动即清空全部 runtime 临时目录；
    # SQLite 中的对话记忆、文献元数据与分析结果保持不变。
    await run_in_threadpool(_cleanup_all_files)
    if _temp_cleanup_task is None or _temp_cleanup_task.done():
        _temp_cleanup_task = asyncio.create_task(_periodic_temp_cleanup())


@app.on_event("shutdown")
async def shutdown_temp_cleanup() -> None:
    global _temp_cleanup_task
    task = _temp_cleanup_task
    _temp_cleanup_task = None
    if task is not None:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


class LoginBody(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=200)


class ConversationBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    topic: str = Field(default="", max_length=200)
    language: str = Field(default="zh", pattern="^(zh|en)$")


class TextPaperBody(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    text: str = Field(min_length=1)


class SupplementTextBody(BaseModel):
    text: str = Field(min_length=1)


class SearchBody(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    kind: str = Field(default="keyword", pattern="^(keyword|doi|title)$")
    limit: int = Field(default=DEFAULT_SEARCH_LIMIT, ge=1, le=MAX_SEARCH_LIMIT)


class SearchImportItem(BaseModel):
    title: str = Field(min_length=1, max_length=500)
    authors: list[str] = Field(default_factory=list)
    year: int | None = None
    journal: str = ""
    abstract: str = ""
    doi: str = ""
    url: str = ""
    volume: str = ""
    issue: str = ""
    pages: str = ""
    oa_pdf_url: str = ""
    source: str = ""
    retrieved_at: str = ""


class SearchImportBody(BaseModel):
    items: list[SearchImportItem] = Field(default_factory=list)


class ChatBody(BaseModel):
    message: str = Field(min_length=1, max_length=2000)


class TranslateBody(BaseModel):
    document_id: int = Field(gt=0)
    scope: str = Field(pattern="^(title|abstract|conclusion|body)$")
    target_language: str = Field(pattern="^(zh|en)$")


class ExportBody(BaseModel):
    format: str = Field(pattern="^(md|pdf|docx)$")
    confirm_manual_review: bool = False


class _UploadValidationError(Exception):
    """上传校验失败；message 可直接展示给用户。"""


def _max_papers() -> int:
    return MAX_PAPERS_LOCAL if settings.app_env.strip().lower() == "local" else MAX_PAPERS_PUBLIC


def _max_papers_label() -> str:
    return "本机" if settings.app_env.strip().lower() == "local" else "公网"


def _require_conversation(conversation_id: str) -> dict[str, Any]:
    conversation = store.get_conversation(conversation_id)
    if not conversation:
        raise HTTPException(status_code=404, detail="会话不存在")
    return conversation


def _serialize_document(document: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(document["id"]),
        "title": document["title"],
        "authors": list(document.get("authors") or []),
        "year": document.get("year"),
        "journal": document.get("journal") or "",
        "doi": document.get("doi") or "",
        "url": document.get("url") or "",
        "volume": document.get("volume") or "",
        "issue": document.get("issue") or "",
        "pages": document.get("pages") or "",
        "abstract": document.get("abstract") or "",
        "source_type": document["source_type"],
        "size_label": document["size_label"],
        "status": document["status"],
        "ocr": bool(document.get("ocr")),
        "page_count": int(document.get("page_count") or 0),
    }


def _papers_payload(conversation_id: str) -> dict[str, Any]:
    documents = [_serialize_document(doc) for doc in store.list_documents(conversation_id)]
    analyzable_count = sum(1 for doc in documents if doc["status"] in ANALYZABLE_STATUSES)
    return {
        "conversation_id": conversation_id,
        "items": documents,
        "total": len(documents),
        "analyzable_count": analyzable_count,
        "min_papers": MIN_PAPERS,
        "max_papers": _max_papers(),
        "can_analyze": analyzable_count >= MIN_PAPERS,
    }


def _plain_filename(filename: str | None) -> str:
    value = (filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    value = "".join(ch for ch in value if ch.isprintable() and ch != "\x00").strip()
    return value[:255]


def _has_pdf_suffix(filename: str | None) -> bool:
    return _plain_filename(filename).lower().endswith(".pdf")


def _title_from_filename(filename: str) -> str:
    title = filename[:-4] if filename.lower().endswith(".pdf") else filename
    title = " ".join(title.split()).strip()
    return title[:300] or "未命名文献"


def _human_size(byte_count: int) -> str:
    if byte_count < 1024:
        return f"{byte_count} B"
    if byte_count < 1024 * 1024:
        return f"{byte_count / 1024:.1f} KB"
    return f"{byte_count / (1024 * 1024):.1f} MB"


def _safe_unlink(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        logger.warning("Temporary file cleanup failed")


def _conversation_upload_dir(conversation_id: str) -> Path:
    if not _SAFE_CONVERSATION_ID.fullmatch(conversation_id):
        raise HTTPException(status_code=404, detail="会话不存在")
    directory = UPLOAD_DIR / conversation_id
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def _original_pdf_path(conversation_id: str, document_id: int) -> Path:
    return _conversation_upload_dir(conversation_id) / f"{int(document_id)}.pdf"


def _result_without_translations(result: dict[str, Any]) -> dict[str, Any]:
    """创建不含逐篇 translations 的结果副本；缓存另行保存，不进入 SQLite/HF。"""
    cleaned = copy.deepcopy(result)
    extractions = cleaned.get("extractions")
    if isinstance(extractions, list):
        for extraction in extractions:
            if isinstance(extraction, dict):
                extraction.pop("translations", None)
    return cleaned


def _split_text_paragraphs(raw_text: str) -> tuple[list[dict[str, Any]], str]:
    normalized = raw_text.replace("\r\n", "\n").replace("\r", "\n").strip()
    parts = [
        part.strip()
        for part in re.split(r"\n\s*\n+", normalized)
        if part.strip()
    ]
    if not parts:
        return [], ""

    paragraphs: list[dict[str, Any]] = []
    offset = 0
    for para_no, part in enumerate(parts, start=1):
        paragraphs.append(
            {
                "para_no": para_no,
                "text": part,
                "char_start": offset,
                "char_end": offset + len(part),
            }
        )
        offset += len(part) + len(PAGE_SEPARATOR)
    return paragraphs, PAGE_SEPARATOR.join(parts)


def _mark_document_failed(conversation_id: str, document_id: int) -> dict[str, Any] | None:
    try:
        store.update_document(
            conversation_id,
            document_id,
            status="failed",
            ocr=False,
            page_count=0,
        )
    except Exception:
        logger.warning("Failed to mark paper as failed conv=%s doc=%s", conversation_id, document_id)
    document = store.get_document(conversation_id, document_id)
    return _serialize_document(document) if document else None


def _parse_into_document(
    conversation_id: str,
    document_id: int,
    pdf_path: Path,
    title_hint: str,
) -> tuple[dict[str, Any] | None, str, int]:
    try:
        parsed = parse_pdf(pdf_path, title_hint=title_hint)
    except DocumentParseError as exc:
        error = str(exc) or "PDF 解析失败"
        attempts = max(1, int(getattr(exc, "attempts", 1)))
        logger.warning(
            "Paper parse failed conv=%s doc=%s attempts=%s reason=%s",
            conversation_id,
            document_id,
            attempts,
            error[:300],
        )
        return _mark_document_failed(conversation_id, document_id), error, attempts
    except Exception as exc:
        logger.warning(
            "Paper parse crashed conv=%s doc=%s type=%s",
            conversation_id,
            document_id,
            type(exc).__name__,
        )
        return (
            _mark_document_failed(conversation_id, document_id),
            "解析失败（内部错误），请重试或粘贴全文补录",
            1,
        )

    pages = list(parsed.get("pages") or [])
    attempts = max(1, int(parsed.get("attempts") or 1))
    page_count = int(parsed.get("page_count") or len(pages))
    used_ocr = bool(parsed.get("used_ocr"))
    title = str(parsed.get("title") or title_hint or "未命名文献")
    full_text = PAGE_SEPARATOR.join(str(page.get("text") or "") for page in pages)

    payload: dict[str, Any] = {
        "version": 1,
        "title": title,
        "source_type": "pdf",
        "page_count": page_count,
        "used_ocr": used_ocr,
        "metadata": parsed.get("metadata") or {},
        "pages": pages,
        "paragraphs": [],
        "full_text": full_text,
        "char_offset_basis": "document",
    }
    try:
        document_text_store.save(conversation_id, document_id, payload)
    except DocumentTextStoreError:
        logger.warning("Paper text save failed conv=%s doc=%s", conversation_id, document_id)
        return (
            _mark_document_failed(conversation_id, document_id),
            "解析完成，但解析文本保存失败，请重试",
            attempts,
        )

    try:
        updated = store.update_document(
            conversation_id,
            document_id,
            title=title,
            status="ocr" if used_ocr else "success",
            ocr=used_ocr,
            page_count=page_count,
        )
    except Exception:
        logger.warning("Paper metadata update failed conv=%s doc=%s", conversation_id, document_id)
        return (
            _mark_document_failed(conversation_id, document_id),
            "解析完成，但文献状态保存失败，请重试",
            attempts,
        )
    if not updated:
        return None, "文献记录不存在，请重新上传", attempts

    logger.info(
        "Paper parsed conv=%s doc=%s pages=%s ocr=%s attempts=%s",
        conversation_id,
        document_id,
        page_count,
        used_ocr,
        attempts,
    )
    document = store.get_document(conversation_id, document_id)
    return (_serialize_document(document) if document else None), "", attempts


async def _save_upload_to_temp(upload: UploadFile, destination: Path) -> int:
    total = 0
    head = bytearray()
    try:
        with destination.open("wb") as handle:
            while True:
                chunk = await upload.read(UPLOAD_CHUNK_SIZE)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_PDF_BYTES:
                    limit_mb = MAX_PDF_BYTES // (1024 * 1024)
                    raise _UploadValidationError(f"文件超过 {limit_mb}MB 上限")
                if len(head) < 1024:
                    head.extend(chunk[: 1024 - len(head)])
                handle.write(chunk)
    except _UploadValidationError:
        raise
    except Exception as exc:
        raise _UploadValidationError("读取或保存上传文件失败") from exc
    finally:
        await upload.close()

    if total == 0:
        raise _UploadValidationError("文件为空")
    if b"%PDF-" not in bytes(head):
        raise _UploadValidationError("文件内容不是有效 PDF")
    return total


def _remove_document_files(conversation_id: str, document_id: int) -> None:
    try:
        document_text_store.delete(conversation_id, document_id)
    except (DocumentTextStoreError, ValueError):
        logger.warning("Paper text cleanup failed conv=%s doc=%s", conversation_id, document_id)
    if not _SAFE_CONVERSATION_ID.fullmatch(conversation_id):
        return
    try:
        path = UPLOAD_DIR / conversation_id / f"{int(document_id)}.pdf"
        path.unlink(missing_ok=True)
    except OSError:
        logger.warning("Paper upload cleanup failed conv=%s doc=%s", conversation_id, document_id)


def _cleanup_conversation_files(conversation_id: str) -> None:
    """只清理该会话临时文件，不删除 SQLite 记忆/元数据。"""
    try:
        cleanup_conversation_runtime(DATA_DIR, conversation_id)
    except Exception:
        logger.warning("Conversation temp cleanup failed conv=%s", conversation_id)


def _cleanup_all_files() -> None:
    """只清理全部临时文件，不删除 SQLite 记忆/元数据。"""
    try:
        cleanup_all_runtime(DATA_DIR)
    except Exception:
        logger.warning("All temporary file cleanup failed")


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "app_env": settings.app_env,
        "demo_user": settings.demo_username,
        "ocr_configured": settings.ocr_configured,
        "baidu_ocr_endpoint": settings.baidu_ocr_endpoint,
        "hf_configured": settings.hf_configured,
        "hf_endpoint": settings.hf_endpoint,
        "time": int(time.time()),
    }


@app.get("/api/config")
def public_config() -> dict[str, Any]:
    return {
        "max_papers_public": MAX_PAPERS_PUBLIC,
        "max_papers_local": MAX_PAPERS_LOCAL,
        "min_papers": MIN_PAPERS,
        "max_pdf_mb": MAX_PDF_BYTES // (1024 * 1024),
        "max_pdf_pages": MAX_PDF_PAGES,
        "daily_analyses": 3,
        "max_concurrent_tasks": 1,
        "retention": {"conversations": 20, "days": 90, "messages_per_conversation": 200},
        "languages": ["zh", "en"],
        "history_original_available": False,
        "hf_configured": settings.hf_configured,
        "memory_persistent": bool(hf_sync.available and not hf_sync.last_error),
    }


@app.post("/api/login")
def login(body: LoginBody, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(request, "login", RATE_LIMIT_LOGIN, "登录")
    if not verify_login(body.username, body.password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="账号或密码错误")
    request.session["auth"] = True
    request.session["user"] = body.username
    return {"ok": True, "user": body.username}


@app.post("/api/logout")
def logout(request: Request) -> dict[str, Any]:
    # 未登录请求不触碰临时文件，避免匿名请求清空单演示账号的当前会话数据。
    cleaned = False
    if is_authenticated(request):
        _cleanup_all_files()
        translation_service.clear_all()
        partition_service.clear_all()
        cleaned = True
    request.session.clear()
    return {"ok": True, "temp_cleaned": cleaned}


@app.get("/api/session")
def session_state(request: Request) -> dict[str, Any]:
    return {
        "authenticated": is_authenticated(request),
        "user": request.session.get("user") if is_authenticated(request) else None,
    }


@app.get("/api/conversations")
def list_conversations(_: None = Depends(require_auth)) -> list[dict[str, Any]]:
    return store.list_conversations()


@app.post("/api/conversations")
def create_conversation(
    body: ConversationBody, _: None = Depends(require_auth)
) -> dict[str, Any]:
    conversation_id = "conv-" + uuid.uuid4().hex
    store.upsert_conversation(
        conversation_id=conversation_id,
        name=body.name,
        topic=body.topic,
        language=body.language,
        documents=[],
        results=None,
    )
    return {"id": conversation_id, "created_at": utc_now()}


@app.get("/api/conversations/{conversation_id}")
def get_conversation(
    conversation_id: str, _: None = Depends(require_auth)
) -> dict[str, Any]:
    conversation = store.get_conversation(conversation_id)
    if not conversation:
        raise HTTPException(status_code=404, detail="会话不存在")
    return conversation


@app.post("/api/conversations/{conversation_id}/papers")
async def upload_papers(
    conversation_id: str,
    request: Request,
    files: list[UploadFile] = File(...),
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    """多文件 PDF 导入；单篇失败不阻塞其他篇。"""
    _require_conversation(conversation_id)
    _enforce_rate_limit(request, "import", RATE_LIMIT_IMPORT, "上传/补录")
    if not files:
        raise HTTPException(status_code=400, detail="请选择至少一个 PDF 文件")

    limit = _max_papers()
    potential_pdf_count = sum(1 for upload in files if _has_pdf_suffix(upload.filename))
    current_count = store.count_documents(conversation_id)
    if current_count + potential_pdf_count > limit:
        for upload in files:
            await upload.close()
        raise HTTPException(
            status_code=400,
            detail=(
                f"{_max_papers_label()}单次会话最多 {limit} 篇文献；"
                f"当前已有 {current_count} 篇，本次 PDF 共 {potential_pdf_count} 个"
            ),
        )

    upload_dir: Path | None = None
    if potential_pdf_count:
        try:
            upload_dir = _conversation_upload_dir(conversation_id)
        except OSError as exc:
            for upload in files:
                await upload.close()
            raise HTTPException(status_code=500, detail="临时上传目录不可用") from exc

    results: list[dict[str, Any]] = []
    for upload in files:
        filename = _plain_filename(upload.filename)
        display_name = filename or "未命名文件"

        if not filename.lower().endswith(".pdf"):
            await upload.close()
            results.append(
                {
                    "filename": display_name,
                    "ok": False,
                    "document": None,
                    "error": "仅支持 PDF（.pdf）；Word/CAJ/图片请先转为 PDF 或使用粘贴文本",
                    "attempts": 0,
                }
            )
            continue

        assert upload_dir is not None
        temp_path = upload_dir / f".upload-{uuid.uuid4().hex}.pdf"
        try:
            size_bytes = await _save_upload_to_temp(upload, temp_path)
        except _UploadValidationError as exc:
            _safe_unlink(temp_path)
            results.append(
                {
                    "filename": display_name,
                    "ok": False,
                    "document": None,
                    "error": str(exc),
                    "attempts": 0,
                }
            )
            continue

        title = _title_from_filename(filename)
        try:
            document_id = store.add_document(
                conversation_id,
                title,
                source_type="pdf",
                size_label=_human_size(size_bytes),
                status="parsing",
                ocr=False,
                page_count=0,
            )
        except Exception:
            _safe_unlink(temp_path)
            logger.warning("Paper document insert failed conv=%s", conversation_id)
            results.append(
                {
                    "filename": display_name,
                    "ok": False,
                    "document": None,
                    "error": "无法创建文献记录，请稍后重试",
                    "attempts": 0,
                }
            )
            continue

        target_path = upload_dir / f"{document_id}.pdf"
        try:
            os.replace(temp_path, target_path)
        except OSError:
            _safe_unlink(temp_path)
            try:
                store.delete_document(conversation_id, document_id)
            except Exception:
                logger.warning("Paper row cleanup failed conv=%s doc=%s", conversation_id, document_id)
            logger.warning("Paper upload save failed conv=%s doc=%s", conversation_id, document_id)
            results.append(
                {
                    "filename": display_name,
                    "ok": False,
                    "document": None,
                    "error": "无法保存原始 PDF，请稍后重试",
                    "attempts": 0,
                }
            )
            continue

        try:
            document, error, attempts = _parse_into_document(
                conversation_id,
                document_id,
                target_path,
                title,
            )
        except Exception as exc:
            logger.warning(
                "Paper processing failed conv=%s doc=%s type=%s",
                conversation_id,
                document_id,
                type(exc).__name__,
            )
            document = _mark_document_failed(conversation_id, document_id)
            error = "解析失败（内部错误），请重试或粘贴全文补录"
            attempts = 1

        results.append(
            {
                "filename": display_name,
                "ok": not error,
                "document": document,
                "error": error,
                "attempts": attempts,
            }
        )

    payload = _papers_payload(conversation_id)
    payload["results"] = results
    return payload


@app.post("/api/conversations/{conversation_id}/text")
def add_text_paper(
    conversation_id: str,
    body: TextPaperBody,
    request: Request,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    """粘贴文本按段落保存为文献；不调用 OCR。"""
    _require_conversation(conversation_id)
    _enforce_rate_limit(request, "import", RATE_LIMIT_IMPORT, "上传/补录")
    paragraphs, full_text = _split_text_paragraphs(body.text)
    if not full_text:
        raise HTTPException(status_code=400, detail="粘贴文本不能为空")

    limit = _max_papers()
    current_count = store.count_documents(conversation_id)
    if current_count >= limit:
        raise HTTPException(
            status_code=400,
            detail=f"{_max_papers_label()}单次会话最多 {limit} 篇文献；请先删除部分文献",
        )

    requested_title = (body.title or "").strip()
    if requested_title:
        title = requested_title
    else:
        first_line = next(
            (
                line.strip()
                for line in str(paragraphs[0]["text"]).splitlines()
                if line.strip()
            ),
            "",
        )
        title = first_line[:80] or "粘贴文本"

    try:
        document_id = store.add_document(
            conversation_id,
            title,
            source_type="text",
            size_label=f"{len(full_text)} 字符",
            status="success",
            ocr=False,
            page_count=0,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail="无法创建文献记录，请稍后重试") from exc

    payload: dict[str, Any] = {
        "version": 1,
        "title": title,
        "source_type": "text",
        "page_count": 0,
        "used_ocr": False,
        "metadata": {},
        "pages": [],
        "paragraphs": paragraphs,
        "full_text": full_text,
        "char_offset_basis": "document",
    }
    try:
        document_text_store.save(conversation_id, document_id, payload)
    except (DocumentTextStoreError, ValueError) as exc:
        try:
            store.delete_document(conversation_id, document_id)
        except Exception:
            pass
        logger.warning("Text paper save failed conv=%s doc=%s", conversation_id, document_id)
        raise HTTPException(status_code=500, detail="粘贴文本保存失败，请重试") from exc

    result = _papers_payload(conversation_id)
    document = store.get_document(conversation_id, document_id)
    result["document"] = _serialize_document(document) if document else None
    return result


@app.post("/api/conversations/{conversation_id}/papers/{document_id}/text")
def supplement_paper_text(
    conversation_id: str,
    document_id: int,
    body: SupplementTextBody,
    request: Request,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    """为 failed/metadata 文献补录全文；保留原 id、标题，转为可分析。"""
    _require_conversation(conversation_id)
    _enforce_rate_limit(request, "import", RATE_LIMIT_IMPORT, "上传/补录")
    document = store.get_document(conversation_id, document_id)
    if not document:
        raise HTTPException(status_code=404, detail="文献不存在")
    old_status = str(document.get("status") or "")
    if old_status not in {"failed", "metadata"}:
        raise HTTPException(
            status_code=409,
            detail="仅解析失败或仅元数据的文献可补录全文；该文献已有全文",
        )

    paragraphs, full_text = _split_text_paragraphs(body.text)
    if not full_text:
        raise HTTPException(status_code=400, detail="补录文本不能为空")

    payload: dict[str, Any] = {
        "version": 1,
        "title": document["title"],
        "source_type": document["source_type"],
        "page_count": 0,
        "used_ocr": False,
        "metadata": {},
        "pages": [],
        "paragraphs": paragraphs,
        "full_text": full_text,
        "char_offset_basis": "document",
        "supplemented": True,
        "previous_status": old_status,
    }
    try:
        document_text_store.save(conversation_id, document_id, payload)
    except (DocumentTextStoreError, ValueError) as exc:
        logger.warning("Supplement text save failed conv=%s doc=%s", conversation_id, document_id)
        raise HTTPException(status_code=500, detail="补录文本保存失败，请重试") from exc

    if not store.update_document(
        conversation_id,
        document_id,
        status="success",
        ocr=False,
        page_count=0,
        size_label=f"{len(full_text)} 字符",
    ):
        raise HTTPException(status_code=404, detail="文献不存在")

    updated = store.get_document(conversation_id, document_id)
    summary = _papers_payload(conversation_id)
    return {
        "ok": True,
        "document": _serialize_document(updated) if updated else None,
        "total": summary["total"],
        "analyzable_count": summary["analyzable_count"],
        "can_analyze": summary["can_analyze"],
    }


@app.post("/api/conversations/{conversation_id}/search")
def search_academic(
    conversation_id: str,
    body: SearchBody,
    request: Request,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    _enforce_rate_limit(request, "search", RATE_LIMIT_SEARCH, "在线检索")
    if body.kind == "doi" and not normalize_doi(body.query):
        raise HTTPException(status_code=400, detail="DOI 格式不正确")
    try:
        return search_service.search(body.query, kind=body.kind, limit=body.limit)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Academic search failed: %s", type(exc).__name__)
        raise HTTPException(status_code=500, detail="学术检索失败，请稍后重试") from exc


@app.post("/api/conversations/{conversation_id}/search/import")
def import_search_results(
    conversation_id: str,
    body: SearchImportBody,
    request: Request,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    _enforce_rate_limit(request, "import", RATE_LIMIT_IMPORT, "上传/补录")
    if not body.items:
        raise HTTPException(status_code=400, detail="请至少勾选一条检索结果")

    limit = _max_papers()
    current_count = store.count_documents(conversation_id)
    if current_count + len(body.items) > limit:
        raise HTTPException(
            status_code=400,
            detail=(
                f"{_max_papers_label()}单次会话最多 {limit} 篇文献；"
                f"当前已有 {current_count} 篇，本次勾选 {len(body.items)} 条"
            ),
        )

    upload_dir: Path | None = None
    if any((item.oa_pdf_url or "").strip() for item in body.items):
        try:
            upload_dir = _conversation_upload_dir(conversation_id)
        except OSError as exc:
            raise HTTPException(status_code=500, detail="临时上传目录不可用") from exc

    results: list[dict[str, Any]] = []
    for item in body.items:
        title = " ".join(item.title.split()).strip()[:500] or "未命名检索文献"
        oa_url = (item.oa_pdf_url or "").strip()
        link = (item.url or "").strip()
        base_result: dict[str, Any] = {
            "title": title,
            "source": item.source,
            "doi": item.doi,
            "url": link,
            "volume": item.volume,
            "issue": item.issue,
            "pages": item.pages,
            "abstract": item.abstract,
            "oa_pdf_url": oa_url,
            "oa_downloaded": False,
            "ok": False,
            "document": None,
            "error": "",
            "message": "",
            "attempts": 0,
        }

        if not oa_url:
            try:
                document_id = store.add_document(
                    conversation_id,
                    title,
                    source_type="search",
                    size_label="仅元数据",
                    status="metadata",
                    ocr=False,
                    page_count=0,
                    authors=item.authors,
                    year=item.year,
                    journal=item.journal,
                    doi=item.doi,
                    url=link,
                    volume=item.volume,
                    issue=item.issue,
                    pages=item.pages,
                    abstract=item.abstract,
                )
            except Exception:
                logger.warning("Search metadata insert failed conv=%s", conversation_id)
                base_result["error"] = "无法创建文献记录，请稍后重试"
                results.append(base_result)
                continue
            document = store.get_document(conversation_id, document_id)
            base_result["ok"] = True
            base_result["document"] = _serialize_document(document) if document else None
            base_result["message"] = (
                f"该文献无开放获取 PDF，已仅保存元数据；原文链接：{link}"
                if link
                else "该文献无开放获取 PDF，已仅保存元数据"
            )
            results.append(base_result)
            continue

        assert upload_dir is not None
        try:
            document_id = store.add_document(
                conversation_id,
                title,
                source_type="pdf",
                size_label="",
                status="parsing",
                ocr=False,
                page_count=0,
                authors=item.authors,
                year=item.year,
                journal=item.journal,
                doi=item.doi,
                url=link,
                volume=item.volume,
                issue=item.issue,
                pages=item.pages,
                abstract=item.abstract,
            )
        except Exception:
            logger.warning("Search PDF insert failed conv=%s", conversation_id)
            base_result["error"] = "无法创建文献记录，请稍后重试"
            results.append(base_result)
            continue

        target_path = upload_dir / f"{document_id}.pdf"
        try:
            size_bytes = download_oa_pdf(
                oa_url,
                target_path,
                max_bytes=MAX_PDF_BYTES,
            )
        except Exception as exc:
            error = public_download_error(exc)
            _safe_unlink(target_path)
            try:
                store.update_document(
                    conversation_id,
                    document_id,
                    status="metadata",
                    ocr=False,
                    page_count=0,
                    size_label="仅元数据",
                )
            except Exception:
                logger.warning("Search download failure status update failed doc=%s", document_id)
            document = store.get_document(conversation_id, document_id)
            base_result["document"] = _serialize_document(document) if document else None
            base_result["error"] = error
            base_result["message"] = (
                f"{error}；已保留元数据；原文链接：{link}"
                if link
                else f"{error}；已保留元数据"
            )
            results.append(base_result)
            continue

        try:
            store.update_document(conversation_id, document_id, size_label=_human_size(size_bytes))
        except Exception:
            logger.warning("Search size update failed doc=%s", document_id)
        try:
            parsed_document, parse_error, attempts = _parse_into_document(
                conversation_id,
                document_id,
                target_path,
                title,
            )
        except Exception as exc:
            logger.warning(
                "Search import parse failed conv=%s doc=%s type=%s",
                conversation_id,
                document_id,
                type(exc).__name__,
            )
            parsed_document = _mark_document_failed(conversation_id, document_id)
            parse_error = "解析失败（内部错误），请重试或粘贴全文补录"
            attempts = 1

        base_result["ok"] = not parse_error
        base_result["document"] = parsed_document
        base_result["error"] = parse_error
        base_result["oa_downloaded"] = True
        base_result["attempts"] = attempts
        base_result["message"] = (
            "已下载开放获取 PDF 并完成解析"
            if not parse_error
            else "已下载开放获取 PDF，但解析失败，可重试或补录全文"
        )
        results.append(base_result)

    payload = _papers_payload(conversation_id)
    payload["results"] = results
    return payload


@app.get("/api/conversations/{conversation_id}/papers")
def list_papers(
    conversation_id: str, _: None = Depends(require_auth)
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    return _papers_payload(conversation_id)


@app.get("/api/conversations/{conversation_id}/papers/{document_id}/pages")
def get_paper_pages(
    conversation_id: str,
    document_id: int,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    """返回当前会话内指定文献的页文本与偏移；不返回其它会话内容。"""
    _require_conversation(conversation_id)
    if not store.get_document(conversation_id, document_id):
        raise HTTPException(status_code=404, detail="文献不存在")

    try:
        data = document_text_store.load(conversation_id, document_id)
    except (DocumentTextStoreError, ValueError) as exc:
        logger.warning(
            "Paper pages read failed conv=%s doc=%s", conversation_id, document_id
        )
        raise HTTPException(status_code=500, detail="页文本读取失败") from exc
    if data is None:
        raise HTTPException(status_code=404, detail="页文本不存在")

    raw_pages = data.get("pages") if isinstance(data.get("pages"), list) else []
    pages: list[dict[str, Any]] = []
    for index, item in enumerate(raw_pages, start=1):
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "")
        try:
            page_no = int(item.get("page_no") or index)
            char_start = int(item.get("char_start") or 0)
            char_end = int(item.get("char_end") if item.get("char_end") is not None else char_start + len(text))
        except (TypeError, ValueError):
            page_no = index
            char_start = 0
            char_end = len(text)
        pages.append(
            {
                "page_no": page_no,
                "text": text,
                "char_start": char_start,
                "char_end": char_end,
                "ocr": bool(item.get("ocr")),
            }
        )

    raw_paragraphs = (
        data.get("paragraphs") if isinstance(data.get("paragraphs"), list) else []
    )
    paragraphs: list[dict[str, Any]] = []
    for index, item in enumerate(raw_paragraphs, start=1):
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "")
        try:
            para_no = int(item.get("para_no") or index)
            char_start = int(item.get("char_start") or 0)
            char_end = int(
                item.get("char_end")
                if item.get("char_end") is not None
                else char_start + len(text)
            )
        except (TypeError, ValueError):
            para_no = index
            char_start = 0
            char_end = len(text)
        paragraphs.append(
            {
                "para_no": para_no,
                "text": text,
                "char_start": char_start,
                "char_end": char_end,
            }
        )

    full_text = data.get("full_text")
    if not isinstance(full_text, str):
        full_text = PAGE_SEPARATOR.join(page["text"] for page in pages)
    try:
        stored_page_count = int(data.get("page_count"))
    except (TypeError, ValueError):
        stored_page_count = len(pages)

    return {
        "document_id": document_id,
        "page_count": max(0, stored_page_count),
        "full_text_len": len(full_text),
        "pages": pages,
        "paragraphs": paragraphs,
    }


@app.post(
    "/api/conversations/{conversation_id}/analysis",
    status_code=status.HTTP_202_ACCEPTED,
)
def start_analysis(
    conversation_id: str,
    request: Request,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    _enforce_rate_limit(request, "analysis", RATE_LIMIT_ANALYSIS, "分析启动")
    documents = [
        document
        for document in store.list_documents(conversation_id)
        if document.get("status") in ANALYZABLE_STATUSES
    ]
    if len(documents) < MIN_PAPERS:
        raise HTTPException(
            status_code=409,
            detail=f"可分析文献不足：当前 {len(documents)} 篇，至少需要 {MIN_PAPERS} 篇",
        )
    estimated_llm_calls = len(documents) + 2
    if estimated_llm_calls > MAX_ANALYSIS_LLM_CALLS:
        raise HTTPException(
            status_code=409,
            detail=(
                f"单次分析最多 {MAX_ANALYSIS_LLM_CALLS} 次模型调用"
                f"（当前 {len(documents)} 篇将产生约 {estimated_llm_calls} 次），"
                "请减少文献后重试"
            ),
        )
    if not settings.deepseek_api_key.strip():
        raise HTTPException(
            status_code=503,
            detail="DeepSeek Key 未配置，请部署者检查环境变量",
        )

    def work(progress: Any) -> None:
        result = analysis_engine.run(conversation_id, progress)
        try:
            translation_service.remember_analysis(conversation_id, result)
        except Exception:
            logger.warning("Translation cache seeding failed type=%s", "unexpected")
        cleaned_result = _result_without_translations(result)
        if not store.save_result(conversation_id, cleaned_result):
            raise AnalysisError("分析结果保存失败，请稍后重试")
        _schedule_hf_push()

    try:
        state = job_manager.start(conversation_id, len(documents), work)
    except JobConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except DailyLimitError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    return state


@app.get("/api/conversations/{conversation_id}/analysis")
def get_analysis_status(
    conversation_id: str,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    state = job_manager.get_state(conversation_id)
    if state is not None:
        return state

    result = store.get_result(conversation_id)
    if result is not None:
        documents = result.get("documents") if isinstance(result.get("documents"), list) else []
        try:
            tokens = int(result.get("tokens") or 0)
        except (TypeError, ValueError):
            tokens = 0
        created_at = str(result.get("created_at") or "")
        return {
            "job_id": None,
            "conversation_id": conversation_id,
            "status": "completed",
            "phase": "finalizing",
            "completed": len(documents),
            "total": len(documents),
            "current_title": "",
            "tokens": tokens,
            "result_ready": True,
            "error": "",
            "started_at": created_at,
            "updated_at": created_at,
        }

    return {
        "job_id": None,
        "conversation_id": conversation_id,
        "status": "idle",
        "phase": "",
        "completed": 0,
        "total": 0,
        "current_title": "",
        "tokens": 0,
        "result_ready": False,
        "error": "",
        "started_at": None,
        "updated_at": None,
    }


@app.get("/api/conversations/{conversation_id}/results")
def get_analysis_results(
    conversation_id: str,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    result = store.get_result(conversation_id)
    if result is None:
        raise HTTPException(status_code=404, detail="分析结果不存在")
    return result


@app.post("/api/conversations/{conversation_id}/chat")
def chat_with_conversation(
    conversation_id: str,
    body: ChatBody,
    request: Request,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    _enforce_rate_limit(request, "chat", RATE_LIMIT_CHAT, "AI 对话")
    if not settings.deepseek_api_key.strip():
        raise HTTPException(
            status_code=503, detail="DeepSeek Key 未配置，请部署者检查环境变量"
        )
    try:
        result = chat_service.reply(conversation_id, body.message)
    except ChatError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except AnalysisError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Chat failed: %s", type(exc).__name__)
        raise HTTPException(status_code=500, detail="AI 对话失败，请稍后重试") from exc
    _schedule_hf_push()
    return result


@app.get("/api/conversations/{conversation_id}/messages")
def list_chat_messages(
    conversation_id: str,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    messages = store.list_messages(conversation_id)
    return {"items": messages, "total": len(messages)}


@app.post("/api/conversations/{conversation_id}/translate")
def translate_paper(
    conversation_id: str,
    body: TranslateBody,
    request: Request,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    _enforce_rate_limit(request, "translate", RATE_LIMIT_TRANSLATE, "翻译")
    if not settings.deepseek_api_key.strip():
        raise HTTPException(
            status_code=503, detail="DeepSeek Key 未配置，请部署者检查环境变量"
        )
    try:
        return translation_service.translate(
            conversation_id,
            body.document_id,
            body.scope,
            body.target_language,
        )
    except TranslationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except AnalysisError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Translation failed: %s", type(exc).__name__)
        raise HTTPException(status_code=500, detail="翻译失败，请稍后重试") from exc


@app.get("/api/conversations/{conversation_id}/plagiarism")
def plagiarism_report(
    conversation_id: str,
    _: None = Depends(require_auth),
) -> list[dict[str, Any]]:
    _require_conversation(conversation_id)
    result = store.get_result(conversation_id)
    items = compute_plagiarism(store, conversation_id, result)
    if result is not None:
        result["plagiarism"] = items
        result["plagiarism_summary"] = {
            "total": len(items),
            "high_similarity": sum(
                1 for item in items if item.get("high_similarity")
            ),
            "threshold": 80,
        }
        if not store.save_result(conversation_id, result):
            raise HTTPException(status_code=500, detail="查重结果保存失败，请稍后重试")
        _schedule_hf_push()
    return items


@app.post("/api/conversations/{conversation_id}/partition")
async def import_partition_csv(
    conversation_id: str,
    file: UploadFile = File(...),
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    filename = str(file.filename or "")
    if not filename.lower().endswith(".csv"):
        await file.close()
        raise HTTPException(status_code=400, detail="仅支持 CSV 分区表")
    content = await file.read(MAX_PARTITION_BYTES + 1)
    await file.close()
    if len(content) > MAX_PARTITION_BYTES:
        raise HTTPException(status_code=400, detail="CSV 文件超过 5MB 上限")
    documents = store.list_documents(conversation_id)
    try:
        status = partition_service.import_csv(conversation_id, content, documents)
    except PartitionError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    result = store.get_result(conversation_id)
    if result is not None:
        result["partition_matches"] = status["items"]
        result["partition_configured"] = bool(status["configured"])
        result["partition_source_rows"] = int(status["source_rows"])
        if not store.save_result(conversation_id, result):
            raise HTTPException(status_code=500, detail="分区结果保存失败，请稍后重试")
        _schedule_hf_push()
    return status


@app.get("/api/conversations/{conversation_id}/partition")
def get_partition_status(
    conversation_id: str,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    return partition_service.status(
        conversation_id, store.list_documents(conversation_id)
    )


@app.get("/api/conversations/{conversation_id}/citations")
def get_citations(
    conversation_id: str,
    format: str = "gbt",
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    if format not in {"gbt", "apa"}:
        raise HTTPException(status_code=400, detail="format 必须是 gbt 或 apa")
    return build_citations(store.list_documents(conversation_id), format)


@app.post("/api/conversations/{conversation_id}/export")
def export_report(
    conversation_id: str,
    body: ExportBody,
    _: None = Depends(require_auth),
) -> FileResponse:
    conversation = _require_conversation(conversation_id)
    result = store.get_result(conversation_id)
    if result is None:
        raise HTTPException(status_code=404, detail="分析结果不存在")
    manual_ids = [
        str(item.get("id"))
        for item in result.get("evidence") or []
        if isinstance(item, dict) and item.get("status") == "manual_review"
    ]
    if manual_ids and not body.confirm_manual_review:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "存在需人工核对的证据，请确认后再导出",
                "manual_review_ids": manual_ids,
            },
        )
    try:
        path, filename, media_type = build_export(
            conversation,
            result,
            store.list_documents(conversation_id),
            body.format,
            utc_now(),
        )
    except ExportError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Export failed format=%s type=%s", body.format, type(exc).__name__)
        raise HTTPException(
            status_code=500, detail="导出生成失败，请重试或改用其它格式"
        ) from exc

    def cleanup() -> None:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass

    try:
        return FileResponse(
            path=str(path),
            filename=filename,
            media_type=media_type,
            background=BackgroundTask(cleanup),
        )
    except Exception:
        cleanup()
        raise


@app.post("/api/conversations/{conversation_id}/papers/{document_id}/retry")
def retry_paper(
    conversation_id: str,
    document_id: int,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    document = store.get_document(conversation_id, document_id)
    if not document:
        raise HTTPException(status_code=404, detail="文献不存在")
    if document["source_type"] != "pdf":
        raise HTTPException(status_code=400, detail="粘贴文本无需重试解析")

    pdf_path = _original_pdf_path(conversation_id, document_id)
    if not pdf_path.is_file():
        raise HTTPException(
            status_code=409,
            detail="原始 PDF 临时文件已清理，无法重试；请重新上传该文献或粘贴全文补录",
        )

    store.update_document(
        conversation_id,
        document_id,
        status="parsing",
        ocr=False,
        page_count=0,
    )
    try:
        parsed_document, error, attempts = _parse_into_document(
            conversation_id,
            document_id,
            pdf_path,
            str(document.get("title") or "未命名文献"),
        )
    except Exception as exc:
        logger.warning(
            "Paper retry failed conv=%s doc=%s type=%s",
            conversation_id,
            document_id,
            type(exc).__name__,
        )
        parsed_document = _mark_document_failed(conversation_id, document_id)
        error = "解析失败（内部错误），请重试或粘贴全文补录"
        attempts = 1

    return {"ok": not error, "document": parsed_document, "error": error, "attempts": attempts}


@app.delete("/api/conversations/{conversation_id}/papers/{document_id}")
def delete_paper(
    conversation_id: str,
    document_id: int,
    _: None = Depends(require_auth),
) -> dict[str, Any]:
    _require_conversation(conversation_id)
    document = store.get_document(conversation_id, document_id)
    if not document:
        raise HTTPException(status_code=404, detail="文献不存在")
    if not store.delete_document(conversation_id, document_id):
        raise HTTPException(status_code=404, detail="文献不存在")
    _remove_document_files(conversation_id, document_id)
    return {"ok": True, "deleted_id": document_id}


@app.delete("/api/conversations/{conversation_id}")
def delete_conversation(
    conversation_id: str, _: None = Depends(require_auth)
) -> dict[str, Any]:
    store.delete_conversation(conversation_id)
    _cleanup_conversation_files(conversation_id)
    translation_service.clear_conversation(conversation_id)
    partition_service.delete_conversation(conversation_id)
    return {"ok": True}


@app.post("/api/conversations/clear")
def clear_conversations(_: None = Depends(require_auth)) -> dict[str, Any]:
    store.clear_all()
    _cleanup_all_files()
    translation_service.clear_all()
    partition_service.clear_all()
    return {"ok": True}


@app.post("/api/conversations/sync")
def sync_conversations(
    request: Request, _: None = Depends(require_auth)
) -> dict[str, Any]:
    """把当前对话记忆推送到外部 HF Dataset；失败时返回明确状态。"""
    _enforce_rate_limit(request, "memory_sync", RATE_LIMIT_MEMORY_SYNC, "对话记忆同步")
    ok = hf_sync.push(store.snapshot())
    return {"ok": ok, "error": hf_sync.last_error if not ok else ""}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.exception_handler(HTTPException)
def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    response = JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
        headers=exc.headers,
    )
    _apply_security_headers(response)
    return response


@app.exception_handler(Exception)
def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.error("Unhandled request error type=%s", type(exc).__name__)
    response = JSONResponse(
        status_code=500, content={"detail": "服务器内部错误，请稍后重试"}
    )
    _apply_security_headers(response)
    return response
