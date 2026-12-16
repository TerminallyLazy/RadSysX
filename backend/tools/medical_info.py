"""Public research reference lookups."""
from langchain.tools import tool

from .public_sources import read_json


@tool("Search_wikem_for_condition")
def search_wikem(query: str) -> str:
    """Return the top WikEM reference extract with a link for source verification."""
    if not 1 <= len(query.strip()) <= 500:
        return "Invalid WikEM search."
    try:
        data = read_json("wikem.org", "/w/api.php", {
            "action": "query", "generator": "search", "gsrsearch": query.strip(), "gsrlimit": 1,
            "prop": "extracts|info", "inprop": "url", "explaintext": 1, "exchars": 10000,
            "format": "json", "formatversion": 2,
        })
        pages = data.get("query", {}).get("pages", [])
        if not pages or not pages[0].get("extract"):
            return "No matching WikEM reference extract."
        page = pages[0]
        return f"WikEM · {page['title']}\nhttps://wikem.org/?curid={int(page['pageid'])}\n{page['extract']}"
    except (ValueError, KeyError, TypeError, AttributeError):
        return "WikEM search unavailable."
