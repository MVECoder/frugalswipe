"""HTTP API for the extension, served on 127.0.0.1 only. Every call needs the shared secret."""
import hmac
import logging
import threading
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import PlainTextResponse

from . import config, gmail, sheets

log = logging.getLogger(__name__)
GmailId = Annotated[str, Field(pattern=r"^\d{1,20}$")]


class Known(BaseModel):
    known: list[GmailId] = Field(max_length=20000)


class Ids(BaseModel):
    ids: list[GmailId] = Field(max_length=100)


class Offers(BaseModel):
    offers: list[dict[str, Any]] = Field(max_length=50000)


class Line(BaseModel):
    line: str = Field(max_length=5000)


class MailJob:
    """One fetch at a time, in the background: Chrome gives up on an answer that takes longer than 30 seconds."""

    def __init__(self, days: int):
        self.days, self.lock = days, threading.Lock()
        self.busy, self.error, self.mails = False, None, []

    def start(self, known: list[str]) -> None:
        with self.lock:
            if self.busy:
                return
            self.busy, self.error, self.mails = True, None, []
        threading.Thread(target=self.run, args=(set(known),), daemon=True, name="gmail").start()

    def run(self, known: set[str]) -> None:
        try:
            with gmail.Mailbox() as box:
                self.mails = box.fetch(known, self.days)
            log.info("gmail: %d new mails", len(self.mails))
        except gmail.NotConfigured as exc:
            self.error = str(exc)
        except Exception as exc:
            log.exception("gmail failed")
            self.error = f"Gmail check failed ({type(exc).__name__})"
        finally:
            self.busy = False


def create_app(cfg: dict, secret: str) -> FastAPI:
    def from_extension(x_offers_secret: str = Header(default="")):
        if not hmac.compare_digest(x_offers_secret.encode(), secret.encode()):
            raise HTTPException(401, "bad or missing X-Offers-Secret")

    app = FastAPI(title="FrugalSwipe", docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])  # blocks DNS rebinding
    private, job = [Depends(from_extension)], MailJob(cfg["gmail_lookback_days"])

    @app.get("/", response_class=PlainTextResponse)
    def moved():
        return "The dashboard is part of the extension: click the FrugalSwipe icon in Chrome, then Open dashboard."

    @app.get("/ping", dependencies=private)
    def ping():
        return {"gmail": bool(config.get_secret("gmail_user")), "sheet": sheets.enabled(cfg)}

    @app.post("/mail", dependencies=private)
    def start_mail(body: Known):
        job.start(body.known)
        return {"busy": True}

    @app.get("/mail", dependencies=private)
    def mail():
        return {"busy": True} if job.busy else {"busy": False, "error": job.error, "mails": job.mails, "days": job.days}

    @app.post("/mail/label", dependencies=private)
    def label(body: Ids):
        with gmail.Mailbox(write=True) as box:
            return {"labeled": box.label(body.ids)}

    @app.post("/sheet", dependencies=private)
    def sheet(body: Offers):
        if not sheets.enabled(cfg):
            raise HTTPException(409, "no sheet_id in config.json")
        return {"rows": sheets.write(body.offers, cfg)}

    @app.post("/log", dependencies=private)
    def write_log(body: Line):
        log.info("%s", body.line.replace("\r", " ").replace("\n", " "))
        return {"ok": True}

    return app
