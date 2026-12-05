from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

MAX_CONVERSATIONS = 20
MAX_MESSAGES_PER_CONVERSATION = 200
RETENTION_DAYS = 90


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalize_authors(value: Any) -> list[str]:
    """把列表或 JSON 数组字符串规范为稳定的字符串列表。"""
    if value is None:
        return []
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        try:
            parsed = json.loads(text)
        except (json.JSONDecodeError, TypeError):
            parsed = [text]
    else:
        parsed = value
    if not isinstance(parsed, (list, tuple)):
        parsed = [parsed]
    authors: list[str] = []
    for item in parsed:
        name = str(item or "").strip()
        if name:
            authors.append(name[:200])
    return authors[:50]


def dump_authors(value: Any) -> str:
    return json.dumps(normalize_authors(value), ensure_ascii=False)


def normalize_year(value: Any) -> int | None:
    if value is None or value == "":
        return None
    try:
        year = int(value)
    except (TypeError, ValueError):
        return None
    return year if 1000 <= year <= 3000 else None


def _row_to_document(row: sqlite3.Row) -> dict[str, Any]:
    document = dict(row)
    document["authors"] = normalize_authors(document.get("authors"))
    document["year"] = normalize_year(document.get("year"))
    document["journal"] = str(document.get("journal") or "")
    document["doi"] = str(document.get("doi") or "")
    document["url"] = str(document.get("url") or "")
    document["volume"] = str(document.get("volume") or "")
    document["issue"] = str(document.get("issue") or "")
    document["pages"] = str(document.get("pages") or "")
    document["abstract"] = str(document.get("abstract") or "")
    return document


class ConversationStore:
    """对话记忆存储（本地 SQLite）。

    正式版通过 HFConversationSync 将 snapshot 同步到外部私有 HF Dataset；
    SQLite 只是运行期缓存，不依赖 Space 容器本地磁盘做长期持久化。
    """

    def __init__(self, db_path: str | Path):
        path = Path(db_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        self._path = path
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock, self._conn:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    topic TEXT NOT NULL DEFAULT '',
                    language TEXT NOT NULL DEFAULT 'zh',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    conversation_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
                CREATE TABLE IF NOT EXISTS documents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    conversation_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    source_type TEXT NOT NULL DEFAULT '',
                    size_label TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT '',
                    ocr INTEGER NOT NULL DEFAULT 0,
                    page_count INTEGER NOT NULL DEFAULT 0,
                    position INTEGER NOT NULL DEFAULT 0,
                    authors TEXT NOT NULL DEFAULT '[]',
                    year INTEGER,
                    journal TEXT NOT NULL DEFAULT '',
                    doi TEXT NOT NULL DEFAULT '',
                    url TEXT NOT NULL DEFAULT '',
                    volume TEXT NOT NULL DEFAULT '',
                    issue TEXT NOT NULL DEFAULT '',
                    pages TEXT NOT NULL DEFAULT '',
                    abstract TEXT NOT NULL DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS idx_documents_conv ON documents(conversation_id);
                CREATE TABLE IF NOT EXISTS results (
                    conversation_id TEXT PRIMARY KEY,
                    payload TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                """
            )
            existing_columns = {
                str(row["name"])
                for row in self._conn.execute("PRAGMA table_info(documents)").fetchall()
            }
            migrations = [
                ("authors", "ALTER TABLE documents ADD COLUMN authors TEXT NOT NULL DEFAULT '[]'"),
                ("year", "ALTER TABLE documents ADD COLUMN year INTEGER"),
                ("journal", "ALTER TABLE documents ADD COLUMN journal TEXT NOT NULL DEFAULT ''"),
                ("doi", "ALTER TABLE documents ADD COLUMN doi TEXT NOT NULL DEFAULT ''"),
                ("url", "ALTER TABLE documents ADD COLUMN url TEXT NOT NULL DEFAULT ''"),
                ("volume", "ALTER TABLE documents ADD COLUMN volume TEXT NOT NULL DEFAULT ''"),
                ("issue", "ALTER TABLE documents ADD COLUMN issue TEXT NOT NULL DEFAULT ''"),
                ("pages", "ALTER TABLE documents ADD COLUMN pages TEXT NOT NULL DEFAULT ''"),
                ("abstract", "ALTER TABLE documents ADD COLUMN abstract TEXT NOT NULL DEFAULT ''"),
            ]
            for column, statement in migrations:
                if column not in existing_columns:
                    self._conn.execute(statement)

    # ---------- 写入 ----------
    def upsert_conversation(
        self,
        conversation_id: str,
        name: str,
        topic: str = "",
        language: str = "zh",
        documents: list[dict[str, Any]] | None = None,
        results: dict[str, Any] | None = None,
    ) -> None:
        now = utc_now()
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT id FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if row:
                self._conn.execute(
                    "UPDATE conversations SET name = ?, topic = ?, language = ?, updated_at = ? WHERE id = ?",
                    (name, topic, language, now, conversation_id),
                )
            else:
                self._conn.execute(
                    "INSERT INTO conversations(id, name, topic, language, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (conversation_id, name, topic, language, now, now),
                )
            if documents is not None:
                self._conn.execute("DELETE FROM documents WHERE conversation_id = ?", (conversation_id,))
                for index, doc in enumerate(documents):
                    self._conn.execute(
                        """INSERT INTO documents(
                               conversation_id, title, source_type, size_label, status, ocr,
                               page_count, position, authors, year, journal, doi, url,
                               volume, issue, pages, abstract
                           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            conversation_id,
                            str(doc.get("title", ""))[:500],
                            str(doc.get("source_type", "")),
                            str(doc.get("size_label", "")),
                            str(doc.get("status", "")),
                            1 if doc.get("ocr") else 0,
                            int(doc.get("page_count") or 0),
                            index,
                            dump_authors(doc.get("authors")),
                            normalize_year(doc.get("year")),
                            str(doc.get("journal") or "")[:300],
                            str(doc.get("doi") or "")[:500],
                            str(doc.get("url") or "")[:2000],
                            str(doc.get("volume") or "")[:100],
                            str(doc.get("issue") or "")[:100],
                            str(doc.get("pages") or "")[:100],
                            str(doc.get("abstract") or "")[:10000],
                        ),
                    )
            if results is not None:
                payload = json.dumps(results, ensure_ascii=False)
                self._conn.execute(
                    """INSERT INTO results(conversation_id, payload, updated_at) VALUES (?, ?, ?)
                       ON CONFLICT(conversation_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at""",
                    (conversation_id, payload, now),
                )
        self.trim()

    def add_message(self, conversation_id: str, role: str, content: str) -> int:
        now = utc_now()
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "INSERT INTO messages(conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)",
                (conversation_id, role, content[:20000], now),
            )
            self._conn.execute(
                "UPDATE conversations SET updated_at = ? WHERE id = ?", (now, conversation_id)
            )
            self._conn.execute(
                """DELETE FROM messages WHERE conversation_id = ? AND id NOT IN (
                       SELECT id FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?
                   )""",
                (conversation_id, conversation_id, MAX_MESSAGES_PER_CONVERSATION),
            )
            return int(cursor.lastrowid)

    def list_messages(
        self, conversation_id: str, *, limit: int | None = None
    ) -> list[dict[str, Any]]:
        """返回消息；指定 limit 时返回最近 N 条，仍按时间正序。"""
        with self._lock:
            if limit is not None:
                rows = self._conn.execute(
                    """SELECT id, role, content, created_at FROM messages
                       WHERE conversation_id = ? ORDER BY id DESC LIMIT ?""",
                    (conversation_id, max(0, int(limit))),
                ).fetchall()
                rows = list(reversed(rows))
            else:
                rows = self._conn.execute(
                    """SELECT id, role, content, created_at FROM messages
                       WHERE conversation_id = ? ORDER BY id""",
                    (conversation_id,),
                ).fetchall()
            return [dict(row) for row in rows]

    def add_document(
        self,
        conversation_id: str,
        title: str,
        *,
        source_type: str = "pdf",
        size_label: str = "",
        status: str = "parsing",
        ocr: bool = False,
        page_count: int = 0,
        authors: list[str] | str | None = None,
        year: int | None = None,
        journal: str = "",
        doi: str = "",
        url: str = "",
        volume: str = "",
        issue: str = "",
        pages: str = "",
        abstract: str = "",
    ) -> int:
        """新增文献元数据并返回文献 ID；正文/页文本不进入本表。"""
        now = utc_now()
        with self._lock, self._conn:
            conversation_row = self._conn.execute(
                "SELECT id FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if not conversation_row:
                raise KeyError("会话不存在")
            row = self._conn.execute(
                "SELECT COALESCE(MAX(position), -1) AS p FROM documents WHERE conversation_id = ?",
                (conversation_id,),
            ).fetchone()
            position = int(row["p"]) + 1
            cursor = self._conn.execute(
                """INSERT INTO documents(
                       conversation_id, title, source_type, size_label, status, ocr,
                       page_count, position, authors, year, journal, doi, url,
                       volume, issue, pages, abstract
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    conversation_id,
                    str(title or "")[:500],
                    str(source_type or "")[:40],
                    str(size_label or "")[:80],
                    str(status or "")[:40],
                    1 if ocr else 0,
                    max(0, int(page_count or 0)),
                    position,
                    dump_authors(authors),
                    normalize_year(year),
                    str(journal or "")[:300],
                    str(doi or "")[:500],
                    str(url or "")[:2000],
                    str(volume or "")[:100],
                    str(issue or "")[:100],
                    str(pages or "")[:100],
                    str(abstract or "")[:10000],
                ),
            )
            self._conn.execute(
                "UPDATE conversations SET updated_at = ? WHERE id = ?", (now, conversation_id)
            )
            return int(cursor.lastrowid)

    def update_document(
        self,
        conversation_id: str,
        document_id: int,
        *,
        title: str | None = None,
        size_label: str | None = None,
        status: str | None = None,
        ocr: bool | None = None,
        page_count: int | None = None,
        authors: list[str] | str | None = None,
        year: int | None = None,
        journal: str | None = None,
        doi: str | None = None,
        url: str | None = None,
        volume: str | None = None,
        issue: str | None = None,
        pages: str | None = None,
        abstract: str | None = None,
    ) -> bool:
        """更新单篇文献的解析状态/元数据；不触碰快照中的结果。"""
        assignments: list[str] = []
        values: list[Any] = []
        if title is not None:
            assignments.append("title = ?")
            values.append(str(title)[:500])
        if size_label is not None:
            assignments.append("size_label = ?")
            values.append(str(size_label)[:80])
        if status is not None:
            assignments.append("status = ?")
            values.append(str(status)[:40])
        if ocr is not None:
            assignments.append("ocr = ?")
            values.append(1 if ocr else 0)
        if page_count is not None:
            assignments.append("page_count = ?")
            values.append(max(0, int(page_count)))
        if authors is not None:
            assignments.append("authors = ?")
            values.append(dump_authors(authors))
        if year is not None:
            assignments.append("year = ?")
            values.append(normalize_year(year))
        if journal is not None:
            assignments.append("journal = ?")
            values.append(str(journal)[:300])
        if doi is not None:
            assignments.append("doi = ?")
            values.append(str(doi)[:500])
        if url is not None:
            assignments.append("url = ?")
            values.append(str(url)[:2000])
        if volume is not None:
            assignments.append("volume = ?")
            values.append(str(volume)[:100])
        if issue is not None:
            assignments.append("issue = ?")
            values.append(str(issue)[:100])
        if pages is not None:
            assignments.append("pages = ?")
            values.append(str(pages)[:100])
        if abstract is not None:
            assignments.append("abstract = ?")
            values.append(str(abstract)[:10000])
        if not assignments:
            return False

        now = utc_now()
        with self._lock, self._conn:
            cursor = self._conn.execute(
                f"UPDATE documents SET {', '.join(assignments)} WHERE conversation_id = ? AND id = ?",
                (*values, conversation_id, int(document_id)),
            )
            if cursor.rowcount:
                self._conn.execute(
                    "UPDATE conversations SET updated_at = ? WHERE id = ?",
                    (now, conversation_id),
                )
                return True
            return False

    def delete_document(self, conversation_id: str, document_id: int) -> bool:
        now = utc_now()
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "DELETE FROM documents WHERE conversation_id = ? AND id = ?",
                (conversation_id, int(document_id)),
            )
            if cursor.rowcount:
                self._conn.execute(
                    "UPDATE conversations SET updated_at = ? WHERE id = ?",
                    (now, conversation_id),
                )
                return True
            return False

    def save_result(self, conversation_id: str, payload: dict[str, Any]) -> bool:
        """保存分析结果快照，仅更新 results 与会话 updated_at，不触碰文献元数据。"""
        if not isinstance(payload, dict):
            raise ValueError("分析结果格式不正确")
        now = utc_now()
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT id FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if not row:
                return False
            self._conn.execute(
                """INSERT INTO results(conversation_id, payload, updated_at) VALUES (?, ?, ?)
                   ON CONFLICT(conversation_id) DO UPDATE SET
                     payload = excluded.payload, updated_at = excluded.updated_at""",
                (conversation_id, json.dumps(payload, ensure_ascii=False), now),
            )
            self._conn.execute(
                "UPDATE conversations SET updated_at = ? WHERE id = ?",
                (now, conversation_id),
            )
        return True

    # ---------- 读取 ----------
    def list_documents(self, conversation_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """SELECT id, title, source_type, size_label, status, ocr, page_count,
                          authors, year, journal, doi, url, volume, issue, pages, abstract
                   FROM documents WHERE conversation_id = ? ORDER BY position, id""",
                (conversation_id,),
            ).fetchall()
            return [_row_to_document(row) for row in rows]

    def get_document(self, conversation_id: str, document_id: int) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                """SELECT id, title, source_type, size_label, status, ocr, page_count,
                          authors, year, journal, doi, url, volume, issue, pages, abstract
                   FROM documents WHERE conversation_id = ? AND id = ?""",
                (conversation_id, int(document_id)),
            ).fetchone()
            return _row_to_document(row) if row else None

    def count_documents(self, conversation_id: str) -> int:
        with self._lock:
            row = self._conn.execute(
                "SELECT COUNT(*) AS n FROM documents WHERE conversation_id = ?",
                (conversation_id,),
            ).fetchone()
            return int(row["n"]) if row else 0

    def conversation_ids(self) -> list[str]:
        with self._lock:
            rows = self._conn.execute("SELECT id FROM conversations").fetchall()
            return [str(row["id"]) for row in rows]

    def list_conversations(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?", (MAX_CONVERSATIONS,)
            ).fetchall()
            items: list[dict[str, Any]] = []
            for row in rows:
                conv_id = row["id"]
                doc_count = self._conn.execute(
                    "SELECT COUNT(*) AS n FROM documents WHERE conversation_id = ?", (conv_id,)
                ).fetchone()["n"]
                msg_count = self._conn.execute(
                    "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?", (conv_id,)
                ).fetchone()["n"]
                result_row = self._conn.execute(
                    "SELECT payload FROM results WHERE conversation_id = ?", (conv_id,)
                ).fetchone()
                gaps = topics = 0
                tokens = 0
                if result_row:
                    try:
                        payload = json.loads(result_row["payload"])
                        gaps = len(payload.get("gaps") or [])
                        topics = len(payload.get("topics") or [])
                        raw_tokens = payload.get("tokens")
                        if isinstance(raw_tokens, (int, float, str)) and not isinstance(
                            raw_tokens, bool
                        ):
                            tokens = int(raw_tokens)
                        elif isinstance(payload.get("token_usage"), dict):
                            tokens = int(payload["token_usage"].get("total") or 0)
                    except (json.JSONDecodeError, TypeError, ValueError):
                        pass
                items.append(
                    {
                        "id": conv_id,
                        "name": row["name"],
                        "topic": row["topic"],
                        "language": row["language"],
                        "created_at": row["created_at"],
                        "updated_at": row["updated_at"],
                        "document_count": doc_count,
                        "message_count": msg_count,
                        "gap_count": gaps,
                        "topic_count": topics,
                        "tokens": tokens,
                    }
                )
            return items

    def get_conversation(self, conversation_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if not row:
                return None
            docs = [
                _row_to_document(d)
                for d in self._conn.execute(
                    """SELECT title, source_type, size_label, status, ocr, page_count,
                              authors, year, journal, doi, url, volume, issue, pages, abstract
                       FROM documents WHERE conversation_id = ?
                       ORDER BY position, id""",
                    (conversation_id,),
                ).fetchall()
            ]
            messages = [
                dict(m)
                for m in self._conn.execute(
                    "SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id",
                    (conversation_id,),
                ).fetchall()
            ]
            result_row = self._conn.execute(
                "SELECT payload, updated_at FROM results WHERE conversation_id = ?", (conversation_id,)
            ).fetchone()
            results = None
            if result_row:
                try:
                    results = json.loads(result_row["payload"])
                except json.JSONDecodeError:
                    results = None
            return {
                "id": row["id"],
                "name": row["name"],
                "topic": row["topic"],
                "language": row["language"],
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
                "documents": docs,
                "messages": messages,
                "results": results,
            }

    def get_result(self, conversation_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT payload FROM results WHERE conversation_id = ?",
                (conversation_id,),
            ).fetchone()
            if not row:
                return None
            try:
                payload = json.loads(row["payload"])
            except json.JSONDecodeError:
                return None
            return payload if isinstance(payload, dict) else None

    # ---------- 清理 ----------
    def delete_conversation(self, conversation_id: str) -> None:
        with self._lock, self._conn:
            for table in ("messages", "documents", "results"):
                self._conn.execute(f"DELETE FROM {table} WHERE conversation_id = ?", (conversation_id,))
            self._conn.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))

    def clear_all(self) -> None:
        with self._lock, self._conn:
            for table in ("messages", "documents", "results", "conversations"):
                self._conn.execute(f"DELETE FROM {table}")

    def trim(self) -> None:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS)).isoformat()
        with self._lock, self._conn:
            self._conn.execute("DELETE FROM conversations WHERE updated_at < ?", (cutoff,))
            self._conn.execute(
                """DELETE FROM conversations WHERE id NOT IN (
                       SELECT id FROM conversations ORDER BY updated_at DESC LIMIT ?
                   )""",
                (MAX_CONVERSATIONS,),
            )
            # 级联清理孤立的子表记录
            for table in ("messages", "documents", "results"):
                self._conn.execute(
                    f"DELETE FROM {table} WHERE conversation_id NOT IN (SELECT id FROM conversations)"
                )

    def is_empty(self) -> bool:
        with self._lock:
            row = self._conn.execute("SELECT COUNT(*) AS n FROM conversations").fetchone()
            return bool(row and row["n"] == 0)

    # ---------- 快照（用于 HF Dataset 外部持久化） ----------
    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            ids = [
                r["id"]
                for r in self._conn.execute(
                    "SELECT id FROM conversations ORDER BY updated_at DESC LIMIT ?", (MAX_CONVERSATIONS,)
                ).fetchall()
            ]
            return {
                "version": 1,
                "exported_at": utc_now(),
                "conversations": [self.get_conversation(cid) for cid in ids],
            }

    def restore(self, data: dict[str, Any]) -> int:
        conversations = data.get("conversations") if isinstance(data, dict) else None
        if not isinstance(conversations, list):
            return 0
        count = 0
        with self._lock, self._conn:
            for conv in conversations:
                if not isinstance(conv, dict) or not conv.get("id"):
                    continue
                conv_id = str(conv["id"])
                self._conn.execute(
                    """INSERT INTO conversations(id, name, topic, language, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?)
                       ON CONFLICT(id) DO UPDATE SET name=excluded.name, topic=excluded.topic,
                         language=excluded.language, updated_at=excluded.updated_at""",
                    (
                        conv_id,
                        str(conv.get("name") or "未命名会话"),
                        str(conv.get("topic") or ""),
                        str(conv.get("language") or "zh"),
                        str(conv.get("created_at") or utc_now()),
                        str(conv.get("updated_at") or utc_now()),
                    ),
                )
                self._conn.execute("DELETE FROM messages WHERE conversation_id = ?", (conv_id,))
                self._conn.execute("DELETE FROM documents WHERE conversation_id = ?", (conv_id,))
                self._conn.execute("DELETE FROM results WHERE conversation_id = ?", (conv_id,))
                for i, msg in enumerate((conv.get("messages") or [])[-MAX_MESSAGES_PER_CONVERSATION:]):
                    if not isinstance(msg, dict):
                        continue
                    self._conn.execute(
                        "INSERT INTO messages(conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)",
                        (
                            conv_id,
                            str(msg.get("role") or "ai"),
                            str(msg.get("content") or "")[:20000],
                            str(msg.get("created_at") or utc_now()),
                        ),
                    )
                for i, doc in enumerate(conv.get("documents") or []):
                    if not isinstance(doc, dict):
                        continue
                    self._conn.execute(
                        """INSERT INTO documents(
                               conversation_id, title, source_type, size_label, status, ocr,
                               page_count, position, authors, year, journal, doi, url,
                               volume, issue, pages, abstract
                           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            conv_id,
                            str(doc.get("title") or "")[:500],
                            str(doc.get("source_type") or ""),
                            str(doc.get("size_label") or ""),
                            str(doc.get("status") or ""),
                            1 if doc.get("ocr") else 0,
                            int(doc.get("page_count") or 0),
                            i,
                            dump_authors(doc.get("authors")),
                            normalize_year(doc.get("year")),
                            str(doc.get("journal") or "")[:300],
                            str(doc.get("doi") or "")[:500],
                            str(doc.get("url") or "")[:2000],
                            str(doc.get("volume") or "")[:100],
                            str(doc.get("issue") or "")[:100],
                            str(doc.get("pages") or "")[:100],
                            str(doc.get("abstract") or "")[:10000],
                        ),
                    )
                results = conv.get("results")
                if isinstance(results, dict):
                    self._conn.execute(
                        "INSERT INTO results(conversation_id, payload, updated_at) VALUES (?, ?, ?)",
                        (conv_id, json.dumps(results, ensure_ascii=False), utc_now()),
                    )
                count += 1
        self.trim()
        return count
