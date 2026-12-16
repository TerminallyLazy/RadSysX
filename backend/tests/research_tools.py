"""Public research source fixtures. Run in the standalone research environment."""
import json
from urllib.parse import parse_qs, urlsplit

import pytest

from backend.tools import medical_info, medications, public_sources, researcher


@pytest.fixture()
def source(monkeypatch):
    calls = []
    replies = []

    class Connection:
        def __init__(self, host, timeout):
            assert timeout == 10
            self.host = host

        def request(self, method, path, headers):
            assert method == "GET"
            url = urlsplit(path)
            calls.append((self.host, url.path, parse_qs(url.query)))

        def getresponse(self):
            self.status, self.body = replies.pop(0)
            return self

        def read(self, size):
            if isinstance(self.body, Exception):
                raise self.body
            data = self.body if isinstance(self.body, bytes) else json.dumps(self.body).encode()
            return data[:size]

        def close(self):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

    monkeypatch.setattr(public_sources.http.client, "HTTPSConnection", Connection)
    monkeypatch.setattr(public_sources, "_pace_ncbi", lambda: None)
    return calls, replies


def test_pubmed_attaches_structured_abstracts_by_pmid_instead_of_position_or_section_label(source):
    calls, replies = source
    replies.extend([
        (200, {"esearchresult": {"idlist": ["1", "2", "3", "2"]}}),
        (200, {"result": {"uids": ["1", "2", "3"], "1": {}, "2": {}, "3": {}}}),
        (200, b"""<PubmedArticleSet>
          <PubmedArticle><MedlineCitation><PMID>2</PMID><Article><Abstract>
            <AbstractText Label="1">Second <i>article</i>.</AbstractText>
            <AbstractText Label="CONCLUSION">Conclusion.</AbstractText>
          </Abstract></Article></MedlineCitation></PubmedArticle>
          <PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract>
            <AbstractText>First article.</AbstractText>
          </Abstract></Article></MedlineCitation></PubmedArticle>
        </PubmedArticleSet>"""),
    ])
    result = researcher.fetch_pubmed_details.invoke({"query": "synthetic & test"})["result"]
    assert calls[0][2]["term"] == ["synthetic & test"]
    assert calls[1][2]["id"] == calls[2][2]["id"] == ["1,2,3"]
    assert result["1"]["abstract"] == "First article."
    assert result["2"]["abstract"] == "Second article.\nConclusion."
    assert result["3"]["abstract"] == "No abstract available"
    assert result["2"]["pubmed_url"] == "https://pubmed.ncbi.nlm.nih.gov/2/"


def test_article_urls_resolve_to_permitted_api_records_only(source):
    calls, replies = source
    for url in ("https://other.invalid/1/", "https://pubmed.ncbi.nlm.nih.gov/1/other", "file:///private"):
        assert "error" in researcher.get_pubmed_identifiers.invoke({"url": url})
        assert "error" in researcher.retrieve_article_text.invoke({"pmc_url": url})
    assert not calls
    replies.append((200, {"result": {"12": {"uid": "99", "articleids": []}}}))
    assert "error" in researcher.get_pubmed_identifiers.invoke({"url": "https://pubmed.ncbi.nlm.nih.gov/12/"})
    replies.extend([
        (200, {"result": {"12": {"articleids": [{"idtype": "pmc", "value": "PMC34"}]}}}),
        (200, b"""<OAI-PMH xmlns="urn:synthetic"><GetRecord><record>
            <header><identifier>oai:pubmedcentral.nih.gov:34</identifier></header>
            <metadata><article xmlns="urn:article"><body><sec><title>Results</title><p>First.</p>
            <sec><title>Nested</title><p>A <i>second</i> paragraph.</p></sec></sec></body></article></metadata>
          </record></GetRecord></OAI-PMH>"""),
    ])
    url = researcher.get_pmc_link.invoke({"url": "https://pubmed.ncbi.nlm.nih.gov/12/"})
    assert url == "https://pmc.ncbi.nlm.nih.gov/articles/PMC34/"
    sections = researcher.retrieve_article_text.invoke({"pmc_url": url})
    assert sections == [{"tag": "h2", "text": "Results", "p_tags": ["First."]},
                        {"tag": "h3", "text": "Nested", "p_tags": ["A second paragraph."]}]
    assert calls[-1][:2] == ("pmc.ncbi.nlm.nih.gov", "/api/oai/v1/mh/")
    assert calls[-1][2]["identifier"] == ["oai:pubmedcentral.nih.gov:34"]


def test_openfda_returns_original_labels_in_one_lookup_without_printing(source, capsys):
    calls, replies = source
    replies.append((200, {"results": [
        {"id": str(i), "openfda": {"substance_name": [f"Substance {i}"]}, "indications_and_usage": [f"Label {i}"]}
        for i in range(10)
    ]}))
    result = medications.search_drugs_for_condition.invoke({"condition": "synthetic & term"})
    assert len(calls) == 1 and calls[0][2]["search"] == ['indications_and_usage:"synthetic & term"']
    assert result.split("\n\n")[-1] == "Substance 9\nhttps://api.fda.gov/drug/label.json?search=id%3A%229%22\nLabel 9"
    assert not capsys.readouterr().out
    replies.append((404, {}))
    assert medications.get_drug_use_cases.invoke({"drug_name": "synthetic"})["use_cases"] == []


def test_reference_tools_return_linked_results_and_keep_errors_private(source, capsys, monkeypatch):
    calls, replies = source
    replies.extend([
        (200, {"query": {"pages": [{"title": "Synthetic", "pageid": 45, "extract": "Text"}]}}),
        (200, {"ndcStatus": {"rxcui": "12"}}),
        (200, {"properties": {"name": "Synthetic substance"}}),
        (200, TimeoutError("private-token")), (302, {}), (200, b"private-token"),
    ])
    assert "https://wikem.org/?curid=45" in medical_info.search_wikem.invoke({"query": "synthetic"})
    assert medications.get_rxnorm_info_by_ndc.invoke({"ndc_code": "1234-12-34"}) == "Synthetic substance"
    assert calls[-1][1] == "/REST/rxcui/12/properties.json"
    assert "error" in researcher.search_pubmed.invoke({"query": "private-token"})
    assert "unavailable" in medical_info.search_wikem.invoke({"query": "private-token"})
    monkeypatch.setattr(public_sources, "MAX_BYTES", 4)
    assert "error" in researcher.search_pubmed.invoke({"query": "private-token"})
    assert "private-token" not in str(capsys.readouterr())
