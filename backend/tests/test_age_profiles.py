"""Kid and teen profiles: PINs on adults, signed device tokens, the request gate, and
Mature titles hidden from under-16s."""
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import models  # noqa: F401
from app.database import Base, get_db
from app.models import Person, Setting, WatchlistItem
from app.services import age, people


@pytest.fixture
def env(tmp_path, monkeypatch):
    from app.main import app
    engine = create_engine(f"sqlite:///{tmp_path / 'a.db'}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    monkeypatch.setattr("app.database.SessionLocal", Session)

    def _db():
        db = Session()
        try:
            yield db
        finally:
            db.close()
    app.dependency_overrides[get_db] = _db
    c = TestClient(app)
    c.get("/api/people")                          # creates the owner ("Me")
    yield c, Session
    app.dependency_overrides.pop(get_db, None)
    engine.dispose()
    people._fails.clear()


def H(token):
    return {"X-Person": token}


def _kid_setup(c, age_group="kid"):
    assert c.patch("/api/people/1", json={"pin": "2468"}).status_code == 200
    kid = c.post("/api/people", json={"name": "Sam", "age_group": age_group})
    assert kid.status_code == 201, kid.text
    adult = c.post("/api/people/1/select", json={"pin": "2468"}).json()["token"]
    child = c.post(f"/api/people/{kid.json()['id']}/select", json={}).json()["token"]
    return adult, child, kid.json()["id"]


def test_kids_need_every_adult_to_have_a_pin_first(env):
    c, _ = env
    r = c.post("/api/people", json={"name": "Sam", "age_group": "kid"})
    assert r.status_code == 400 and "Me" in r.json()["detail"]
    assert c.patch("/api/people/1", json={"pin": "12"}).status_code == 400          # too short
    assert c.patch("/api/people/1", json={"pin": "2468"}).json()["has_pin"] is True
    assert c.post("/api/people", json={"name": "Sam", "age_group": "kid"}).status_code == 201
    # from now on only an adult (with their PIN) manages People
    assert c.post("/api/people", json={"name": "T", "pin": "1357"}).status_code == 403
    a = H(c.post("/api/people/1/select", json={"pin": "2468"}).json()["token"])
    # a new adult needs a PIN, the owner can't become a kid, adults keep their PIN
    assert c.post("/api/people", json={"name": "T"}, headers=a).status_code == 400
    assert c.post("/api/people", json={"name": "T", "pin": "1357"}, headers=a).status_code == 201
    assert c.patch("/api/people/1", json={"age_group": "kid"}, headers=a).status_code == 400
    assert c.patch("/api/people/1", json={"clear_pin": True}, headers=a).status_code == 400


def test_adults_need_their_pin_and_wrong_tries_lock(env):
    c, _ = env
    _kid_setup(c)
    assert c.post("/api/people/1/select", json={}).status_code == 403             # a wrong try too
    for _ in range(3):
        assert c.post("/api/people/1/select", json={"pin": "0000"}).status_code == 403
    assert c.post("/api/people/1/select", json={"pin": "0000"}).status_code == 403
    assert c.post("/api/people/1/select", json={"pin": "2468"}).status_code == 429    # locked now
    people._fails.clear()
    tok = c.post("/api/people/1/select", json={"pin": "2468"}).json()["token"]
    me = c.get("/api/people/me", headers=H(tok)).json()
    assert me["person"]["id"] == 1 and me["level"] == "adult" and not me["restricted"]


def test_tokens_cant_be_forged_or_reused_after_a_pin_change(env):
    c, _ = env
    adult, child, kid_id = _kid_setup(c)
    assert c.get("/api/people/me", headers=H("1")).json()["level"] == "kid"            # bare id: no longer
    assert c.get("/api/people/me", headers=H("1.deadbeef")).json()["level"] == "kid"   # forged
    assert c.get("/api/people/me").json()["level"] == "kid"                            # nobody: kid
    assert c.get("/api/people/me", headers=H(child)).json()["level"] == "kid"
    c.patch("/api/people/1", json={"pin": "9999"}, headers=H(adult))
    assert c.get("/api/people/me", headers=H(adult)).json()["level"] == "kid"          # signed out


def test_without_kid_profiles_nothing_changes(env):
    c, _ = env
    assert c.get("/api/people/me", headers=H("1")).json()["level"] == "adult"
    assert c.get("/api/settings").status_code == 200
    assert c.post("/api/people/1/select", json={}).status_code == 200                  # no PIN needed


@pytest.mark.parametrize("group", ["kid", "teen"])
def test_restricted_profiles_only_reach_their_pages(env, group):
    c, _ = env
    adult, child, _ = _kid_setup(c, group)
    for path in ("/api/settings", "/api/media/files", "/api/activity", "/api/insights",
                 "/api/admin/updates", "/api/search?q=x", "/api/search/music?q=xx", "/api/paths",
                 "/api/browse/music", "/api/music/library/albums", "/api/events"):
        assert c.get(path, headers=H(child)).status_code == 403, path
    assert c.delete("/api/watchlist/1", headers=H(child)).status_code == 403
    assert c.post("/api/people", json={"name": "X"}, headers=H(child)).status_code == 403
    assert c.patch("/api/people/1", json={"pin": "1111"}, headers=H(child)).status_code == 403
    for path in ("/api/watchlist", "/api/people", "/api/people/me", "/api/calendar"):
        assert c.get(path, headers=H(child)).status_code == 200, path
    assert c.get("/api/settings", headers=H(adult)).status_code == 200
    # a device that hasn't said who it is can look, but can't add
    assert c.post("/api/watchlist/from-tmdb", json={"tmdb_id": 5}).status_code == 403


def _items(Session):
    with Session() as db:
        db.add_all([WatchlistItem(title="Bluey", search_query="bluey", audience="general"),
                    WatchlistItem(title="The Boys", search_query="the boys", audience="mature"),
                    WatchlistItem(title="Heat", search_query="heat", kind="movie", audience="mature")])
        db.commit()
        return {w.title: w.id for w in db.query(WatchlistItem)}


def test_kids_dont_see_mature_items_but_teens_do(env):
    c, Session = env
    ids = _items(Session)
    adult, kid, _ = _kid_setup(c, "kid")
    tid = c.post("/api/people", json={"name": "Alex", "age_group": "teen"}, headers=H(adult)).json()["id"]
    teen = c.post(f"/api/people/{tid}/select", json={}).json()["token"]
    seen = lambda tok: {w["title"] for w in c.get("/api/watchlist?who=all", headers=H(tok)).json()}
    assert seen(kid) == {"Bluey"}
    assert seen(teen) == {"Bluey", "The Boys", "Heat"}
    assert c.get(f"/api/watchlist/{ids['The Boys']}/episodes", headers=H(kid)).status_code == 404
    assert c.get(f"/api/watchlist/{ids['Bluey']}/episodes", headers=H(kid)).status_code == 200
    assert c.post(f"/api/watchlist/{ids['Heat']}/follow", headers=H(kid)).status_code == 404
    assert c.post(f"/api/watchlist/{ids['Bluey']}/follow", headers=H(kid)).status_code == 200


def test_a_kid_cant_add_a_mature_movie(env, monkeypatch):
    c, Session = env
    _, kid, _ = _kid_setup(c)
    with Session() as db:
        db.add(Setting(key="tmdb_api_key", value="a" * 32))
        db.commit()
    movie = {"id": 9, "title": "Heat", "release_date": "1995-12-15", "poster_path": None, "overview": ""}
    monkeypatch.setattr(age, "mature_item", lambda db, item, lookup=False: item.title == "Heat")
    with patch("app.services.tmdb.movie", new=AsyncMock(return_value=movie)), \
         patch("app.services.tmdb.release_info", new=AsyncMock(return_value=("1996-01-01", "digital"))):
        r = c.post("/api/watchlist/from-tmdb", json={"tmdb_id": 9, "download_path_id": 3}, headers=H(kid))
    assert r.status_code == 403, r.text
    with Session() as db:
        assert db.query(WatchlistItem).count() == 0                       # removed again


def test_browse_hides_mature_titles_from_kids(env, monkeypatch):
    c, _ = env
    adult, kid, _ = _kid_setup(c)
    shows = [{"tvmaze_id": 1, "name": "Bluey", "premiered": "2018-10-01"},
             {"tvmaze_id": 2, "name": "The Boys", "premiered": "2019-07-26"}]
    monkeypatch.setattr("app.services.browse.airing_shows", AsyncMock(side_effect=lambda *a: [dict(s) for s in shows]))
    monkeypatch.setattr(age, "title_ok", lambda db, kind, title, year, lookup: title != "The Boys")
    names = lambda tok: [s["name"] for s in c.get("/api/browse", headers=H(tok)).json()["shows"]]
    assert names(kid) == ["Bluey"]
    assert names(adult) == ["Bluey", "The Boys"]


def test_allowlist_is_exact():
    assert age.allowed("GET", "/api/watchlist")
    assert age.allowed("POST", "/api/watchlist/12/follow")
    assert not age.allowed("DELETE", "/api/watchlist/12")
    assert not age.allowed("GET", "/api/watchlist/folder-review")
    assert not age.allowed("GET", "/api/browse/music")
    assert not age.allowed("POST", "/api/people")
