"""Research lookups against RxNorm and openFDA drug labels."""
import re
from urllib.parse import urlencode

from langchain.tools import tool

from .public_sources import read_json


@tool("Retrieve_drug_information_from_RxNorm_API")
def get_rxnorm_info_by_ndc(ndc_code: str) -> str:
    """Look up an NDC through RxNorm and return the associated drug name."""
    if not re.fullmatch(r"[0-9-]{1,14}", ndc_code):
        return "Invalid NDC."
    try:
        status = read_json("rxnav.nlm.nih.gov", "/REST/ndcstatus.json", {"ndc": ndc_code})
        code = str(status["ndcStatus"].get("rxcui", ""))
        if not re.fullmatch(r"[0-9]{1,12}", code):
            return "No RxCUI found for this NDC."
        data = read_json("rxnav.nlm.nih.gov", f"/REST/rxcui/{code}/properties.json", {})
        return data["properties"]["name"]
    except (ValueError, KeyError, TypeError, AttributeError):
        return "RxNorm lookup unavailable."


def _labels(field, value, limit):
    value = value.strip()
    if not value or len(value) > 250:
        raise ValueError
    term = value.replace("\\", "\\\\").replace('"', '\\"')
    data = read_json("api.fda.gov", "/drug/label.json", {"search": f'{field}:"{term}"', "limit": limit})
    rows = data["results"]
    if not isinstance(rows, list):
        raise ValueError
    for row in rows[:limit]:
        for values in (row.get("indications_and_usage", []), row.get("openfda", {}).get("substance_name", [])):
            if not isinstance(values, list) or not all(isinstance(item, str) for item in values):
                raise ValueError
    return rows[:limit]


def _label_link(row):
    identifier = row.get("id", "")
    if not re.fullmatch(r"[a-zA-Z0-9-]+", identifier):
        return "openFDA drug labeling"
    return "https://api.fda.gov/drug/label.json?" + urlencode({"search": f'id:"{identifier}"'})


@tool("Retrieve_drug_use_cases_from_OpenFDA_API")
def get_drug_use_cases(drug_name: str) -> dict:
    """Read indications and usage from the first matching openFDA label."""
    result = {"drug_name": drug_name, "use_cases": [], "source": "openFDA drug labeling"}
    try:
        rows = _labels("active_ingredient", drug_name, 1)
        if rows:
            result["use_cases"] = rows[0].get("indications_and_usage", [])
            result["label_id"] = rows[0].get("id")
            result["source"] = _label_link(rows[0])
    except (ValueError, KeyError, TypeError, AttributeError):
        result["error"] = "openFDA drug label lookup unavailable."
    return result


@tool("Search_drugs_for_a_given_condition_using_OpenFDA_API")
def search_drugs_for_condition(condition: str) -> str:
    """Find matching openFDA label excerpts. Matches do not establish treatment suitability."""
    try:
        labels = []
        for row in _labels("indications_and_usage", condition, 10):
            names = row.get("openfda", {}).get("substance_name", [])
            indications = row.get("indications_and_usage", [])
            if names and indications:
                labels.append(f"{', '.join(names)}\n{_label_link(row)}\n{indications[0]}")
        return "\n\n".join(labels) or "No matching openFDA labels with named substances and indications."
    except (ValueError, KeyError, TypeError, AttributeError):
        return "openFDA label search unavailable."
