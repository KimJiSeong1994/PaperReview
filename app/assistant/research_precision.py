"""Experimental Korean tie-breaker for already scored hybrid candidates."""
from collections import Counter
from collections.abc import Mapping, Sequence
import re
import unicodedata


def _pairs(text: str) -> set[str]:
    """Count a pair once and never span words, punctuation or numeric qualifiers."""
    words = re.findall("[가-힣]{2,}", unicodedata.normalize("NFKC", text))
    return {word[i:i + 2] for word in words for i in range(len(word) - 1)}


def precision_order(query: str, texts: Sequence[str], scores: Mapping[int, float]) -> list[int]:
    """Break near ties using distinctive query evidence, preserving every rank beyond two.

    The 0.005 margin applies to the existing hybrid cosine scale. Each matched pair
    contributes one vote, split among documents matching it in the first ten.
    Promote only with one additional full vote and more exclusive matches.
    """
    order = sorted(scores, key=lambda i: (-scores[i], i))
    if len(order) < 2 or scores[order[0]] - scores[order[1]] > 0.005:
        return order
    pairs = _pairs(query)
    if not pairs:
        return order
    matched = [pairs & _pairs(texts[i]) for i in order[:10]]
    counts = Counter(pair for document in matched for pair in document)
    # 2520 is divisible by 1..10, so vote arithmetic is exact and order independent.
    def support(document):
        return (sum(2520 // counts[pair] for pair in document),
                sum(counts[pair] == 1 for pair in document))

    first, exclusive = support(matched[0])
    second, rival_exclusive = support(matched[1])
    if second - first >= 2520 and rival_exclusive > exclusive:
        order[0], order[1] = order[1], order[0]
    return order
