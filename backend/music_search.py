import re
import unicodedata
from functools import lru_cache
from typing import TYPE_CHECKING, Callable

from rapidfuzz import fuzz

if TYPE_CHECKING:
    from opencc import OpenCC as OpenCC
    from pypinyin import lazy_pinyin as lazy_pinyin


def _opencc_cls():
    cls = globals().get("OpenCC")
    if cls is None:
        from opencc import OpenCC as _OpenCC

        globals()["OpenCC"] = _OpenCC
        cls = _OpenCC
    return cls


def _simplified():
    inst = globals().get("_SIMPLIFIED")
    if inst is None:
        inst = _opencc_cls()("t2s")
        globals()["_SIMPLIFIED"] = inst
    return inst


def _traditional():
    inst = globals().get("_TRADITIONAL")
    if inst is None:
        inst = _opencc_cls()("s2t")
        globals()["_TRADITIONAL"] = inst
    return inst


def _lazy_pinyin_fn():
    fn = globals().get("lazy_pinyin")
    if fn is None:
        from pypinyin import lazy_pinyin as _lp

        globals()["lazy_pinyin"] = _lp
        fn = _lp
    return fn


def __getattr__(name: str):
    if name == "OpenCC":
        return _opencc_cls()
    if name == "_SIMPLIFIED":
        return _simplified()
    if name == "_TRADITIONAL":
        return _traditional()
    if name == "lazy_pinyin":
        return _lazy_pinyin_fn()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


_HAN = re.compile(r"[\u3400-\u9fff]")
_TERMS = re.compile(r"[^\W_]+", re.UNICODE)
_VERSIONS = {
    "live": re.compile(r"\blive\b|现场|演唱会", re.I),
    "cover": re.compile(r"\bcover\b|翻唱|改编|女声版|男声版", re.I),
    "remix": re.compile(r"\b(?:remix|dj)\b|混音", re.I),
    "instrumental": re.compile(r"\binstrumental\b|伴奏|钢琴版|吉他版|弦乐版", re.I),
}
_VERSION_SUFFIX = re.compile(r"[（(\[【][^）)\]】]*[）)\]】]\s*$")


@lru_cache(maxsize=4096)
def _normalized_text(value: str) -> str:
    return _simplified().convert(unicodedata.normalize("NFKC", value)).casefold()


def normalize(value: str) -> str:
    return " ".join(_TERMS.findall(_normalized_text(value)))


@lru_cache(maxsize=4096)
def _pinyin(value: str) -> str:
    return "".join(_lazy_pinyin_fn()(value)).replace(" ", "")


def _versions(value: str) -> set[str]:
    return {label for label, pattern in _VERSIONS.items() if pattern.search(value)}


def _score_fields(query: str, title: str, artists: list[str]) -> float:
    best = 102 if query == title else fuzz.ratio(query, title)
    if len(title) >= 2 and title in query:
        best = max(best, 85)
    if len(query) >= 2 and query in title:
        best = max(best, 88)
    for artist in artists:
        if not artist:
            continue
        if query == artist:
            best = max(best, 82)
        elif artist in query:
            title_query = query.replace(artist, "", 1)
            artist_credit_bonus = 3 if len(artists) == 1 and title_query == title else 0
            best = max(best, 64 + 0.55 * fuzz.ratio(title_query, title) + artist_credit_bonus)
        else:
            combined = max(fuzz.ratio(query, title + artist), fuzz.ratio(query, artist + title))
            best = max(best, combined * 0.92)
    return best


def _score(match: dict[str, str], query: str, intent: set[str]) -> float:
    title_label = _normalized_text(match["title"])
    versions = _versions(title_label)
    title = normalize(title_label).replace(" ", "")
    plain = normalize(_VERSION_SUFFIX.sub("", title_label)).replace(" ", "") if versions else title
    artists = [normalize(name).replace(" ", "") for name in match["artist"].split(" / ")]
    compact = query.replace(" ", "")
    score = max(_score_fields(compact, title, artists), _score_fields(compact, plain, artists))
    if _HAN.search(match["title"] + match["artist"]) and compact.isascii() and len(compact) >= 4:
        phonetic = _score_fields(compact, _pinyin(plain), [_pinyin(name) for name in artists])
        score = max(score, phonetic - 4)
    album = normalize(match["album"]).replace(" ", "")
    if len(album) >= 2 and album in compact:
        score += 4
    score += 20 * len(intent & versions) - 22 * len(versions - intent)
    return score


def _fallback_queries(query: str, normalized: str) -> list[str]:
    terms = normalized.split()
    candidates = [normalized]
    if len(terms) > 1:
        candidates.extend((terms[-1], " ".join(terms[:-1])))
    if _HAN.search(normalized):
        candidates.append(" ".join(_lazy_pinyin_fn()(normalized)))
    return list(dict.fromkeys(candidate for candidate in candidates if candidate and candidate != query))[:2]


def search(
    query: str, lookup: Callable[[str, int], list[dict[str, str]]], limit: int = 8,
) -> list[dict[str, str]]:
    original = query.strip()
    normalized = normalize(original)
    if not normalized:
        return []
    intent = _versions(normalized)
    candidates: dict[str, dict[str, str]] = {}

    def add_matches(matches: list[dict[str, str]]) -> None:
        for match in matches:
            current = candidates.get(match["id"])
            if current is None or (not current.get("cover_url") and match.get("cover_url")):
                candidates[match["id"]] = match

    add_matches(lookup(original, 30))
    if not any(_score(match, normalized, intent) >= 100 for match in candidates.values()):
        for variant in _fallback_queries(original, normalized):
            try:
                add_matches(lookup(variant, 30))
            except RuntimeError:
                continue
            if any(_score(match, normalized, intent) >= 100 for match in candidates.values()):
                break

    return sorted(candidates.values(), key=lambda match: _score(match, normalized, intent), reverse=True)[:limit]
