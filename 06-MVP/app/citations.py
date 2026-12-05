from __future__ import annotations

import re
from typing import Any


def _clean(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _is_cjk(value: str) -> bool:
    return bool(re.search(r"[㐀-鿿]", value))


def _is_latin(value: str) -> bool:
    return bool(re.search(r"[A-Za-z]", value)) and not _is_cjk(value)


def _initials(parts: list[str]) -> str:
    result = []
    for part in parts:
        letters = [character for character in part if character.isalpha()]
        if letters:
            result.append(letters[0].upper() + ".")
    return " ".join(result)


def _gbt_author(name: str) -> str:
    name = _clean(name)
    if not name:
        return ""
    if _is_latin(name) and " " in name:
        parts = name.split()
        family = parts[-1].upper()
        initials = "".join(part[0].upper() for part in parts[:-1] if part)
        return f"{family} {initials}".strip()
    return name


def _apa_author(name: str) -> str:
    name = _clean(name)
    if not name:
        return ""
    if "," in name:
        family, given = [part.strip() for part in name.split(",", 1)]
        initial = _initials(given.split())
        return f"{family}, {initial}".strip().rstrip(",")
    if _is_latin(name) and " " in name:
        parts = name.split()
        family = parts[-1]
        initial = _initials(parts[:-1])
        return f"{family}, {initial}".strip().rstrip(",")
    return name.rstrip(".") + "."


def _gbt_authors(authors: list[str]) -> str:
    formatted = [_gbt_author(author) for author in authors]
    formatted = [author for author in formatted if author]
    if not formatted:
        return "佚名"
    if len(formatted) > 3:
        marker = "等" if any(_is_cjk(author) for author in formatted) else "et al."
        return ", ".join(formatted[:3]) + f", {marker}"
    return ", ".join(formatted)


def _apa_authors(authors: list[str]) -> str:
    formatted = [_apa_author(author) for author in authors]
    formatted = [author for author in formatted if author]
    if not formatted:
        return "Anon."
    if len(formatted) == 1:
        return formatted[0]
    if len(formatted) == 2:
        return f"{formatted[0]}, & {formatted[1]}"
    return ", ".join(formatted[:-1]) + f", & {formatted[-1]}"


def _doi_link(doi: str) -> str:
    doi = _clean(doi)
    if not doi:
        return ""
    if doi.lower().startswith("http://") or doi.lower().startswith("https://"):
        return doi
    return f"https://doi.org/{doi}"


def _trailing(value: str) -> str:
    return value.strip().rstrip(".") + "."


def gbt_citation(document: dict[str, Any]) -> str:
    authors = _gbt_authors(list(document.get("authors") or []))
    title = _clean(document.get("title")) or "无题"
    journal = _clean(document.get("journal"))
    year = _clean(document.get("year"))
    volume = _clean(document.get("volume"))
    issue = _clean(document.get("issue"))
    pages = _clean(document.get("pages"))
    doi = _clean(document.get("doi"))
    url = _clean(document.get("url"))

    if journal:
        doc_type = "[J]"
    elif url:
        doc_type = "[EB/OL]"
    else:
        doc_type = "[Z]"
    publication = journal or ""
    if year:
        publication = f"{publication}, {year}" if publication else year
    volume_part = volume
    if issue:
        volume_part = f"{volume_part}({issue})" if volume_part else f"({issue})"
    if volume_part:
        publication = f"{publication}, {volume_part}" if publication else volume_part
    if pages:
        publication = f"{publication}: {pages}" if publication else pages
    citation = f"{authors}. {title}{doc_type}."
    if publication:
        citation += f" {publication}."
    if doi:
        citation += f" DOI: {doi}."
    elif url:
        citation += f" {url}."
    return _trailing(citation)


def apa_citation(document: dict[str, Any]) -> str:
    authors = _apa_authors(list(document.get("authors") or []))
    year = _clean(document.get("year")) or "n.d."
    title = _clean(document.get("title")) or "Untitled"
    journal = _clean(document.get("journal"))
    volume = _clean(document.get("volume"))
    issue = _clean(document.get("issue"))
    pages = _clean(document.get("pages"))
    doi_link = _doi_link(_clean(document.get("doi")))
    url = _clean(document.get("url"))

    citation = f"{authors} ({year}). {title}."
    source = journal
    if volume:
        source = f"{source}, {volume}" if source else volume
    if issue:
        source = f"{source}({issue})" if source else f"({issue})"
    if pages:
        source = f"{source}, {pages}" if source else pages
    if source:
        citation += f" {source}."
    if doi_link:
        citation += f" {doi_link}."
    elif url:
        citation += f" {url}."
    return _trailing(citation)


def build_citations(
    documents: list[dict[str, Any]], citation_format: str
) -> dict[str, Any]:
    formatter = gbt_citation if citation_format == "gbt" else apa_citation
    items = []
    for document in documents:
        items.append(
            {
                "document_id": int(document["id"]),
                "title": str(document.get("title") or ""),
                "citation": formatter(document),
            }
        )
    return {"format": citation_format, "items": items}
