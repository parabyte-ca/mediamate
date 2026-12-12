"""Watchlist items that have downloaded: last_downloaded (sort), purge, and clean deletes."""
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


def test_purge_removes_finished_movies_and_ended_shows_only(Session, client):
    db = Session()
    done_movie = _item(db, "Done Movie", kind="movie", completed_at=datetime(2026, 3, 1))
    pinned = _item(db, "Pinned Movie", kind="movie", completed_at=datetime(2026, 3, 1), keep=True)
    waiting = _item(db, "Waiting Movie", kind="movie", release_date="2099-01-01")
    ended = _item(db, "Ended Show", show_status="Ended")
    ended_none = _item(db, "Ended Nothing", show_status="Ended")
    running = _item(db, "Running Show", show_status="Running")
    artist = _item(db, "Artist", kind="artist", mbid="m1")
    db.add_all([
        WatchlistEpisode(watchlist_id=ended.id, season=1, episode=1, downloaded_at=datetime(2026, 1, 1)),
        WatchlistEpisode(watchlist_id=running.id, season=1, episode=1, downloaded_at=datetime(2026, 1, 1)),
        MusicAlbum(watchlist_id=artist.id, mbid="a1", title="LP", status="done", completed_at=datetime(2026, 4, 1)),
    ])
    db.commit()
    gone = {done_movie.id, ended.id}
    stay = {pinned.id, waiting.id, ended_none.id, running.id, artist.id}
    db.close()

    assert {r["id"] for r in client.get("/api/watchlist/purgeable").json()} == gone
    r = client.post("/api/watchlist/purge-downloaded").json()
    assert r["removed"] == 2 and set(r["titles"]) == {"Done Movie", "Ended Show"}
    left = {row["id"] for row in client.get("/api/watchlist?who=all").json()}
    assert left == stay
    db = Session()
    assert db.query(WatchlistEpisode).filter(WatchlistEpisode.watchlist_id == ended.id).count() == 0
    db.close()


def test_startup_clears_orphaned_episode_and_follower_rows(tmp_path):
    from sqlalchemy import text
    from app.migrations import run_migrations
    engine = create_engine(f"sqlite:///{tmp_path / 'o.db'}")
    run_migrations(engine)
    with engine.connect() as c:
        c.execute(text("INSERT INTO watchlist_episodes (watchlist_id, season, episode, downloaded_at) VALUES (999, 1, 1, '2026-01-01')"))
        c.execute(text("INSERT INTO people (id, name) VALUES (1, 'Me')"))
        c.execute(text("INSERT INTO watchlist_followers (person_id, watchlist_id) VALUES (1, 999)"))
        c.commit()
    run_migrations(engine)
    with engine.connect() as c:
        assert c.execute(text("SELECT COUNT(*) FROM watchlist_episodes")).scalar() == 0
        assert c.execute(text("SELECT COUNT(*) FROM watchlist_followers")).scalar() == 0
    engine.dispose()
