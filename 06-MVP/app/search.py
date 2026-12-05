from __future__ import annotations

import html
import ipaddress
import logging
import re
import socket
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote, urljoin, urlparse

import httpcore
import httpx

logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

SEARCH_TIMEOUT = 10.0
DOWNLOAD_TIMEOUT = 20.0
MAX_SEARCH_LIMIT = 50
DEFAULT_SEARCH_LIMIT = 20
MAX_DOWNLOAD_REDIRECTS = 3
USER_AGENT = "gap-miner-demo/0.3.0"
_DOWNLOAD_TIMEOUTS = {
    "connect": DOWNLOAD_TIMEOUT,
    "read": DOWNLOAD_TIMEOUT,
    "write": DOWNLOAD_TIMEOUT,
    "pool": DOWNLOAD_TIMEOUT,
}
_NUMERIC_HOST_RE = re.compile(
    r"^(?:(?:0[xX][0-9a-fA-F]+)|(?:[0-9]+))"
    r"(?:\.(?:(?:0[xX][0-9a-fA-F]+)|(?:[0-9]+)))*$"
)
_CGNAT_V4 = ipaddress.ip_network("100.64.0.0/10")

OPENALEX_URL = "https://api.openalex.org/works"
CROSSREF_URL = "https://api.crossref.org/works"
SEMANTIC_SCHOLAR_URL = "https://api.semanticscholar.org/graph/v1/paper"
ARXIV_URL = "https://export.arxiv.org/api/query"
PUBMED_ESEARCH_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"
PUBMED_EFETCH_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi"

SOURCE_NAMES = ("OpenAlex", "Crossref", "Semantic Scholar", "arXiv", "PubMed")
SEMANTIC_FIELDS = "title,authors,year,venue,journal,abstract,externalIds,url,openAccessPdf"


class SourceError(RuntimeError):
    """单个检索源失败；message 可安全返回给前端。"""


class DownloadError(RuntimeError):
    """OA PDF 下载/校验失败；message 可安全返回给前端。"""


@dataclass
class SearchResult:
    title: str
    authors: list[str]
    year: int | None
    journal: str
    abstract: str
    doi: str
    url: str
    oa_pdf_url: str
    source: str
    retrieved_at: str
    volume: str = ""
    issue: str = ""
    pages: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {
            "title": self.title,
            "authors": self.authors,
            "year": self.year,
            "journal": self.journal,
            "abstract": self.abstract,
            "doi": self.doi,
            "url": self.url,
            "oa_pdf_url": self.oa_pdf_url,
            "source": self.source,
            "retrieved_at": self.retrieved_at,
            "volume": self.volume,
            "issue": self.issue,
            "pages": self.pages,
        }


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalize_doi(value: str | None) -> str:
    if not value:
        return ""
    text = html.unescape(str(value)).strip()
    text = re.sub(r"^doi\s*:\s*", "", text, flags=re.IGNORECASE)
    match = re.search(r"10\.\d{4,9}/[^\s<>\"']+", text, flags=re.IGNORECASE)
    if not match:
        return ""
    return match.group(0).rstrip(".,;:)]}").strip()


def detect_query_kind(query: str, requested: str = "keyword") -> str:
    if normalize_doi(query):
        return "doi"
    if requested in {"keyword", "doi", "title"}:
        return requested
    return "keyword"


def _clean_text(value: Any, *, limit: int = 20000) -> str:
    text = html.unescape(str(value or ""))
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit]


def _year_from(value: Any) -> int | None:
    match = re.search(r"(?:19|20)\d{2}", str(value or ""))
    if not match:
        return None
    try:
        year = int(match.group(0))
    except ValueError:
        return None
    return year if 1800 <= year <= 2100 else None


def _first_text(value: Any) -> str:
    if isinstance(value, list):
        return _clean_text(value[0]) if value else ""
    return _clean_text(value)


def _author_list(values: list[Any]) -> list[str]:
    authors: list[str] = []
    for value in values:
        name = _clean_text(value, limit=200)
        if name:
            authors.append(name)
    return authors


def _openalex_abstract(work: dict[str, Any]) -> str:
    inverted = work.get("abstract_inverted_index")
    if not isinstance(inverted, dict):
        return ""
    positioned: list[tuple[int, str]] = []
    for word, positions in inverted.items():
        if not isinstance(positions, list):
            continue
        for position in positions:
            if isinstance(position, int):
                positioned.append((position, str(word)))
    positioned.sort(key=lambda item: item[0])
    return _clean_text(" ".join(word for _, word in positioned))


def _normalize_title_key(title: str) -> str:
    return re.sub(r"[\W_]+", "", title.casefold())


def _merge_result(existing: SearchResult, candidate: SearchResult) -> None:
    if not existing.title:
        existing.title = candidate.title
    if not existing.authors:
        existing.authors = candidate.authors
    if existing.year is None:
        existing.year = candidate.year
    if not existing.journal:
        existing.journal = candidate.journal
    if not existing.abstract:
        existing.abstract = candidate.abstract
    if not existing.doi:
        existing.doi = candidate.doi
    if not existing.volume:
        existing.volume = candidate.volume
    if not existing.issue:
        existing.issue = candidate.issue
    if not existing.pages:
        existing.pages = candidate.pages
    if not existing.url:
        existing.url = candidate.url
    if not existing.oa_pdf_url:
        existing.oa_pdf_url = candidate.oa_pdf_url


def _http_json(client: httpx.Client, url: str, params: dict[str, Any] | None = None) -> Any:
    try:
        response = client.get(url, params=params)
    except httpx.TimeoutException as exc:
        raise SourceError("请求超时") from exc
    except httpx.HTTPError as exc:
        raise SourceError("网络请求失败") from exc
    if response.status_code == 429:
        raise SourceError("请求频率受限（HTTP 429）")
    if response.status_code >= 400:
        raise SourceError(f"HTTP {response.status_code}")
    try:
        return response.json()
    except ValueError as exc:
        raise SourceError("响应格式异常") from exc


def _http_text(client: httpx.Client, url: str, params: dict[str, Any] | None = None) -> str:
    try:
        response = client.get(url, params=params)
    except httpx.TimeoutException as exc:
        raise SourceError("请求超时") from exc
    except httpx.HTTPError as exc:
        raise SourceError("网络请求失败") from exc
    if response.status_code == 429:
        raise SourceError("请求频率受限（HTTP 429）")
    if response.status_code >= 400:
        raise SourceError(f"HTTP {response.status_code}")
    return str(getattr(response, "text", "") or "")


def _safe_source_error(exc: Exception) -> str:
    if isinstance(exc, SourceError):
        return str(exc)[:200]
    return "检索源异常"


class AcademicSearchService:
    """五个开放学术源聚合检索；逐源隔离失败，不把异常/URL 返回前端。"""

    def __init__(self, client: httpx.Client | None = None, timeout: float = SEARCH_TIMEOUT) -> None:
        self._client = client or httpx.Client(
            timeout=timeout,
            follow_redirects=True,
            headers={"User-Agent": USER_AGENT, "Accept": "application/json, application/atom+xml, application/xml"},
        )

    def search(
        self,
        query: str,
        *,
        kind: str = "keyword",
        limit: int = DEFAULT_SEARCH_LIMIT,
    ) -> dict[str, Any]:
        query = " ".join(str(query).split()).strip()
        if not query:
            raise ValueError("检索词不能为空")
        limit = max(1, min(int(limit), MAX_SEARCH_LIMIT))
        effective_kind = detect_query_kind(query, kind)
        retrieved_at = utc_now_iso()
        per_source_limit = min(50, max(15, limit))

        sources: dict[str, Callable[[str, str, int, str], list[SearchResult]]] = {
            "OpenAlex": self._openalex,
            "Crossref": self._crossref,
            "Semantic Scholar": self._semantic_scholar,
            "arXiv": self._arxiv,
            "PubMed": self._pubmed,
        }
        collected: dict[str, list[SearchResult]] = {}
        sources_errors: dict[str, str] = {}
        with ThreadPoolExecutor(max_workers=len(SOURCE_NAMES)) as executor:
            futures = {
                executor.submit(sources[name], query, effective_kind, per_source_limit, retrieved_at): name
                for name in SOURCE_NAMES
            }
            for future in as_completed(futures):
                name = futures[future]
                try:
                    collected[name] = future.result()
                except Exception as exc:
                    sources_errors[name] = _safe_source_error(exc)

        indexed: dict[str, SearchResult] = {}
        ordered: list[SearchResult] = []
        for name in SOURCE_NAMES:
            for item in collected.get(name, []):
                keys: list[str] = []
                doi = normalize_doi(item.doi)
                if doi:
                    keys.append("doi:" + doi.casefold())
                title_key = _normalize_title_key(item.title)
                if title_key:
                    keys.append("title:" + title_key)
                if not keys:
                    continue
                existing = next((indexed[key] for key in keys if key in indexed), None)
                if existing is not None:
                    _merge_result(existing, item)
                    for key in keys:
                        indexed[key] = existing
                else:
                    ordered.append(item)
                    for key in keys:
                        indexed[key] = item

        items = ordered[:limit]
        return {
            "query": query,
            "kind": effective_kind,
            "items": [item.as_dict() for item in items],
            "total": len(items),
            "sources_errors": sources_errors,
            "retrieved_at": retrieved_at,
        }

    def _openalex(
        self, query: str, kind: str, limit: int, retrieved_at: str
    ) -> list[SearchResult]:
        doi = normalize_doi(query)
        if kind == "doi":
            if not doi:
                return []
            params: dict[str, Any] = {"filter": f"doi:{doi}", "per-page": limit}
        else:
            params = {"search": query, "per-page": limit}
        payload = _http_json(self._client, OPENALEX_URL, params)
        works = payload.get("results") if isinstance(payload, dict) else []
        if not isinstance(works, list):
            raise SourceError("响应格式异常")

        results: list[SearchResult] = []
        for work in works:
            if not isinstance(work, dict):
                continue
            title = _clean_text(work.get("display_name") or work.get("title"))
            if not title:
                continue
            primary = work.get("primary_location") if isinstance(work.get("primary_location"), dict) else {}
            source = primary.get("source") if isinstance(primary.get("source"), dict) else {}
            best_oa = work.get("best_oa_location") if isinstance(work.get("best_oa_location"), dict) else {}
            oa_pdf_url = _clean_text(best_oa.get("pdf_url") or primary.get("pdf_url"), limit=2000)
            if not oa_pdf_url:
                open_access = work.get("open_access") if isinstance(work.get("open_access"), dict) else {}
                candidate = _clean_text(open_access.get("oa_url"), limit=2000)
                if candidate and urlparse(candidate).path.lower().endswith(".pdf"):
                    oa_pdf_url = candidate
            authors = []
            for authorship in work.get("authorships") or []:
                if not isinstance(authorship, dict):
                    continue
                author = authorship.get("author") if isinstance(authorship.get("author"), dict) else {}
                authors.append(author.get("display_name"))
            doi_value = normalize_doi(work.get("doi"))
            url = (
                _clean_text(primary.get("landing_page_url"), limit=2000)
                or (f"https://doi.org/{doi_value}" if doi_value else "")
                or _clean_text(work.get("id"), limit=2000)
            )
            biblio = work.get("biblio") if isinstance(work.get("biblio"), dict) else {}
            first_page = _clean_text(biblio.get("first_page"), limit=50)
            last_page = _clean_text(biblio.get("last_page"), limit=50)
            page_label = (
                f"{first_page}-{last_page}"
                if first_page and last_page and first_page != last_page
                else first_page
            )
            results.append(
                SearchResult(
                    title=title[:500],
                    authors=_author_list(authors),
                    year=_year_from(work.get("publication_year")),
                    journal=_clean_text(source.get("display_name"), limit=300),
                    abstract=_openalex_abstract(work),
                    doi=doi_value,
                    url=url,
                    oa_pdf_url=oa_pdf_url,
                    source="OpenAlex",
                    retrieved_at=retrieved_at,
                    volume=_clean_text(biblio.get("volume"), limit=100),
                    issue=_clean_text(biblio.get("issue"), limit=100),
                    pages=page_label,
                )
            )
            if len(results) >= limit:
                break
        return results

    def _crossref(
        self, query: str, kind: str, limit: int, retrieved_at: str
    ) -> list[SearchResult]:
        if kind == "doi":
            doi = normalize_doi(query)
            if not doi:
                return []
            payload = _http_json(self._client, f"{CROSSREF_URL}/{quote(doi, safe='')}")
            message = payload.get("message") if isinstance(payload, dict) else None
            items = [message] if isinstance(message, dict) else []
        else:
            params = (
                {"query.title": query, "rows": limit}
                if kind == "title"
                else {"query.bibliographic": query, "rows": limit}
            )
            payload = _http_json(self._client, CROSSREF_URL, params)
            message = payload.get("message") if isinstance(payload, dict) else {}
            items = message.get("items") if isinstance(message, dict) else []
        if not isinstance(items, list):
            raise SourceError("响应格式异常")

        results: list[SearchResult] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            title = _first_text(item.get("title"))
            if not title:
                continue
            authors = []
            for author in item.get("author") or []:
                if not isinstance(author, dict):
                    continue
                name = " ".join(
                    part for part in [author.get("given"), author.get("family")] if part
                ).strip()
                authors.append(name or author.get("name"))
            issued = item.get("issued") or item.get("published-print") or item.get("published-online") or {}
            year = None
            if isinstance(issued, dict):
                date_parts = issued.get("date-parts")
                if isinstance(date_parts, list) and date_parts and isinstance(date_parts[0], list) and date_parts[0]:
                    year = _year_from(date_parts[0][0])
            doi_value = normalize_doi(item.get("DOI"))
            url = _clean_text(item.get("URL"), limit=2000) or (
                f"https://doi.org/{doi_value}" if doi_value else ""
            )
            results.append(
                SearchResult(
                    title=title[:500],
                    authors=_author_list(authors),
                    year=year,
                    journal=_first_text(item.get("container-title"))[:300],
                    abstract=_clean_text(item.get("abstract"), limit=20000),
                    doi=doi_value,
                    url=url,
                    oa_pdf_url="",
                    source="Crossref",
                    retrieved_at=retrieved_at,
                    volume=_clean_text(item.get("volume"), limit=100),
                    issue=_clean_text(item.get("issue"), limit=100),
                    pages=_clean_text(item.get("page"), limit=100),
                )
            )
            if len(results) >= limit:
                break
        return results

    def _semantic_scholar(
        self, query: str, kind: str, limit: int, retrieved_at: str
    ) -> list[SearchResult]:
        if kind == "doi":
            doi = normalize_doi(query)
            if not doi:
                return []
            paper_id = "DOI:" + quote(doi, safe="")
            payload = _http_json(
                self._client,
                f"{SEMANTIC_SCHOLAR_URL}/{paper_id}",
                {"fields": SEMANTIC_FIELDS},
            )
            items = [payload] if isinstance(payload, dict) and payload.get("paperId") else []
        else:
            payload = _http_json(
                self._client,
                f"{SEMANTIC_SCHOLAR_URL}/search",
                {"query": query, "limit": limit, "fields": SEMANTIC_FIELDS},
            )
            items = payload.get("data") if isinstance(payload, dict) else []
        if not isinstance(items, list):
            raise SourceError("响应格式异常")

        results: list[SearchResult] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            title = _clean_text(item.get("title"))
            if not title:
                continue
            external_ids = item.get("externalIds") if isinstance(item.get("externalIds"), dict) else {}
            oa = item.get("openAccessPdf") if isinstance(item.get("openAccessPdf"), dict) else {}
            journal_info = item.get("journal") if isinstance(item.get("journal"), dict) else {}
            results.append(
                SearchResult(
                    title=title[:500],
                    authors=_author_list(
                        [author.get("name") for author in item.get("authors") or [] if isinstance(author, dict)]
                    ),
                    year=_year_from(item.get("year")),
                    journal=_clean_text(
                        item.get("venue") or journal_info.get("name"), limit=300
                    ),
                    abstract=_clean_text(item.get("abstract"), limit=20000),
                    doi=normalize_doi(external_ids.get("DOI")),
                    url=_clean_text(item.get("url"), limit=2000),
                    oa_pdf_url=_clean_text(oa.get("url"), limit=2000),
                    source="Semantic Scholar",
                    retrieved_at=retrieved_at,
                    volume=_clean_text(journal_info.get("volume"), limit=100),
                    issue=_clean_text(journal_info.get("issue"), limit=100),
                    pages=_clean_text(journal_info.get("pages"), limit=100),
                )
            )
            if len(results) >= limit:
                break
        return results

    def _arxiv(
        self, query: str, kind: str, limit: int, retrieved_at: str
    ) -> list[SearchResult]:
        safe_query = query.replace('"', " ").strip()
        if kind == "doi":
            search_query = f'all:"{safe_query}"'
        elif kind == "title":
            search_query = f'ti:"{safe_query}"'
        else:
            search_query = f"all:{safe_query}"
        xml_text = _http_text(
            self._client,
            ARXIV_URL,
            {
                "search_query": search_query,
                "start": 0,
                "max_results": limit,
                "sortBy": "relevance",
            },
        )
        try:
            root = ET.fromstring(xml_text)
        except ET.ParseError as exc:
            raise SourceError("响应格式异常") from exc

        ns = {
            "a": "http://www.w3.org/2005/Atom",
            "arxiv": "http://arxiv.org/schemas/atom",
        }
        results: list[SearchResult] = []
        for entry in root.findall("a:entry", ns):
            title = _clean_text(entry.findtext("a:title", default="", namespaces=ns))
            if not title:
                continue
            authors = [
                _clean_text(node.findtext("a:name", default="", namespaces=ns))
                for node in entry.findall("a:author", ns)
            ]
            abs_url = _clean_text(entry.findtext("a:id", default="", namespaces=ns), limit=2000)
            pdf_url = ""
            for link in entry.findall("a:link", ns):
                if link.get("title") == "pdf" and link.get("href"):
                    pdf_url = _clean_text(link.get("href"), limit=2000)
                if link.get("rel") == "alternate" and link.get("href") and not abs_url:
                    abs_url = _clean_text(link.get("href"), limit=2000)
            if not pdf_url and "/abs/" in abs_url:
                pdf_url = abs_url.replace("/abs/", "/pdf/", 1)
            journal = _clean_text(
                entry.findtext("arxiv:journal_ref", default="", namespaces=ns), limit=300
            )
            published = entry.findtext("a:published", default="", namespaces=ns)
            results.append(
                SearchResult(
                    title=title[:500],
                    authors=_author_list(authors),
                    year=_year_from(published),
                    journal=journal,
                    abstract=_clean_text(entry.findtext("a:summary", default="", namespaces=ns)),
                    doi=normalize_doi(entry.findtext("arxiv:doi", default="", namespaces=ns)),
                    url=abs_url,
                    oa_pdf_url=pdf_url,
                    source="arXiv",
                    retrieved_at=retrieved_at,
                )
            )
            if len(results) >= limit:
                break
        return results

    def _pubmed(
        self, query: str, kind: str, limit: int, retrieved_at: str
    ) -> list[SearchResult]:
        if kind == "doi":
            doi = normalize_doi(query)
            term = f"{doi}[DOI]" if doi else query
        elif kind == "title":
            term = f"{query}[Title]"
        else:
            term = query
        search_payload = _http_json(
            self._client,
            PUBMED_ESEARCH_URL,
            {
                "db": "pubmed",
                "term": term,
                "retmode": "json",
                "retmax": limit,
                "sort": "relevance",
                "tool": "gap-miner-demo",
            },
        )
        search_result = (
            search_payload.get("esearchresult") if isinstance(search_payload, dict) else None
        )
        ids = search_result.get("idlist") if isinstance(search_result, dict) else []
        if not isinstance(ids, list) or not ids:
            return []
        xml_text = _http_text(
            self._client,
            PUBMED_EFETCH_URL,
            {
                "db": "pubmed",
                "id": ",".join(str(item) for item in ids),
                "retmode": "xml",
                "rettype": "abstract",
                "tool": "gap-miner-demo",
            },
        )
        try:
            root = ET.fromstring(xml_text)
        except ET.ParseError as exc:
            raise SourceError("响应格式异常") from exc

        results: list[SearchResult] = []
        for article in root.findall(".//PubmedArticle"):
            title = _element_text(article.find(".//ArticleTitle"))
            if not title:
                continue
            abstract_parts: list[str] = []
            for node in article.findall(".//Abstract/AbstractText"):
                part = _element_text(node)
                if not part:
                    continue
                label = _clean_text(node.get("Label"), limit=80)
                abstract_parts.append(f"{label}: {part}" if label else part)
            authors: list[str] = []
            for author in article.findall(".//AuthorList/Author"):
                collective = _element_text(author.find("CollectiveName"))
                if collective:
                    authors.append(collective)
                    continue
                last = _element_text(author.find("LastName"))
                fore = _element_text(author.find("ForeName"))
                initials = _element_text(author.find("Initials"))
                name = " ".join(part for part in [fore or initials, last] if part).strip()
                if name:
                    authors.append(name)
            pmid = _element_text(article.find(".//MedlineCitation/PMID"))
            doi = ""
            pmcid = ""
            for article_id in article.findall(".//ArticleIdList/ArticleId"):
                id_type = (article_id.get("IdType") or "").lower()
                if id_type == "doi":
                    doi = normalize_doi(_element_text(article_id))
                elif id_type in {"pmc", "pmcid"}:
                    pmcid = _element_text(article_id)
            if not doi:
                doi = normalize_doi(
                    _element_text(article.find(".//ELocationID[@EIdType='doi']"))
                )
            journal = _clean_text(
                _element_text(article.find(".//Journal/Title"))
                or _element_text(article.find(".//MedlineTA")),
                limit=300,
            )
            year_text = (
                _element_text(article.find(".//JournalIssue/PubDate/Year"))
                or _element_text(article.find(".//JournalIssue/PubDate/MedlineDate"))
                or _element_text(article.find(".//ArticleDate/Year"))
            )
            url = f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/" if pmid else ""
            oa_pdf_url = ""
            if pmcid:
                oa_pdf_url = f"https://www.ncbi.nlm.nih.gov/pmc/articles/{pmcid}/pdf/"
            results.append(
                SearchResult(
                    title=title[:500],
                    authors=_author_list(authors),
                    year=_year_from(year_text),
                    journal=journal,
                    abstract=_clean_text(" ".join(abstract_parts)),
                    doi=doi,
                    url=url,
                    oa_pdf_url=oa_pdf_url,
                    source="PubMed",
                    retrieved_at=retrieved_at,
                    volume=_clean_text(
                        _element_text(article.find(".//JournalIssue/Volume")), limit=100
                    ),
                    issue=_clean_text(
                        _element_text(article.find(".//JournalIssue/Issue")), limit=100
                    ),
                    pages=_clean_text(
                        _element_text(article.find(".//Pagination/MedlinePgn"))
                        or _element_text(article.find(".//Pagination/StartPage")),
                        limit=100,
                    ),
                )
            )
            if len(results) >= limit:
                break
        return results


def _element_text(element: ET.Element | None) -> str:
    if element is None:
        return ""
    return _clean_text(" ".join(part for part in element.itertext()))


def _is_global_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return False
    if not ip.is_global:
        return False
    if (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
    ):
        return False
    if isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT_V4:
        return False
    return True


def _download_port(parsed: Any) -> int:
    try:
        port = parsed.port
    except ValueError as exc:
        raise DownloadError("OA PDF 地址无效") from exc
    if port is not None:
        return int(port)
    return 443 if parsed.scheme == "https" else 80


def _validate_download_url(url: str) -> tuple[str, int, list[str]]:
    """校验 URL、字面 IP 与 DNS 全部解析结果；返回固定连接用的全局 IP 列表。"""
    try:
        parsed = urlparse(str(url).strip())
    except ValueError as exc:
        raise DownloadError("OA PDF 地址无效") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise DownloadError("OA PDF 地址无效")
    if parsed.username or parsed.password:
        raise DownloadError("OA PDF 地址无效")
    port = _download_port(parsed)
    host = parsed.hostname.lower().rstrip(".")
    if not host:
        raise DownloadError("OA PDF 地址无效")

    # 仅接受 ipaddress 能识别的标准 IPv4/IPv6；拒绝对 127.1、整数、十六进制、
    # 八进制等 getaddrinfo 会宽松解释的数字主机。
    try:
        literal_ip = ipaddress.ip_address(host)
    except ValueError:
        literal_ip = None
    if literal_ip is not None:
        if not _is_global_ip(literal_ip):
            raise DownloadError("OA PDF 地址不允许访问")
        return str(url), port, [str(literal_ip)]
    if _NUMERIC_HOST_RE.fullmatch(host):
        raise DownloadError("OA PDF 地址不允许访问")

    if host == "localhost" or host.endswith(".localhost") or host.endswith(".local"):
        raise DownloadError("OA PDF 地址不允许访问")
    if host.endswith(".internal") or host.endswith(".lan"):
        raise DownloadError("OA PDF 地址不允许访问")
    try:
        ascii_host = host.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise DownloadError("OA PDF 地址无效") from exc
    if "." not in ascii_host or len(ascii_host) > 253:
        raise DownloadError("OA PDF 地址不允许访问")
    labels = ascii_host.split(".")
    if any(
        not label
        or len(label) > 63
        or label.startswith("-")
        or label.endswith("-")
        or not re.fullmatch(r"[A-Za-z0-9-]+", label)
        for label in labels
    ):
        raise DownloadError("OA PDF 地址无效")

    try:
        infos = socket.getaddrinfo(ascii_host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, OSError) as exc:
        raise DownloadError("OA PDF 域名解析失败") from exc

    addresses: list[str] = []
    for info in infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        address = str(sockaddr[0]).split("%", 1)[0]
        try:
            resolved_ip = ipaddress.ip_address(address)
        except ValueError as exc:
            raise DownloadError("OA PDF 域名解析结果无效") from exc
        if not _is_global_ip(resolved_ip):
            raise DownloadError("OA PDF 地址不允许访问")
        normalized = str(resolved_ip)
        if normalized not in addresses:
            addresses.append(normalized)
    if not addresses:
        raise DownloadError("OA PDF 域名解析失败")
    return str(url), port, addresses


class _PinnedNetworkBackend(httpcore.NetworkBackend):
    """只连接已校验的 IP；HTTP Host 与 TLS SNI 仍使用原域名。"""

    def __init__(self, addresses: list[str]) -> None:
        self._addresses = tuple(addresses)
        self._backend = httpcore.SyncBackend()

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Any = None,
    ) -> httpcore.NetworkStream:
        last_error: Exception | None = None
        for address in self._addresses:
            try:
                return self._backend.connect_tcp(
                    address,
                    port,
                    timeout=timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout) as exc:
                last_error = exc
        if last_error is not None:
            raise last_error
        raise httpcore.ConnectError("no validated address")

    def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Any = None,
    ) -> httpcore.NetworkStream:
        return self._backend.connect_unix_socket(
            path, timeout=timeout, socket_options=socket_options
        )

    def sleep(self, seconds: float) -> None:
        self._backend.sleep(seconds)


def _header_value(headers: list[tuple[bytes, bytes]], name: str) -> str:
    expected = name.lower().encode("ascii")
    for header_name, value in headers:
        if header_name.lower() == expected:
            return value.decode("latin-1")
    return ""


def download_oa_pdf(
    url: str,
    destination: Path,
    *,
    max_bytes: int,
) -> int:
    """下载 OA PDF；DNS 解析后固定连接 IP，并逐跳校验重定向。

    只接受全局可路由地址；任意解析结果非 global 即拒绝。校验 URL/
    Content-Type/大小/PDF 头，失败不留部分文件。
    """
    if not url or not str(url).strip():
        raise DownloadError("未提供 OA PDF 地址")
    destination = Path(destination)
    current_url = str(url).strip()
    try:
        for _ in range(MAX_DOWNLOAD_REDIRECTS + 1):
            current_url, _port, addresses = _validate_download_url(current_url)
            pool = httpcore.ConnectionPool(
                network_backend=_PinnedNetworkBackend(addresses),
                max_connections=1,
                retries=0,
            )
            try:
                with pool.stream(
                    "GET",
                    current_url,
                    headers=[
                        (b"user-agent", USER_AGENT.encode("ascii")),
                        (b"accept", b"application/pdf, application/octet-stream"),
                        (b"accept-encoding", b"identity"),
                    ],
                    extensions={"timeout": dict(_DOWNLOAD_TIMEOUTS)},
                ) as response:
                    if 300 <= response.status < 400:
                        location = _header_value(response.headers, "location").strip()
                        if not location:
                            raise DownloadError("OA PDF 重定向地址缺失")
                        current_url = urljoin(current_url, location)
                        continue
                    if response.status >= 400:
                        raise DownloadError(f"OA PDF 下载失败（HTTP {response.status}）")
                    content_type = _header_value(response.headers, "content-type").split(
                        ";", 1
                    )[0].strip().lower()
                    if content_type not in {
                        "application/pdf",
                        "application/x-pdf",
                        "application/octet-stream",
                    }:
                        raise DownloadError("OA 链接返回的不是 PDF")
                    content_length = _header_value(response.headers, "content-length")
                    if content_length:
                        try:
                            if int(content_length) > max_bytes:
                                raise DownloadError("OA PDF 超过 50MB 上限")
                        except ValueError:
                            pass
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    total = 0
                    head = bytearray()
                    with destination.open("wb") as handle:
                        for chunk in response.iter_stream():
                            if not chunk:
                                continue
                            total += len(chunk)
                            if total > max_bytes:
                                raise DownloadError("OA PDF 超过 50MB 上限")
                            if len(head) < 1024:
                                head.extend(chunk[: 1024 - len(head)])
                            handle.write(chunk)
                    if total == 0:
                        raise DownloadError("OA PDF 文件为空")
                    if b"%PDF-" not in bytes(head):
                        raise DownloadError("OA 链接内容不是有效 PDF")
                    return total
            except DownloadError:
                raise
            except httpcore.TimeoutException as exc:
                raise DownloadError("OA PDF 下载超时") from exc
            except OSError as exc:
                raise DownloadError("OA PDF 临时文件写入失败") from exc
            except (httpcore.NetworkError, httpcore.ProtocolError) as exc:
                raise DownloadError("OA PDF 下载请求失败") from exc
            finally:
                pool.close()
        raise DownloadError("OA PDF 重定向次数过多")
    except DownloadError:
        try:
            destination.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    except Exception as exc:
        try:
            destination.unlink(missing_ok=True)
        except OSError:
            pass
        raise DownloadError("OA PDF 下载请求失败") from exc


def public_download_error(exc: Exception) -> str:
    if isinstance(exc, DownloadError):
        return str(exc)[:200]
    return "OA PDF 下载失败"
