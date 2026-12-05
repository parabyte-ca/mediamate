"""People in the household, each with their own view of one shared watchlist.

* A show or movie is stored and downloaded once; people **follow** it. When two people
  follow it, both see it; when one stops, it stays for the other.
* No logins: each phone or browser remembers who is using it and sends ``X-Person``:
  a signed token ("<id>.<signature>") from ``select``, or a bare id from before tokens
  (accepted only while there are no kid or teen profiles).
* Age groups: adult, teen (16–17) and kid (under 16). Teens and kids are restricted
  (services/age.py). Once one exists, every adult has a PIN, and switching to an adult
  needs it, so a child can't just pick a parent's profile.
* Phone alerts about a show go to the devices of the people following it; system
  alerts (updates, disk space, organise reports) go to the owner's devices. Devices
  not yet linked to anyone get everything, as before."""
import hashlib
import hmac
import secrets
import threading
import time

from sqlalchemy.orm import Session

from ..models import Person, PushSubscription, Setting, WatchlistFollower, WatchlistItem

COLORS = ["#2563eb", "#db2777", "#16a34a", "#d97706", "#7c3aed", "#0891b2"]
HEADER = "x-person"
QUERY = "person"                     # for <img>/<video>/EventSource, which can't send headers
ADULT, TEEN, KID = "adult", "teen", "kid"
AGE_GROUPS = (ADULT, TEEN, KID)
RESTRICTED = (TEEN, KID)


def age_of(p: Person | None) -> str:
    g = getattr(p, "age_group", None) or ADULT
    return g if g in AGE_GROUPS else ADULT


_restricted_flag = False             # kept in step by refresh_restricted (startup, People changes)


def restricted_exist(db: Session) -> bool:
    return db.query(Person.id).filter(Person.age_group.in_(RESTRICTED)).first() is not None


def refresh_restricted(db: Session) -> bool:
    global _restricted_flag
    _restricted_flag = restricted_exist(db)
    return _restricted_flag


def restricted_cached() -> bool:
    """Whether kid or teen profiles exist, without asking the database (for the
    request gate's fast path)."""
    return _restricted_flag


# ── PINs ─────────────────────────────────────────────────────────────────────

def valid_pin(pin) -> str:
    pin = str(pin or "").strip()
    if not (pin.isdigit() and 4 <= len(pin) <= 8):
        raise ValueError("A PIN is 4 to 8 digits")
    return pin


def hash_pin(pin: str) -> str:
    salt = secrets.token_hex(8)
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode(), salt.encode(), 200_000).hex()
    return f"{salt}${digest}"


def check_pin(p: Person, pin) -> bool:
    if not p.pin_hash or "$" not in p.pin_hash:
        return False
    salt, digest = p.pin_hash.split("$", 1)
    got = hashlib.pbkdf2_hmac("sha256", str(pin or "").encode(), salt.encode(), 200_000).hex()
    return hmac.compare_digest(got, digest)


_fails: dict[int, list[float]] = {}
_fails_lock = threading.Lock()
MAX_TRIES, LOCK_S = 5, 300


def pin_locked(person_id: int) -> int:
    """Seconds left before another PIN try is allowed (0: allowed)."""
    with _fails_lock:
        recent = [t for t in _fails.get(person_id, []) if time.time() - t < LOCK_S]
        _fails[person_id] = recent
        return int(LOCK_S - (time.time() - recent[0])) + 1 if len(recent) >= MAX_TRIES else 0


def pin_failed(person_id: int) -> None:
    with _fails_lock:
        _fails.setdefault(person_id, []).append(time.time())


def pin_ok(person_id: int) -> None:
    with _fails_lock:
        _fails.pop(person_id, None)


# ── device tokens ────────────────────────────────────────────────────────────

def _secret(db: Session) -> str:
    row = db.get(Setting, "person_secret")
    if row is None or not row.value:
        row = row or Setting(key="person_secret")
        row.value = secrets.token_hex(32)
        db.merge(row)
        db.commit()
    return row.value


def _sig(db: Session, p: Person) -> str:
    # The age group and PIN are part of it: changing either signs every device out of it.
    msg = f"{p.id}:{age_of(p)}:{p.pin_hash or ''}".encode()
    return hmac.new(_secret(db).encode(), msg, hashlib.sha256).hexdigest()[:32]


def token_for(db: Session, p: Person) -> str:
    return f"{p.id}.{_sig(db, p)}"


def _from_raw(db: Session, raw: str | None) -> Person | None:
    raw = (raw or "").strip()
    if not raw:
        return None
    pid, _, sig = raw.partition(".")
    try:
        p = db.get(Person, int(pid))
    except (TypeError, ValueError):
        return None
    if p is None:
        return None
    if sig:
        return p if hmac.compare_digest(sig, _sig(db, p)) else None
    # A bare id (devices from before tokens): fine until there are kids or teens.
    return None if restricted_exist(db) else p


def ensure_owner(db: Session) -> Person:
    """The first person (the owner) exists, and follows anything nobody follows yet
    (everything, on the first start after the upgrade)."""
    owner = db.query(Person).filter(Person.is_owner.is_(True)).first()
    if owner is None:
        owner = db.query(Person).order_by(Person.id).first()
        if owner is None:
            owner = Person(name="Me", color=COLORS[0], is_owner=True)
            db.add(owner)
        owner.is_owner = True
        db.flush()
    followed = {w for (w,) in db.query(WatchlistFollower.watchlist_id).distinct()}
    for (wid,) in db.query(WatchlistItem.id):
        if wid not in followed:
            db.add(WatchlistFollower(person_id=owner.id, watchlist_id=wid))
    db.commit()
    return owner


def owner(db: Session) -> Person:
    return db.query(Person).filter(Person.is_owner.is_(True)).first() or ensure_owner(db)


def current(db: Session, request) -> Person | None:
    """Who this request is for (X-Person header or ?person=), or None if unknown."""
    if request is None:
        return None
    return _from_raw(db, request.headers.get(HEADER) or request.query_params.get(QUERY))


def level(db: Session, request) -> str:
    """adult, teen or kid for this request. A device that hasn't said who it is counts
    as a kid once kids or teens exist (clearing the app's storage mustn't unlock it)."""
    p = current(db, request)
    if p is not None:
        return age_of(p)
    return KID if restricted_exist(db) else ADULT


def adults_without_pin(db: Session, besides: int | None = None) -> list[str]:
    q = db.query(Person).filter(Person.age_group == ADULT, Person.pin_hash.is_(None))
    if besides is not None:
        q = q.filter(Person.id != besides)
    return [p.name for p in q.order_by(Person.id)]


def acting(db: Session, request) -> Person:
    """The person a new watchlist item is added for: this device's, else the owner."""
    return current(db, request) or owner(db)


def followers(db: Session, item_ids=None) -> dict[int, list[int]]:
    q = db.query(WatchlistFollower)
    if item_ids is not None:
        q = q.filter(WatchlistFollower.watchlist_id.in_(list(item_ids)))
    out: dict[int, list[int]] = {}
    for f in q.order_by(WatchlistFollower.person_id):
        out.setdefault(f.watchlist_id, []).append(f.person_id)
    return out


def followed_by(db: Session, person_id: int) -> set[int]:
    return {w for (w,) in db.query(WatchlistFollower.watchlist_id).filter(WatchlistFollower.person_id == person_id)}


def follow(db: Session, watchlist_id: int, person_id: int) -> bool:
    """True when this added a follower (False: already following)."""
    exists = db.query(WatchlistFollower).filter_by(watchlist_id=watchlist_id, person_id=person_id).first()
    if exists:
        return False
    db.add(WatchlistFollower(watchlist_id=watchlist_id, person_id=person_id))
    db.commit()
    return True


def unfollow(db: Session, watchlist_id: int, person_id: int) -> int:
    """Stop following; returns how many people still follow it."""
    db.query(WatchlistFollower).filter_by(watchlist_id=watchlist_id, person_id=person_id).delete()
    db.commit()
    return db.query(WatchlistFollower).filter_by(watchlist_id=watchlist_id).count()


def remove(db: Session, person: Person) -> None:
    """Remove someone (never the owner): what only they followed passes to the owner,
    and their devices go back to getting every alert."""
    if person.is_owner:
        raise ValueError("The owner can't be removed")
    boss = owner(db)
    for wid in followed_by(db, person.id):
        if db.query(WatchlistFollower).filter(WatchlistFollower.watchlist_id == wid,
                                              WatchlistFollower.person_id != person.id).count() == 0:
            db.add(WatchlistFollower(watchlist_id=wid, person_id=boss.id))
    db.query(WatchlistFollower).filter(WatchlistFollower.person_id == person.id).delete()
    db.query(PushSubscription).filter(PushSubscription.person_id == person.id).update({PushSubscription.person_id: None})
    db.delete(person)
    db.commit()


def recipients(db: Session, watchlist_id: int | None) -> set[int] | None:
    """Whose devices get an alert: the item's followers, or the owner for system
    alerts. None means every device (nobody set up yet)."""
    if db.query(Person.id).count() <= 1:
        return None                                          # one person: nothing to split
    if watchlist_id is None:
        return {owner(db).id}
    who = {p for (p,) in db.query(WatchlistFollower.person_id).filter(WatchlistFollower.watchlist_id == watchlist_id)}
    return who or {owner(db).id}


def out(p: Person) -> dict:
    url = None
    if p.avatar and p.avatar_at:
        url = f"/api/people/{p.id}/avatar?v={int(p.avatar_at.timestamp())}"
    return {"id": p.id, "name": p.name, "color": p.color or COLORS[(p.id - 1) % len(COLORS)],
            "is_owner": bool(p.is_owner), "avatar_url": url, "age_group": age_of(p),
            "has_pin": bool(p.pin_hash)}


MAX_AVATAR = 5 * 1024 * 1024
AVATAR_SIZE = 256


def make_avatar(data: bytes) -> bytes:
    """A 256×256 JPEG: upright (phone photos carry their rotation in EXIF), centre
    cropped to a square. Raises ValueError for anything that isn't an image."""
    import io
    from PIL import Image, ImageOps, UnidentifiedImageError
    if len(data) > MAX_AVATAR:
        raise ValueError("That picture is over 5 MB")
    try:
        img = Image.open(io.BytesIO(data))
        img = ImageOps.exif_transpose(img)
    except (UnidentifiedImageError, OSError):
        raise ValueError("That isn't a picture MediaMate can read. Use a JPG or PNG.")
    img = ImageOps.fit(img.convert("RGB"), (AVATAR_SIZE, AVATAR_SIZE), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=85)
    return buf.getvalue()
