from __future__ import annotations

import logging
import os
import re
import shutil
import time
from pathlib import Path
from typing import Iterable

logger = logging.getLogger(__name__)

RUNTIME_DIR_NAMES = ("uploads", "conversations")
_SAFE_CONVERSATION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")


def _remove_path(path: Path) -> bool:
    try:
        if path.is_symlink():
            path.unlink()
        elif path.is_dir():
            shutil.rmtree(path)
        elif path.exists():
            path.unlink()
        else:
            return False
        return True
    except OSError:
        logger.warning("Runtime temp cleanup failed for one entry")
        return False


def cleanup_all_runtime(data_dir: str | Path) -> int:
    """删除全部上传原件与页文本；不触碰 SQLite 对话记忆。"""
    base = Path(data_dir)
    removed = 0
    for name in RUNTIME_DIR_NAMES:
        if _remove_path(base / name):
            removed += 1
    return removed


def cleanup_conversation_runtime(data_dir: str | Path, conversation_id: str) -> int:
    """删除指定会话的上传原件与页文本；不触碰 SQLite。"""
    if not _SAFE_CONVERSATION_ID.fullmatch(str(conversation_id)):
        return 0
    base = Path(data_dir)
    removed = 0
    for name in RUNTIME_DIR_NAMES:
        if _remove_path(base / name / conversation_id):
            removed += 1
    return removed


def _cleanup_upload_residue(directory: Path) -> tuple[int, int]:
    """递归删除有效会话目录中的 .upload-* 残留文件。"""
    removed = 0
    errors = 0
    try:
        walker = os.walk(directory, followlinks=False)
        for root, _dirs, files in walker:
            for filename in files:
                if not filename.startswith(".upload-"):
                    continue
                path = Path(root) / filename
                try:
                    path.unlink()
                    removed += 1
                except OSError:
                    errors += 1
    except OSError:
        errors += 1
    return removed, errors


def cleanup_stale_runtime(
    data_dir: str | Path,
    valid_conversation_ids: Iterable[str],
    *,
    max_age_seconds: float = 8 * 3600,
    now: float | None = None,
) -> dict[str, int]:
    """清理过期/孤儿会话目录，并递归清理有效目录内的 .upload-* 残留。

    返回 removed/kept/residue_removed/errors 计数；不删除数据库。
    """
    base = Path(data_dir)
    valid = {str(item) for item in valid_conversation_ids}
    cutoff = (time.time() if now is None else float(now)) - float(max_age_seconds)
    removed = 0
    kept = 0
    residue_removed = 0
    errors = 0

    for root_name in RUNTIME_DIR_NAMES:
        root = base / root_name
        if not root.is_dir():
            continue
        try:
            children = list(root.iterdir())
        except OSError:
            errors += 1
            continue
        for child in children:
            should_remove = False
            if child.is_symlink() or not child.is_dir():
                should_remove = True
            elif not _SAFE_CONVERSATION_ID.fullmatch(child.name) or child.name not in valid:
                should_remove = True
            else:
                try:
                    should_remove = child.stat().st_mtime < cutoff
                except OSError:
                    errors += 1
                    continue
            if should_remove:
                if _remove_path(child):
                    removed += 1
                else:
                    errors += 1
            else:
                kept += 1
                residue_count, residue_errors = _cleanup_upload_residue(child)
                residue_removed += residue_count
                errors += residue_errors

    return {
        "removed": removed,
        "kept": kept,
        "residue_removed": residue_removed,
        "errors": errors,
    }
