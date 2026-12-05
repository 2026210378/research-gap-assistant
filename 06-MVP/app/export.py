from __future__ import annotations

import os
import re
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

from .citations import gbt_citation, apa_citation


class ExportError(RuntimeError):
    """导出生成失败；message 可展示，不含路径或密钥。"""


def _safe_filename_part(value: str) -> str:
    text = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", str(value or ""))
    text = re.sub(r"\s+", " ", text).strip(" ._")
    return text[:80] or "文献缺口分析"


def _language_name(value: str) -> str:
    return "English" if str(value).lower().startswith("en") else "简体中文"


def _format_time(value: str | None) -> str:
    if not value:
        return datetime.now().strftime("%Y-%m-%d %H:%M")
    try:
        return datetime.fromisoformat(str(value)).astimezone().strftime("%Y-%m-%d %H:%M")
    except (ValueError, TypeError):
        return str(value)


def _build_sections(
    conversation: dict[str, Any],
    result: dict[str, Any],
    documents: list[dict[str, Any]],
    generated_at: str,
) -> tuple[str, list[dict[str, Any]]]:
    name = str(conversation.get("name") or "文献缺口分析")
    title = f"{name} · 分析结果导出"
    project_lines = [
        f"研究主题：{conversation.get('topic') or '—'}",
        f"输出语言：{_language_name(str(conversation.get('language') or 'zh'))}",
        f"文献数量：{len(documents)} 篇",
        f"生成时间：{generated_at}",
        f"Token：{int(result.get('tokens') or 0)}",
        "说明：PDF 原文、解析全文、页文本不包含在导出中；对话记忆另行保存。",
    ]
    sections: list[dict[str, Any]] = [{"heading": "项目信息", "lines": project_lines}]

    literature_lines: list[str] = []
    for index, document in enumerate(documents, start=1):
        literature_lines.append(f"{index}. {document.get('title') or '无题'}")
        literature_lines.append(f"   GB/T 7714-2015：{gbt_citation(document)}")
        literature_lines.append(f"   APA 7th：{apa_citation(document)}")
    sections.append({"heading": "文献与引用", "lines": literature_lines or ["暂无文献。"]})

    gap_lines: list[str] = []
    for gap in result.get("gaps") or []:
        if not isinstance(gap, dict):
            continue
        gap_lines.append(
            f"{gap.get('id')} · {gap.get('type_label') or gap.get('type')}："
            f"{gap.get('description') or gap.get('desc') or ''}"
        )
        evidence_ids = gap.get("evidence_ids") or gap.get("refs") or []
        if evidence_ids:
            gap_lines.append(f"   证据：{'、'.join(str(item) for item in evidence_ids)}")
    sections.append({"heading": "研究缺口", "lines": gap_lines or ["本次未发现缺口。"]})

    topic_lines: list[str] = []
    for topic in sorted(
        (item for item in result.get("topics") or [] if isinstance(item, dict)),
        key=lambda item: int(item.get("rank") or 999),
    ):
        topic_lines.append(
            f"{topic.get('id')} · 第 {topic.get('rank')} 名 · {topic.get('title') or ''}"
        )
        topic_lines.append(
            f"   研究问题：{topic.get('research_question') or topic.get('q') or ''}"
        )
        topic_lines.append(f"   切入点：{topic.get('entry_point') or topic.get('entry') or ''}")
        topic_lines.append(f"   依据：{'、'.join(str(x) for x in topic.get('refs') or [])}")
        feasibility = topic.get("feasibility") or {}
        topic_lines.append(
            "   可行性："
            f"数据可得性={feasibility.get('data_availability', '')}；"
            f"方法成熟度={feasibility.get('method_maturity', '')}；"
            f"工作量={feasibility.get('workload', '')}"
        )
        design = topic.get("design") or {}
        topic_lines.append(
            f"   研究设计：方法={design.get('method', '')}；"
            f"数据来源={design.get('data_source') or design.get('data', '')}；"
            f"创新点={design.get('innovation', '')}"
        )
        metrics = topic.get("metrics") or {}
        topic_lines.append(
            "   评分："
            f"证据={metrics.get('evidence', '')}；"
            f"可行性={metrics.get('feasibility', '')}；"
            f"创新={metrics.get('novelty', '')}；"
            f"工作量可控={metrics.get('effort', '')}；"
            f"综合={topic.get('score', metrics.get('overall', ''))}"
        )
        reasons = topic.get("reasons") or [topic.get("reason") or ""]
        topic_lines.append(
            "   理由：" + "；".join(str(item) for item in reasons if str(item).strip())
        )
    sections.append({"heading": "选题与研究设计", "lines": topic_lines or ["暂无选题。"]})

    evidence_lines: list[str] = []
    for item in result.get("evidence") or []:
        if not isinstance(item, dict):
            continue
        location = (
            f"第 {item.get('page_no')} 页"
            if int(item.get("page_no") or 0) > 0
            else f"第 {item.get('para_no') or '—'} 段"
        )
        mark = "（OCR 来源）" if item.get("ocr") else ""
        evidence_lines.append(
            f"{item.get('id')} · {item.get('document_title') or ''} {location}{mark} · "
            f"{'已定位' if item.get('status') == 'located' else '需人工核对'}："
            f"“{item.get('quote') or ''}”"
        )
    sections.append({"heading": "证据", "lines": evidence_lines or ["暂无证据。"]})

    plagiarism_lines: list[str] = []
    plagiarism = result.get("plagiarism")
    if isinstance(plagiarism, list):
        for pair in plagiarism:
            if not isinstance(pair, dict):
                continue
            plagiarism_lines.append(
                f"{pair.get('a_title') or pair.get('a')} ↔ "
                f"{pair.get('b_title') or pair.get('b')}：{pair.get('score')}%"
                f"{'（高相似）' if pair.get('high_similarity') else ''}"
            )
        if not plagiarism_lines:
            plagiarism_lines = ["本次未发现相似对。"]
    else:
        plagiarism_lines = ["本次未运行批内查重。"]
    sections.append({"heading": "查重摘要", "lines": plagiarism_lines})

    partition_lines: list[str] = []
    matches = result.get("partition_matches")
    if isinstance(matches, list) and matches:
        for item in matches:
            if not isinstance(item, dict):
                continue
            if item.get("status") == "matched":
                partition_lines.append(
                    f"{item.get('title') or item.get('document_id')}："
                    f"{item.get('partition')}（{item.get('year') or '—'}，"
                    f"来源行 {item.get('source_row')}，{item.get('match_by')}）"
                )
            else:
                partition_lines.append(
                    f"{item.get('title') or item.get('document_id')}：未匹配"
                )
    else:
        partition_lines = ["未配置分区数据。"]
    sections.append({"heading": "期刊分区", "lines": partition_lines})

    usage = result.get("token_usage") if isinstance(result.get("token_usage"), dict) else {}
    token_lines = [
        f"总 Token：{int(result.get('tokens') or 0)}",
        f"输入 Token：{int(usage.get('input') or 0)}",
        f"输出 Token：{int(usage.get('output') or 0)}",
        f"模型调用次数：{len(usage.get('calls') or [])}",
        f"模型：{'、'.join(str(item) for item in result.get('models') or []) or '—'}",
    ]
    sections.append({"heading": "Token 用量", "lines": token_lines})
    return title, sections


def _markdown_content(title: str, sections: list[dict[str, Any]]) -> str:
    lines = [f"# {title}", ""]
    for section in sections:
        lines.append(f"## {section['heading']}")
        lines.extend(str(line) for line in section["lines"])
        lines.append("")
    return "\n".join(lines).strip() + "\n"


def _register_pdf_font() -> str:
    from reportlab.pdfbase import pdfmetrics

    candidates: list[tuple[str, str | None]] = [
        (r"C:\Windows\Fonts\msyh.ttc", "0"),
        (r"C:\Windows\Fonts\simsun.ttc", "0"),
        (r"C:\Windows\Fonts\simhei.ttf", None),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "0"),
        ("/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc", "0"),
        ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", "0"),
    ]
    for filename, subfont in candidates:
        if not Path(filename).is_file():
            continue
        try:
            from reportlab.pdfbase.ttfonts import TTFont

            kwargs = {"subfontIndex": int(subfont)} if subfont is not None else {}
            pdfmetrics.registerFont(TTFont("GapMinerCJK", filename, **kwargs))
            return "GapMinerCJK"
        except Exception:
            continue
    try:
        from reportlab.pdfbase.cidfonts import UnicodeCIDFont

        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        return "STSong-Light"
    except Exception as exc:
        raise ExportError("PDF 中文字体不可用，请检查部署环境字体") from exc


def _write_pdf(path: Path, title: str, sections: list[dict[str, Any]]) -> None:
    try:
        from reportlab.lib.enums import TA_LEFT
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import ParagraphStyle
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer
        from reportlab.lib.units import mm
    except Exception as exc:
        raise ExportError("PDF 导出组件不可用") from exc

    font_name = _register_pdf_font()
    body_style = ParagraphStyle(
        "GapMinerBody",
        fontName=font_name,
        fontSize=9,
        leading=14,
        wordWrap="CJK",
        alignment=TA_LEFT,
        spaceAfter=2,
    )
    heading_style = ParagraphStyle(
        "GapMinerHeading",
        parent=body_style,
        fontSize=13,
        leading=18,
        spaceBefore=8,
        spaceAfter=4,
    )
    title_style = ParagraphStyle(
        "GapMinerTitle",
        parent=body_style,
        fontSize=18,
        leading=24,
        spaceAfter=10,
    )
    story = [Paragraph(escape(title), title_style), Spacer(1, 4 * mm)]
    for section in sections:
        story.append(Paragraph(escape(section["heading"]), heading_style))
        for line in section["lines"]:
            text = escape(str(line)).replace("\n", "<br/>")
            story.append(Paragraph(text or "&nbsp;", body_style))
        story.append(Spacer(1, 2 * mm))
    document = SimpleDocTemplate(
        str(path),
        pagesize=A4,
        leftMargin=18 * mm,
        rightMargin=18 * mm,
        topMargin=16 * mm,
        bottomMargin=16 * mm,
        title=title,
    )
    document.build(story)


def _write_docx(path: Path, title: str, sections: list[dict[str, Any]]) -> None:
    try:
        from docx import Document
        from docx.oxml.ns import qn
    except Exception as exc:
        raise ExportError("Word 导出组件不可用") from exc
    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "Microsoft YaHei"
    rpr = normal.element.get_or_add_rPr()
    rfonts = rpr.rFonts
    if rfonts is None:
        rfonts = rpr.get_or_add_rFonts()
    rfonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    document.add_heading(title, level=0)
    for section in sections:
        document.add_heading(section["heading"], level=1)
        for line in section["lines"]:
            document.add_paragraph(str(line))
    document.save(str(path))


def build_export(
    conversation: dict[str, Any],
    result: dict[str, Any],
    documents: list[dict[str, Any]],
    export_format: str,
    generated_at: str,
) -> tuple[Path, str, str]:
    title, sections = _build_sections(
        conversation, result, documents, generated_at
    )
    timestamp = datetime.now().strftime("%Y%m%d_%H%M")
    extension = {"md": "md", "pdf": "pdf", "docx": "docx"}[export_format]
    filename = f"{_safe_filename_part(str(conversation.get('name') or '文献缺口分析'))}_{timestamp}.{extension}"
    if export_format == "md":
        content = _markdown_content(title, sections).encode("utf-8")
        media_type = "text/markdown; charset=utf-8"
    else:
        content = b""

    handle = tempfile.NamedTemporaryFile(
        suffix=f".{extension}", delete=False, dir=tempfile.gettempdir()
    )
    path = Path(handle.name)
    handle.close()
    try:
        if export_format == "md":
            path.write_bytes(content)
            media_type = "text/markdown; charset=utf-8"
        elif export_format == "pdf":
            _write_pdf(path, title, sections)
            media_type = "application/pdf"
        else:
            _write_docx(path, title, sections)
            media_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        return path, filename, media_type
    except Exception:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
