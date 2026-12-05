from __future__ import annotations

import csv
import io
import re
import threading
from datetime import datetime, timezone
from typing import Any

ISSN_RE = re.compile(r"(\d{4})\s*-\s*(\d{3}[\dXx])")
_HEADER_ALIASES = {
    "issn": {"issn", "issn号", "国际标准刊号"},
    "journal": {"journal", "journalname", "期刊名", "刊名", "期刊"},
    "partition": {"partition", "分区", "分区等级"},
    "year": {"year", "年份", "年度"},
}
_HEADER_LOOKUP = {
    alias: field
    for field, aliases in _HEADER_ALIASES.items()
    for alias in aliases
}


class PartitionError(ValueError):
    """CSV 分区表导入失败，message 可展示。"""


def _normalise_header(value: Any) -> str:
    return re.sub(r"[\s_\-]+", "", str(value or "").strip().lower())


def _normalise_issn(value: Any) -> str:
    raw = re.sub(r"[^0-9Xx]", "", str(value or "")).upper()
    if len(raw) != 8:
        return ""
    return f"{raw[:4]}-{raw[4:]}"


def _normalise_journal(value: Any) -> str:
    text = str(value or "").casefold()
    return re.sub(r"[\W_]+", "", text, flags=re.UNICODE)


def _document_issn(document: dict[str, Any]) -> str:
    direct = _normalise_issn(document.get("issn"))
    if direct:
        return direct
    match = ISSN_RE.search(str(document.get("journal") or ""))
    if not match:
        return ""
    return _normalise_issn(match.group(1) + match.group(2))


def _row_year(value: Any) -> int | None:
    match = re.search(r"(?:19|20)\d{2}", str(value or ""))
    return int(match.group(0)) if match else None


def _choose_row(rows: list[dict[str, Any]], document_year: Any) -> dict[str, Any]:
    try:
        year = int(document_year) if document_year is not None else None
    except (TypeError, ValueError):
        year = None
    if year is not None:
        for row in rows:
            if row["year_number"] == year:
                return row
    year_rows = [row for row in rows if row["year_number"] is not None]
    if year_rows:
        return max(year_rows, key=lambda row: row["year_number"])
    return rows[0]


class PartitionService:
    """进程内分区 CSV 表与会话匹配结果；不持久化 CSV 原文。"""

    def __init__(self) -> None:
        self._states: dict[str, dict[str, Any]] = {}
        self._lock = threading.RLock()

    def import_csv(
        self, conversation_id: str, content: bytes, documents: list[dict[str, Any]]
    ) -> dict[str, Any]:
        try:
            text = content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise PartitionError("CSV 必须是 UTF-8 编码") from exc
        if not text.strip():
            raise PartitionError("CSV 文件为空")
        reader = csv.DictReader(io.StringIO(text))
        if not reader.fieldnames:
            raise PartitionError("CSV 缺少表头")
        header_map: dict[str, str] = {}
        for header in reader.fieldnames:
            field = _HEADER_LOOKUP.get(_normalise_header(header))
            if field and field not in header_map:
                header_map[field] = header
        if "journal" not in header_map and "issn" not in header_map:
            raise PartitionError("CSV 表头需包含 ISSN 或期刊名/journal")
        if "partition" not in header_map:
            raise PartitionError("CSV 表头需包含 partition/分区")

        rows: list[dict[str, Any]] = []
        for source_row, raw in enumerate(reader, start=2):
            if not raw:
                continue
            issn = _normalise_issn(raw.get(header_map.get("issn", ""), ""))
            journal = str(raw.get(header_map.get("journal", ""), "") or "").strip()
            partition = str(raw.get(header_map.get("partition", ""), "") or "").strip()
            year_value = str(raw.get(header_map.get("year", ""), "") or "").strip()
            if not issn and not journal:
                continue
            if not partition:
                continue
            rows.append(
                {
                    "issn": issn,
                    "journal": journal,
                    "journal_key": _normalise_journal(journal),
                    "partition": partition[:200],
                    "year": year_value[:50],
                    "year_number": _row_year(year_value),
                    "source_row": source_row,
                }
            )
        if not rows:
            raise PartitionError("CSV 没有可用的分区数据行")

        with self._lock:
            self._states[conversation_id] = {
                "rows": rows,
                "source_rows": len(rows),
                "imported_at": datetime.now(timezone.utc).isoformat(),
            }
        return self._build_result(conversation_id, documents)

    def delete_conversation(self, conversation_id: str) -> None:
        with self._lock:
            self._states.pop(conversation_id, None)

    def clear_all(self) -> None:
        with self._lock:
            self._states.clear()

    def status(
        self, conversation_id: str, documents: list[dict[str, Any]]
    ) -> dict[str, Any]:
        with self._lock:
            configured = conversation_id in self._states
        if not configured:
            items = [
                {
                    "document_id": int(document["id"]),
                    "title": str(document.get("title") or ""),
                    "journal": str(document.get("journal") or ""),
                    "issn": _document_issn(document),
                    "status": "unmatched",
                    "reason": "未配置分区数据",
                }
                for document in documents
            ]
            return {
                "configured": False,
                "matched": 0,
                "unmatched": len(items),
                "source_rows": 0,
                "items": items,
                "message": "未配置分区数据",
            }
        return self._build_result(conversation_id, documents)

    def _build_result(
        self, conversation_id: str, documents: list[dict[str, Any]]
    ) -> dict[str, Any]:
        with self._lock:
            state = self._states.get(conversation_id)
            if not state:
                return self.status(conversation_id, documents)
            rows = list(state["rows"])
            source_rows = int(state["source_rows"])

        issn_index: dict[str, list[dict[str, Any]]] = {}
        journal_index: dict[str, list[dict[str, Any]]] = {}
        for row in rows:
            if row["issn"]:
                issn_index.setdefault(row["issn"], []).append(row)
            if row["journal_key"]:
                journal_index.setdefault(row["journal_key"], []).append(row)

        items: list[dict[str, Any]] = []
        matched = 0
        for document in documents:
            doc_issn = _document_issn(document)
            doc_journal_key = _normalise_journal(document.get("journal"))
            match_row = None
            match_by = ""
            if doc_issn and doc_issn in issn_index:
                match_row = _choose_row(issn_index[doc_issn], document.get("year"))
                match_by = "issn"
            elif doc_journal_key and doc_journal_key in journal_index:
                match_row = _choose_row(
                    journal_index[doc_journal_key], document.get("year")
                )
                match_by = "journal"
            item = {
                "document_id": int(document["id"]),
                "title": str(document.get("title") or ""),
                "journal": str(document.get("journal") or ""),
                "issn": doc_issn,
                "status": "matched" if match_row else "unmatched",
                "match_by": match_by or None,
            }
            if match_row:
                matched += 1
                item.update(
                    {
                        "partition": match_row["partition"],
                        "year": match_row["year"],
                        "source_row": match_row["source_row"],
                        "matched_journal": match_row["journal"],
                    }
                )
            else:
                item["reason"] = "未匹配"
            items.append(item)
        return {
            "configured": True,
            "matched": matched,
            "unmatched": len(items) - matched,
            "source_rows": source_rows,
            "items": items,
        }
