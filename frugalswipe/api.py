"""HTTP API and dashboard, served on 127.0.0.1 only."""
import hmac
import logging
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import gmail_poller, sheets, updates
from .db import STORES, Store, now

log = logging.getLogger(__name__)
STATIC = Path(__file__).parent / "static"


class OfferBatch(BaseModel):
    source: Literal["amex", "chase", "citi", "bofa", "capitalone", "capitaloneshopping", "paypal", "rakuten"]
    offers: list[dict[str, Any]] = Field(default_factory=list, max_length=20000)
    complete: bool = False  # the scan reached the end of the site's list
    note: str | None = None  # page layout details for the log; never offer or account data
    error: str | None = None  # a failed scan: stored offers stay, the source shows "stale since"


class StatusChange(BaseModel):
    status: Literal["available", "added", "used"]


class Worker(threading.Thread):
    """Polls Gmail, expires/purges offers and refreshes the sheet, on a timer or on request."""

    def __init__(self, store: Store, cfg: dict):
        super().__init__(daemon=True, name="worker")
        self.store, self.cfg = store, cfg
        self.wake, self.stopping, self.busy = threading.Event(), False, False
        self.mail_error = None
        self.latest, self.asked = None, None

    def run(self):
        while not self.stopping:
            self.busy = True
            try:
                self.cycle()
            finally:
                self.busy = False
            self.wake.wait(self.cfg["gmail_poll_minutes"] * 60)
            self.wake.clear()

    def cycle(self):
        try:
            counts = gmail_poller.poll(self.store, self.cfg)
            log.info("gmail poll: %s", counts)
            self.store.mark_source("email")
            self.mail_error = None
        except gmail_poller.NotConfigured as exc:
            log.info("%s", exc)
            self.mail_error = "Not set up (see README)"
        except Exception as exc:
            log.exception("gmail poll failed")
            self.store.mark_source("email", f"Gmail poll failed: {type(exc).__name__}: {exc}")
            self.mail_error = "Gmail check failed"
        for step in (self._housekeeping, self._sheet, self._updates):
            try:
                step()
            except Exception:
                log.exception("%s failed", step.__name__)

    def _housekeeping(self):
        self.store.housekeeping(self.cfg["no_expiry_days"], self.cfg["purge_after_days"])

    def _sheet(self):
        if sheets.enabled(self.cfg):
            log.info("sheet updated: %d offers", sheets.sync(self.store, self.cfg))


    def _updates(self):
        """Once a day; after a failure, again with the next cycle."""
        if self.cfg["check_for_updates"] and (self.asked is None or time.monotonic() - self.asked > 86400):
            try:
                self.latest, self.asked = updates.latest(), time.monotonic()
            except (OSError, ValueError) as exc:
                log.info("no answer about updates: %s", exc)


def create_app(store: Store, cfg: dict, secret: str, background: bool = True) -> FastAPI:
    worker, running = Worker(store, cfg), updates.installed()

    @asynccontextmanager
    async def lifespan(_app):
        if background:
            worker.start()
        yield
        worker.stopping = True
        worker.wake.set()

    app = FastAPI(title="FrugalSwipe", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])  # blocks DNS rebinding

    @app.middleware("http")
    async def headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["Content-Security-Policy"] = "default-src 'self'; frame-ancestors 'none'"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Cache-Control"] = "no-store"
        return response

    def from_extension(x_offers_secret: str = Header(default="")):
        if not hmac.compare_digest(x_offers_secret.encode(), secret.encode()):
            raise HTTPException(401, "bad or missing X-Offers-Secret")

    def from_dashboard(request: Request):
        # A browser always sends Origin on POST, so other websites cannot change anything here.
        if request.headers.get("origin") != f"http://{request.headers.get('host')}":
            raise HTTPException(403, "dashboard only")

    @app.post("/offers", dependencies=[Depends(from_extension)])
    def post_offers(batch: OfferBatch):
        seen_at, error = now(), batch.error
        result = store.save_offers(batch.source, batch.offers, seen_at)
        if not error and batch.offers and result["skipped"] == len(batch.offers):
            error = f"all {result['skipped']} offers were unreadable"
        if batch.source in STORES and batch.complete and batch.offers and not error:
            result["ended"] = store.retire_unseen(batch.source, seen_at)
        if batch.offers and all(o.get("card_last4") for o in batch.offers):
            store.drop_unnamed(batch.source)
        store.mark_source(batch.source, error)
        store.housekeeping(cfg["no_expiry_days"], cfg["purge_after_days"])
        log.info("%s: %s%s", batch.source, result, f" error={error}" if error else "")
        if batch.note:
            log.info("%s page: %s", batch.source, batch.note[:4000])
        return result

    @app.get("/ping", dependencies=[Depends(from_extension)])
    def ping():
        return {"ok": True}

    @app.post("/poll", dependencies=[Depends(from_extension)])
    def start_poll():
        """Check Gmail now. GET /poll tells when it is done."""
        worker.busy = True  # already true for a GET that comes before the thread wakes
        worker.wake.set()
        return {"busy": True}

    @app.get("/poll", dependencies=[Depends(from_extension)])
    def poll_state():
        count = next(s["count"] for s in store.source_status() if s["source"] == "email")
        return {"busy": worker.busy, "error": worker.mail_error, "count": count}

    @app.get("/api/offers")
    def get_offers(include_expired: bool = False):
        return store.offers(include_expired)

    @app.get("/api/status")
    def get_status():
        return {"sources": store.source_status(cfg["stale_after_hours"])}

    @app.get("/api/version")
    def version():
        """running: this service. files: what is on disk now. newer: a release on GitHub, if there is a newer one."""
        files, newer = updates.installed(), worker.latest
        if not newer or updates.key(newer) <= updates.key(files):
            newer = None
        return {"running": running, "files": files, "newer": newer, "page": updates.page(newer) if newer else None}

    @app.get("/api/emails")
    def get_emails(outcome: Literal["unparsed", "ignored"] = "unparsed"):
        return store.emails(outcome)

    @app.post("/api/offers/{offer_id}/status", dependencies=[Depends(from_dashboard)])
    def set_status(offer_id: int, change: StatusChange):
        if not store.set_status(offer_id, change.status):
            raise HTTPException(404, "no such offer")
        return {"ok": True}

    @app.post("/api/emails/{gmail_id}/dismiss", dependencies=[Depends(from_dashboard)])
    def dismiss(gmail_id: str):
        if not store.dismiss_email(gmail_id):
            raise HTTPException(404, "no such email")
        return {"ok": True}

    @app.get("/")
    def dashboard():
        return FileResponse(STATIC / "dashboard.html")

    @app.get("/sites.js", include_in_schema=False)
    def sites():
        """The extension's own list, so each bank's address is written down only once."""
        return FileResponse(STATIC.parents[1] / "extension" / "config.js", media_type="text/javascript")

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app
