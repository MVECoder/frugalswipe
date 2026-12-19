"""Command line: python -m frugalswipe <command>"""
import argparse
import getpass
import logging
import logging.handlers
import sys

from . import config


def serve() -> None:
    import uvicorn
    from .api import create_app
    config.DATA.mkdir(exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(config.DATA / "service.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8")
    handlers = [handler] + ([logging.StreamHandler()] if sys.stderr else [])  # pythonw has no console
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s", handlers=handlers)
    cfg = config.load()
    uvicorn.run(create_app(cfg, config.shared_secret()), host=config.HOST, port=cfg["port"], log_config=None, access_log=False)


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
    sub.add_parser("run", help="start the service")
    sub.add_parser("secret", help="print the secret to paste into the extension")
    sub.add_parser("set-gmail", help="store the Gmail address and app password")
    args = parser.parse_args()
    if args.cmd == "run":
        serve()
    elif args.cmd == "secret":
        print(config.shared_secret())
    elif args.cmd == "set-gmail":
        set_gmail()


if __name__ == "__main__":
    main()
