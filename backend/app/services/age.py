"""What kid and teen profiles may reach, and what kids (under 16) may see.

Teens and kids get Calendar, Watchlist, Browse and Search (titles only: no torrent
results, music or library), can add shows and movies and follow or unfollow them, and
nothing else. The rules are enforced here on the server, not just hidden in the app.

Kids also never see anything MediaMate would put in a Mature folder: the same decision
as organising (services/folders.item_audience / services/ratings.audience), so R,
NC-17, TV-MA, PG-13 horror and your per-title Mature choices are hidden, and a title
with no rating counts as Mature. Teens see Mature titles; adult content (protected
folders such as Bellesa) only ever appears in the Library, Activity and torrent search,
which teens can't open.
"""
import re

from sqlalchemy.orm import Session

from . import people

# (method, path) a restricted profile may use. Everything else under /api is refused.
_ALLOWED = [(m, re.compile(p)) for m, p in (
    ("GET", r"/api/people"),
    ("GET", r"/api/people/me"),
    ("GET", r"/api/people/\d+/avatar"),
    ("POST", r"/api/people/\d+/select"),
    ("GET", r"/api/onboarding/status"),
    ("GET", r"/api/watchlist"),
    ("GET", r"/api/watchlist/\d+/(guide|episodes)"),
    ("POST", r"/api/watchlist/from-(tvmaze|tmdb)"),
    ("POST", r"/api/watchlist/\d+/(follow|unfollow)"),
    ("GET", r"/api/calendar"),
    ("GET", r"/api/browse"),
    ("GET", r"/api/browse/movies"),
)]


def allowed(method: str, path: str) -> bool:
    path = path.rstrip("/") or "/"
    return any(m == method and rx.fullmatch(path) for m, rx in _ALLOWED)


def is_kid(level: str) -> bool:
    return level == people.KID


# ── what kids may see ───────────────────────────────────────────────────────

def mature_item(db: Session, item, lookup: bool = False) -> bool:
    from . import organise, ratings
    from .folders import item_audience
    kind = item.kind or "tv"
    if kind not in ("tv", "movie"):
        return False                                   # music artists: no age rating
    if organise.mature_folders_set(organise.get_settings(db)):
        aud = item_audience(db, item, lookup=lookup)[0]
    else:                                              # no Mature folders: the rating alone decides
        aud = ratings.audience(db, "movie" if kind == "movie" else "episode", item.title,
                               getattr(item, "year", None), watchlist_item=item, lookup=lookup)[0]
    return aud == ratings.MATURE


def hidden_items(db: Session) -> set[int]:
    """Watchlist items a kid doesn't see."""
    from ..models import WatchlistItem
    return {i.id for i in db.query(WatchlistItem).all() if mature_item(db, i)}


LOOKUPS = 25          # rating lookups per list; titles past that with no rating yet are hidden


def title_ok(db: Session, kind: str, title: str, year: int | None, lookup: bool) -> bool:
    from .ratings import GENERAL, audience
    return audience(db, "movie" if kind == "movie" else "episode", title, year, lookup=lookup)[0] == GENERAL


def filter_titles(db: Session, kind: str, rows: list[dict], name_key: str, year_of) -> list[dict]:
    """Browse/Search titles a kid may see. Runs rating lookups: call off the event loop."""
    out = []
    for n, r in enumerate(rows):
        if title_ok(db, kind, r.get(name_key) or "", year_of(r), lookup=n < LOOKUPS):
            out.append(r)
    return out
