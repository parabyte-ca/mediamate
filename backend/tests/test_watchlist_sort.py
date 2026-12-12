"""GET /watchlist reports when each item last had something downloaded (for sorting)."""
from datetime import datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import models  # noqa: F401
from app.database import Base, get_db
from app.models import DownloadHistory, MusicAlbum, WatchlistEpisode, WatchlistItem
from app.routers import watchlist


@pytest.fixture
def Session(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 's.db'}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    yield sessionmaker(bind=engine)
    engine.dispose()


@pytest.fixture
def client(Session):
    app = FastAPI()
    app.include_router(watchlist.router, prefix="/api")

    def _override():
        s = Session()
        try:
            yield s
        finally:
            s.close()
    app.dependency_overrides[get_db] = _override
    return TestClient(app)


def _item(db, title, kind="tv", **kw):
    w = WatchlistItem(kind=kind, title=title, search_query=title, season=1, episode=1, **kw)
    db.add(w)
    db.commit()
    return w


def test_last_downloaded_takes_the_latest_of_every_source(Session, client):
    db = Session()
    show = _item(db, "Show")
    movie = _item(db, "Movie", kind="movie", completed_at=datetime(2026, 3, 1))
    artist = _item(db, "Artist", kind="artist", mbid="m1")
    never = _item(db, "Never")
    db.add_all([
        WatchlistEpisode(watchlist_id=show.id, season=1, episode=1, downloaded_at=datetime(2026, 1, 1)),
        WatchlistEpisode(watchlist_id=show.id, season=1, episode=2, downloaded_at=datetime(2026, 5, 1)),
        DownloadHistory(name="Movie.2026", source="watchlist", watchlist_id=movie.id,
                        status="completed", completed_at=datetime(2026, 2, 1)),
        DownloadHistory(name="Show.S01E03", source="watchlist", watchlist_id=show.id,
                        status="downloading", completed_at=None),
        MusicAlbum(watchlist_id=artist.id, mbid="a1", title="LP", status="done",
                   completed_at=datetime(2026, 4, 1)),
    ])
    db.commit()
    ids = {k: v.id for k, v in (("show", show), ("movie", movie), ("artist", artist), ("never", never))}
    db.close()

    rows = {r["id"]: r for r in client.get("/api/watchlist?who=all").json()}
    assert rows[ids["show"]]["last_downloaded"].startswith("2026-05-01")
    assert rows[ids["movie"]]["last_downloaded"].startswith("2026-03-01")   # the movie's own finish wins
    assert rows[ids["artist"]]["last_downloaded"].startswith("2026-04-01")
    assert rows[ids["never"]]["last_downloaded"] is None
