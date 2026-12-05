from __future__ import annotations

import difflib
import math
import re
import unicodedata
from collections import Counter
from typing import Any

HIGH_SIMILARITY_THRESHOLD = 80


def _normalise_text(value: Any) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return re.sub(r"\s+", "", text)


def _shingles(text: str, size: int = 3) -> Counter[str]:
    if len(text) < size:
        return Counter()
    return Counter(text[index : index + size] for index in range(len(text) - size + 1))


def _cosine(left: Counter[str], right: Counter[str]) -> float:
    if not left or not right:
        return 0.0
    dot = sum(count * right.get(token, 0) for token, count in left.items())
    left_norm = math.sqrt(sum(count * count for count in left.values()))
    right_norm = math.sqrt(sum(count * count for count in right.values()))
    if not left_norm or not right_norm:
        return 0.0
    return max(0.0, min(1.0, dot / (left_norm * right_norm)))


def _fragments(left: str, right: str, limit: int = 2) -> list[str]:
    matcher = difflib.SequenceMatcher(None, left, right, autojunk=False)
    blocks = sorted(
        (block for block in matcher.get_matching_blocks() if block.size >= 5),
        key=lambda block: block.size,
        reverse=True,
    )
    fragments: list[str] = []
    for block in blocks[:limit]:
        fragment = left[block.a : block.a + min(block.size, 200)].strip()
        if fragment and fragment not in fragments:
            fragments.append(fragment)
    return fragments


def compute_plagiarism(
    store: Any,
    conversation_id: str,
    result: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """批内两两查重；只返回匹配分数和短片段，不返回全文。"""
    documents = [
        document
        for document in store.list_documents(conversation_id)
        if str(document.get("title") or "").strip()
    ]
    conclusion_by_doc: dict[int, str] = {}
    if isinstance(result, dict):
        for extraction in result.get("extractions") or []:
            if not isinstance(extraction, dict):
                continue
            try:
                doc_id = int(extraction.get("document_id"))
            except (TypeError, ValueError):
                continue
            conclusion_by_doc[doc_id] = str(extraction.get("conclusion") or "")

    prepared: list[dict[str, Any]] = []
    for document in documents:
        doc_id = int(document["id"])
        raw_text = "\n".join(
            part
            for part in (
                str(document.get("title") or ""),
                str(document.get("abstract") or ""),
                conclusion_by_doc.get(doc_id, ""),
            )
            if part.strip()
        )
        normalised = _normalise_text(raw_text)
        if not normalised:
            continue
        prepared.append(
            {
                "id": doc_id,
                "title": str(document.get("title") or ""),
                "text": normalised,
                "shingles": _shingles(normalised),
            }
        )

    pairs: list[dict[str, Any]] = []
    for left_index in range(len(prepared)):
        for right_index in range(left_index + 1, len(prepared)):
            left = prepared[left_index]
            right = prepared[right_index]
            score = int(round(_cosine(left["shingles"], right["shingles"]) * 100))
            high = score >= HIGH_SIMILARITY_THRESHOLD
            pairs.append(
                {
                    "a": left["id"],
                    "b": right["id"],
                    "a_title": left["title"],
                    "b_title": right["title"],
                    "score": score,
                    "high_similarity": high,
                    "fragments": _fragments(left["text"], right["text"]) if high else [],
                }
            )
    pairs.sort(key=lambda item: (-int(item["score"]), int(item["a"]), int(item["b"])))
    return pairs
