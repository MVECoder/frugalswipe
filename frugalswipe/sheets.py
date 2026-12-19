"""Optional one-way copy to a Google Sheet. The sheet is overwritten; edits there are ignored."""
from . import config

COLUMNS = ["merchant", "reward_text", "reward_type", "reward_value", "min_spend", "max_reward", "expires_on",
           "status", "source", "card_name", "card_last4", "last_seen", "source_url"]


def enabled(cfg: dict) -> bool:
    return bool(cfg.get("sheet_id"))


def rows(offers: list[dict]) -> list[list]:
    return [COLUMNS] + [["" if o.get(c) is None else o[c] for c in COLUMNS] for o in offers]


def write(offers: list[dict], cfg: dict) -> int:
    import gspread  # optional dependency
    client = gspread.service_account(filename=str(config.ROOT / cfg["sheet_service_account_file"]))
    sheet = client.open_by_key(cfg["sheet_id"]).sheet1
    table = rows(offers)
    sheet.clear()
    sheet.update(values=table, range_name="A1", value_input_option="RAW")  # RAW: text is never run as a formula
    return len(table) - 1
