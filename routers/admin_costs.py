"""Optional estimates for the measured LLM usage only, from operator-supplied rates."""

import json
import math
import os


def with_costs(result: dict) -> dict:
    """Never treat an unpriced call, invalid rate or missing model as free."""
    try:
        rates = json.loads(os.getenv("ADMIN_LLM_PRICES_USD_PER_MILLION", "{}"))
    except ValueError:
        rates = {}
    if not isinstance(rates, dict):
        rates = {}

    models = {}
    for row in result["by_stage"]:
        name = row["model"]
        totals = models.setdefault(name, dict.fromkeys(
            ("calls", "prompt_tokens", "cached_tokens", "completion_tokens"), 0
        ))
        for key in totals:
            totals[key] += row.get(key, 0)
    items = []
    for model, row in models.items():
        rates_for_model = rates.get(model)
        cached = row["cached_tokens"]
        prompt = row["prompt_tokens"]
        estimate = None
        if isinstance(rates_for_model, dict) and 0 <= cached <= prompt and row["completion_tokens"] >= 0:
            weights = (prompt - cached, cached, row["completion_tokens"])
            prices = [rates_for_model.get(key) for key in ("input", "cached", "output")]
            if all(type(p) in (float, int) and 0 <= p <= 1e9 and math.isfinite(p) for p in prices):
                estimate = round(sum(w * p for w, p in zip(weights, prices)) / 1_000_000, 8)
        items.append({"model": model, **row, "estimated_usd": estimate})
    result["by_model"] = sorted(items, key=lambda item: (-item["calls"], item["model"]))
    result["estimated_usd"] = (
        round(sum(item["estimated_usd"] for item in items), 8)
        if items and all(item["estimated_usd"] is not None for item in items) else None
    )
    result["metric_definitions"]["cost"] = "measured calls only; operator rates per million tokens, USD"
    return result
