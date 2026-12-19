"""Command line: python -m frugalswipe <command>"""
import argparse
import getpass
import logging
import logging.handlers
import sys
from datetime import date, timedelta

from . import config
from .db import Store


def serve(demo: bool) -> None:
    import uvicorn
    from .api import create_app
    config.DATA.mkdir(exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(config.DATA / "service.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8")
    handlers = [handler] + ([logging.StreamHandler()] if sys.stderr else [])  # pythonw has no console
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s", handlers=handlers)
    cfg = config.load()
    store = Store(config.DATA / ("demo.db" if demo else "offers.db"))
    if demo:
        seed(store)
    app = create_app(store, cfg, config.shared_secret(), background=not demo)
    print(f"Dashboard: http://{config.HOST}:{cfg['port']}", file=sys.stderr or handler.stream)
    uvicorn.run(app, host=config.HOST, port=cfg["port"], log_config=None, access_log=False)


def seed(store: Store) -> None:
    """Made-up offers in a separate demo database."""
    def d(days):
        return (date.today() + timedelta(days=days)).isoformat()
    demo = {
        "amex": [("Demo Hardware", "Spend $100 or more, earn $20 back", 3, "added"), ("Demo Hotels", "Earn 5X points per dollar", 40, "available")],
        "chase": [("Demo Coffee", "10% cash back, up to $5", 6, "available"), ("Demo Pets", "$8 cash back on $40 or more", 21, "added")],
        "citi": [("Demo Shoes", "15% Back", 12, "available")],
        "bofa": [("Demo Pizza", "Up to 7% cash back", 30, "available")],
        "capitalone": [("Demo Electronics", "Up to $45 back", None, "available")],
        "capitaloneshopping": [("Demo Outdoors", "Get $50 back when you spend $100", None, "available")],
        "paypal": [("Demo Flowers", "5% back", None, "available")],
        "rakuten": [("Demo Pharmacy", "6% In-Store", None, "available")],
    }
    for source, offers in demo.items():
        store.save_offers(source, [{"merchant": m, "reward_text": r, "expires_on": d(x) if x else None, "status": s,
                                    "card_name": f"Demo {source.title()} Card", "card_last4": "0000"} for m, r, x, s in offers])
        store.mark_source(source)
    store.mark_source("citi", "demo of a failed scan")
    store.save_offers("email", [{"merchant": "Demo Garden", "reward_text": "Up to 13% back", "expires_on": d(1), "card_name": "Capital One Shopping"},
                                {"merchant": "Demo Laptops", "reward_text": "6% back", "card_name": "Capital One"}])
    store.mark_source("email")


def set_gmail() -> None:
    print("Create an app password at https://myaccount.google.com/apppasswords (needs 2-Step Verification).")
    user = input("Gmail address: ").strip()
    password = getpass.getpass("16-character app password (hidden): ").replace(" ", "")
    import imaplib
    imap = imaplib.IMAP4_SSL("imap.gmail.com", 993, timeout=30)
    try:
        imap.login(user, password)
        imap.logout()
    except imaplib.IMAP4.error as exc:
        sys.exit(f"Gmail refused the login, nothing was saved: {exc}")
    config.set_secret("gmail_user", user)
    config.set_secret("gmail_app_password", password)
    print("Saved in Windows Credential Manager.")


def main() -> None:
    parser = argparse.ArgumentParser(prog="frugalswipe")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("run", help="start the service").add_argument("--demo", action="store_true", help="separate database with made-up offers")
    sub.add_parser("secret", help="print the secret to paste into the extension")
    sub.add_parser("set-gmail", help="store the Gmail address and app password")
    sub.add_parser("poll", help="poll Gmail once and print the counts")
    sub.add_parser("label-expired", help="add a Gmail label to mails whose offers have all ended").add_argument("--dry-run", action="store_true", help="only list them")
    sub.add_parser("parse-eml", help="show what a saved .eml parses to").add_argument("files", nargs="+")
    args = parser.parse_args()
    if args.cmd == "run":
        serve(args.demo)
    elif args.cmd == "secret":
        print(config.shared_secret())
    elif args.cmd == "set-gmail":
        set_gmail()
    elif args.cmd == "poll":
        from . import gmail_poller
        store = Store(config.DATA / "offers.db")
        try:
            print(gmail_poller.poll(store, config.load()))
            store.mark_source("email")
        except gmail_poller.NotConfigured as exc:
            sys.exit(str(exc))
    elif args.cmd == "label-expired":
        from . import gmail_poller
        try:
            result = gmail_poller.label_expired(Store(config.DATA / "offers.db"), dry_run=args.dry_run)
        except gmail_poller.NotConfigured as exc:
            sys.exit(str(exc))
        for line in result["subjects"]:
            print(line.encode("ascii", "replace").decode())  # any console can print this
        print(f"{result['labelled']} {'would be ' if args.dry_run else ''}labelled {gmail_poller.EXPIRED_LABEL}, {result['kept']} left alone.")
    elif args.cmd == "parse-eml":
        import json
        from pathlib import Path
        from .email_parser import parse_email
        for name in args.files:
            print(json.dumps(parse_email(Path(name).read_bytes()), indent=2))


if __name__ == "__main__":
    main()
