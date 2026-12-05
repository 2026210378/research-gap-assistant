from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import fitz

from .ocr import OCRClient, get_ocr_client

OCR_TEXT_THRESHOLD = 20
OCR_DPI = 200
MAX_PDF_PAGES = 200
PARSE_MAX_ATTEMPTS = 3
OCR_MAX_ATTEMPTS = PARSE_MAX_ATTEMPTS
OCR_RETRY_BACKOFF_SECONDS = (0.5, 1.0)
PAGE_SEPARATOR = "\n\n"


class DocumentParseError(Exception):
    """PDF 解析失败；message 面向用户，不包含本地路径或密钥。"""

    def __init__(self, message: str, *, retryable: bool = False, attempts: int = 1) -> None:
        super().__init__(message)
        self.retryable = retryable
        self.attempts = max(1, int(attempts))


class DocumentParser:
    """PyMuPDF 逐页解析，低文本页走百度 OCR，并记录页码与字符偏移。"""

    def __init__(
        self,
        ocr_client: OCRClient | None = None,
        *,
        ocr_text_threshold: int = OCR_TEXT_THRESHOLD,
        ocr_dpi: int = OCR_DPI,
        max_pages: int = MAX_PDF_PAGES,
        parse_max_attempts: int = PARSE_MAX_ATTEMPTS,
        ocr_max_attempts: int | None = None,
        ocr_retry_backoff: tuple[float, ...] = OCR_RETRY_BACKOFF_SECONDS,
    ) -> None:
        self._ocr_client = ocr_client
        self._ocr_text_threshold = ocr_text_threshold
        self._ocr_dpi = ocr_dpi
        self._max_pages = max_pages
        chosen_attempts = parse_max_attempts if ocr_max_attempts is None else ocr_max_attempts
        self._max_attempts = max(1, int(chosen_attempts))
        self._ocr_retry_backoff = ocr_retry_backoff

    def _resolve_ocr_client(self) -> OCRClient:
        if self._ocr_client is None:
            self._ocr_client = get_ocr_client()
        return self._ocr_client

    def _sleep_before_retry(self, attempt: int) -> None:
        if self._ocr_retry_backoff:
            backoff_index = min(attempt - 1, len(self._ocr_retry_backoff) - 1)
            time.sleep(max(0.0, self._ocr_retry_backoff[backoff_index]))

    @staticmethod
    def _is_retryable_io_error(exc: Exception) -> bool:
        """仅 I/O/临时错误重试；PDF 损坏/加密/参数类异常不重试。"""
        return isinstance(exc, OSError)

    def parse(
        self,
        source: bytes | bytearray | str | Path,
        *,
        title_hint: str = "",
    ) -> dict[str, Any]:
        """解析 PDF。

        pages[].char_start/char_end 为在整个文档文本中的字符偏移
        （页与页之间以两个换行连接，Python 字符串下标，左闭右开）。
        """
        max_attempts = 1
        doc = None
        open_attempt = 0
        while open_attempt < self._max_attempts:
            open_attempt += 1
            max_attempts = max(max_attempts, open_attempt)
            try:
                if isinstance(source, (bytes, bytearray)):
                    doc = fitz.open(stream=bytes(source), filetype="pdf")
                else:
                    doc = fitz.open(filename=str(source), filetype="pdf")
                break
            except Exception as exc:
                retryable = self._is_retryable_io_error(exc)
                if not retryable or open_attempt >= self._max_attempts:
                    if retryable:
                        raise DocumentParseError(
                            f"PDF 读取失败（尝试 {open_attempt} 次），请稍后重试",
                            retryable=True,
                            attempts=open_attempt,
                        ) from exc
                    raise DocumentParseError(
                        "PDF 已损坏或无法读取，请确认文件完整",
                        attempts=open_attempt,
                    ) from exc
                self._sleep_before_retry(open_attempt)

        if doc is None:
            raise DocumentParseError("PDF 读取失败，请稍后重试", attempts=max_attempts)

        with doc:
            if doc.needs_pass or doc.is_encrypted:
                raise DocumentParseError("PDF 已加密，请先解除密码或加密后重新上传")

            page_count = int(doc.page_count)
            if page_count <= 0:
                raise DocumentParseError("PDF 没有可解析的页面")
            if page_count > self._max_pages:
                raise DocumentParseError(f"PDF 超过 {self._max_pages} 页上限")

            raw_metadata = doc.metadata or {}
            metadata = {
                str(key): str(value)
                for key, value in raw_metadata.items()
                if value is not None and str(value).strip()
            }

            pages: list[dict[str, Any]] = []
            used_ocr = False
            offset = 0

            for page_index in range(page_count):
                page_no = page_index + 1
                page = None
                native_text = ""
                read_attempt = 0
                while read_attempt < self._max_attempts:
                    read_attempt += 1
                    max_attempts = max(max_attempts, read_attempt)
                    try:
                        page = doc.load_page(page_index)
                        native_text = page.get_text("text") or ""
                        break
                    except Exception as exc:
                        retryable = self._is_retryable_io_error(exc)
                        if not retryable or read_attempt >= self._max_attempts:
                            if retryable:
                                raise DocumentParseError(
                                    (
                                        f"第 {page_no} 页读取失败（尝试 {read_attempt} 次），"
                                        "请稍后重试"
                                    ),
                                    retryable=True,
                                    attempts=read_attempt,
                                ) from exc
                            raise DocumentParseError(
                                f"第 {page_no} 页读取失败，PDF 可能已损坏",
                                attempts=read_attempt,
                            ) from exc
                        self._sleep_before_retry(read_attempt)

                if page is None:
                    raise DocumentParseError(
                        f"第 {page_no} 页读取失败，PDF 可能已损坏",
                        attempts=max_attempts,
                    )

                page_ocr = False
                page_text = native_text

                if len(native_text.strip()) < self._ocr_text_threshold:
                    ocr_client = self._resolve_ocr_client()
                    if not ocr_client.configured:
                        raise DocumentParseError(
                            f"第 {page_no} 页文本不足，需要 OCR，但百度 OCR 未配置"
                        )
                    try:
                        pixmap = page.get_pixmap(
                            matrix=fitz.Matrix(self._ocr_dpi / 72, self._ocr_dpi / 72),
                            alpha=False,
                        )
                        image_bytes = pixmap.tobytes("png")
                    except Exception as exc:
                        raise DocumentParseError(
                            f"第 {page_no} 页渲染为图片失败，无法进行 OCR"
                        ) from exc

                    ocr_result = None
                    page_attempt = 0
                    while page_attempt < self._max_attempts:
                        page_attempt += 1
                        max_attempts = max(max_attempts, page_attempt)
                        ocr_result = ocr_client.recognize(image_bytes)
                        if ocr_result.ok:
                            break
                        if not ocr_result.retryable or page_attempt >= self._max_attempts:
                            raise DocumentParseError(
                                (
                                    f"第 {page_no} 页 OCR 失败（尝试 {page_attempt} 次）："
                                    f"{ocr_result.error}"
                                ),
                                retryable=ocr_result.retryable,
                                attempts=page_attempt,
                            )
                        self._sleep_before_retry(page_attempt)

                    if ocr_result is None:
                        raise DocumentParseError(f"第 {page_no} 页 OCR 未返回结果")

                    ocr_text = ocr_result.text.strip()
                    if ocr_text:
                        page_text = ocr_text
                        page_ocr = True
                        used_ocr = True
                    # OCR 没有识别出文字时保留该页原有文本（若有），不伪造内容。

                pages.append(
                    {
                        "page_no": page_no,
                        "text": page_text,
                        "ocr": page_ocr,
                        "char_start": offset,
                        "char_end": offset + len(page_text),
                    }
                )
                offset += len(page_text) + len(PAGE_SEPARATOR)

        if not any(str(page["text"]).strip() for page in pages):
            raise DocumentParseError(
                "未能从 PDF 提取任何文本；若为扫描件，请检查 OCR 配置或改用粘贴文本",
                attempts=max_attempts,
            )

        title = self._derive_title(title_hint, metadata, pages)
        return {
            "title": title,
            "page_count": page_count,
            "pages": pages,
            "used_ocr": used_ocr,
            "metadata": metadata,
            "attempts": max_attempts,
        }

    @staticmethod
    def _derive_title(
        title_hint: str,
        metadata: dict[str, str],
        pages: list[dict[str, Any]],
    ) -> str:
        hint = " ".join(title_hint.split()).strip()
        if hint:
            return hint[:300]
        meta_title = " ".join(str(metadata.get("title") or "").split()).strip()
        if meta_title:
            return meta_title[:300]
        for line in str(pages[0]["text"]).splitlines():
            candidate = " ".join(line.split()).strip()
            if len(candidate) >= 2:
                return candidate[:200]
        return "未命名文献"


def parse_pdf(
    source: bytes | bytearray | str | Path,
    *,
    title_hint: str = "",
    ocr_client: OCRClient | None = None,
) -> dict[str, Any]:
    """便捷入口；测试可注入 OCR 客户端。"""
    return DocumentParser(ocr_client=ocr_client).parse(source, title_hint=title_hint)
