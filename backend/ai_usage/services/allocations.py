"""Fixed-plan allocations stay separate from measured usage and charges."""
import re
from decimal import Decimal


def allocate_routines(routines, monthly, weekly):
    if monthly is None or weekly is None:
        return routines
    if monthly < 0 or weekly < 0:
        raise ValueError("Subscription allocation amounts cannot be negative")
    result=[]
    for routine in routines:
        match=re.fullmatch(r"\s*(<)?\s*(\d+(?:\.\d+)?)\s*%\s*",routine.usage_share or "")
        if not match or Decimal(match[2]) > 100:
            result.append(routine)
            continue
        fraction=Decimal(match[2])/100
        result.append(routine.model_copy(update={
            "weekly_allocated_usd":weekly*fraction,
            "monthly_projected_usd":monthly*fraction,
            "allocation_is_upper_bound":bool(match[1]),
        }))
    return result
