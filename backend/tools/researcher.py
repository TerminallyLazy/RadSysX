"""Public literature tools for the research supervisor."""
import re

from langchain.tools import tool
from lxml import etree

from .public_sources import read, read_json

EUTILS = "eutils.ncbi.nlm.nih.gov"
BASE = "/entrez/eutils/"
PUBMED = re.compile(r"https://(?:pubmed\.ncbi\.nlm\.nih\.gov|www\.ncbi\.nlm\.nih\.gov/pubmed)/([0-9]{1,12})/?")
PMC = re.compile(r"https://(?:pmc\.ncbi\.nlm\.nih\.gov|www\.ncbi\.nlm\.nih\.gov/pmc)/articles/PMC([0-9]{1,12})/?")
SOURCE_ERRORS = (ValueError, KeyError, TypeError, AttributeError, etree.XMLSyntaxError)


def _xml(payload):
    return etree.fromstring(payload, parser=etree.XMLParser(resolve_entities=False, no_network=True))


def _text(node):
    return "".join(node.itertext()).strip() if node is not None else ""


def _pmids(query, retmax):
    if not 1 <= retmax <= 100:
        raise ValueError
    if isinstance(query, list):
        ids = query
    else:
        if not 1 <= len(query.strip()) <= 1000:
            raise ValueError
        data = read_json(EUTILS, BASE + "esearch.fcgi", {
            "db": "pubmed", "term": query, "retmax": retmax, "retmode": "json", "tool": "radsysx",
        })
        ids = data["esearchresult"]["idlist"]
    if not isinstance(ids, list) or len(ids) > 100 or any(not re.fullmatch(r"[0-9]{1,12}", str(i)) for i in ids):
        raise ValueError
    return list(dict.fromkeys(str(i) for i in ids))


def _summaries(ids):
    data = read_json(EUTILS, BASE + "esummary.fcgi", {
        "db": "pubmed", "id": ",".join(ids), "retmode": "json", "tool": "radsysx",
    })
    result = data["result"]
    if not isinstance(result, dict) or set(result) - {"uids", *ids}:
        raise ValueError
    for pmid in ids:
        item = result.get(pmid)
        if item is not None and "error" not in item:
            if str(item.get("uid", pmid)) != pmid:
                raise ValueError
            item["pubmed_url"] = f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/"
    return data


@tool("Search_PubMed_and_return_PMIDs")
def search_pubmed(query: str, retmax: int = 20) -> list[str] | dict:
    """Search PubMed for up to 100 PMIDs. An empty list means no matches."""
    try:
        return _pmids(query, retmax)
    except SOURCE_ERRORS:
        return {"error": "PubMed search unavailable or invalid."}


@tool("Retrieve_details_for_PMIDs_with_ESummary")
def fetch_pubmed_details(query: str | list[str | int], retmax: int = 20) -> dict:
    """Fetch PubMed summaries and abstracts for a query or a list of up to 100 PMIDs."""
    try:
        ids = _pmids(query, retmax)
        if not ids:
            return {"result": {"uids": []}}
        data = _summaries(ids)
        xml = _xml(read(EUTILS, BASE + "efetch.fcgi", {
            "db": "pubmed", "id": ",".join(ids), "retmode": "xml", "tool": "radsysx",
        }))
        abstracts = {}
        for citation in xml.findall("./PubmedArticle/MedlineCitation"):
            pmid = citation.findtext("PMID")
            if pmid in ids:
                parts = citation.findall("./Article/Abstract/AbstractText")
                abstracts[pmid] = "\n".join(filter(None, map(_text, parts)))
        for pmid in ids:
            item = data["result"].get(pmid)
            if item and "error" not in item:
                item["abstract"] = abstracts.get(pmid) or "No abstract available"
        return data
    except SOURCE_ERRORS:
        return {"error": "PubMed details unavailable or invalid.", "result": {"uids": []}}


def _identifiers(url):
    match = PUBMED.fullmatch(url)
    if not match:
        raise ValueError
    pmid = match[1]
    record = _summaries([pmid])["result"][pmid]
    ids = {row["idtype"]: row["value"] for row in record["articleids"]}
    pmcid, doi = ids.get("pmc", ""), ids.get("doi", "")
    return {
        "PMID": pmid,
        "PMCID": pmcid if re.fullmatch(r"PMC[0-9]{1,12}", pmcid) else None,
        "DOI": f"https://doi.org/{doi}" if re.fullmatch(r"10\.[0-9]+/\S+", doi) else None,
    }


@tool("Return_pubmed_identifiers")
def get_pubmed_identifiers(url: str) -> dict:
    """Resolve a canonical PubMed article URL to its PMID, PMCID and DOI link."""
    try:
        return _identifiers(url)
    except SOURCE_ERRORS:
        return {"error": "PubMed identifiers unavailable or invalid article URL."}


@tool("Return_pmc_link")
def get_pmc_link(url: str) -> str | None:
    """Return the PMC link associated with a canonical PubMed article URL, if present."""
    try:
        pmcid = _identifiers(url)["PMCID"]
        return f"https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/" if pmcid else None
    except SOURCE_ERRORS:
        return "PMC lookup unavailable or invalid PubMed article URL."


@tool("Return_article_text")
def retrieve_article_text(pmc_url: str) -> list[dict] | dict:
    """Read article sections when the PMC OAI service makes full text available."""
    match = PMC.fullmatch(pmc_url)
    if not match:
        return {"error": "Expected a canonical PMC article URL."}
    identifier = f"oai:pubmedcentral.nih.gov:{match[1]}"
    try:
        xml = _xml(read("pmc.ncbi.nlm.nih.gov", "/api/oai/v1/mh/", {
            "verb": "GetRecord", "identifier": identifier, "metadataPrefix": "pmc",
        }))
        record = xml.find("./{*}GetRecord/{*}record")
        if record is None or record.findtext("./{*}header/{*}identifier") != identifier:
            raise ValueError
        body = record.find("./{*}metadata/{*}article/{*}body")
        if body is None:
            raise ValueError
        sections = []
        for section in body.iter("{*}sec"):
            paragraphs = list(filter(None, map(_text, section.findall("./{*}p"))))
            if paragraphs:
                sections.append({
                    "tag": "h2" if section.getparent() is body else "h3",
                    "text": _text(section.find("./{*}title")), "p_tags": paragraphs,
                })
        return sections or {"error": "No section text in the PMC record."}
    except SOURCE_ERRORS:
        return {"error": "Full text unavailable through the PMC OAI service."}
