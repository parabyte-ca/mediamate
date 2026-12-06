"""/api/people — who's in the household (each with their own watchlist view)."""
from datetime import datetime, timezone

from fastapi import APIRouter, Body, Depends, File, HTTPException, Request, Response, UploadFile
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import Person
from ..services import people

router = APIRouter()


@router.get("/people")
def list_people(db: Session = Depends(get_db)):
    people.ensure_owner(db)
    return [people.out(p) for p in db.query(Person).order_by(Person.id)]


@router.get("/people/me")
def who_am_i(request: Request, db: Session = Depends(get_db)):
    """This device's person (from its token) and what it may do."""
    people.ensure_owner(db)
    me = people.current(db, request)
    lvl = people.level(db, request)
    return {"person": people.out(me) if me else None, "level": lvl,
            "restricted": lvl != people.ADULT, "kids_exist": people.restricted_exist(db)}


@router.post("/people/{person_id}/select")
def select_person(person_id: int, body: dict = Body(default={}), db: Session = Depends(get_db)):
    """Use this device as someone. Kids and teens need nothing; an adult with a PIN needs
    it (5 wrong tries lock that profile for 5 minutes). Returns the device's token."""
    p = db.get(Person, person_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Not found")
    if people.age_of(p) == people.ADULT and p.pin_hash:
        wait = people.pin_locked(p.id)
        if wait:
            raise HTTPException(status_code=429, detail=f"Too many wrong PINs. Try again in {wait // 60 + 1} min.")
        if not people.check_pin(p, (body or {}).get("pin")):
            people.pin_failed(p.id)
            raise HTTPException(status_code=403, detail="That PIN isn't right")
        people.pin_ok(p.id)
    elif people.age_of(p) == people.ADULT and people.restricted_exist(db):
        raise HTTPException(status_code=403, detail=f"{p.name} needs a PIN first (Settings → People)")
    return {"token": people.token_for(db, p), "person": people.out(p)}


def _age(body: dict) -> str | None:
    if "age_group" not in body:
        return None
    g = str(body.get("age_group") or "")
    if g not in people.AGE_GROUPS:
        raise HTTPException(status_code=400, detail="Age group is adult, teen or kid")
    return g


def _need_adult_pins(db: Session, besides: int | None = None) -> None:
    missing = people.adults_without_pin(db, besides)
    if missing:
        raise HTTPException(status_code=400, detail=(
            "Give every adult a PIN first, so a child can't switch to their profile: " + ", ".join(missing)))


def _pin(body: dict) -> str | None:
    if not body.get("pin"):
        return None
    try:
        return people.valid_pin(body["pin"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


def _name(body: dict) -> str:
    name = str(body.get("name") or "").strip()[:40]
    if not name:
        raise HTTPException(status_code=400, detail="Give them a name")
    return name


@router.post("/people", status_code=201)
def add_person(body: dict = Body(...), db: Session = Depends(get_db)):
    people.ensure_owner(db)
    name = _name(body)
    if db.query(Person).filter(Person.name.ilike(name)).first():
        raise HTTPException(status_code=409, detail=f"{name} is already here")
    age = _age(body) or people.ADULT
    pin = _pin(body)
    if age in people.RESTRICTED:
        _need_adult_pins(db)
    elif people.restricted_exist(db) and not pin:
        raise HTTPException(status_code=400, detail="Adults need a PIN while there are kid or teen profiles")
    n = db.query(Person).count()
    p = Person(name=name, color=body.get("color") or people.COLORS[n % len(people.COLORS)], age_group=age,
               pin_hash=people.hash_pin(pin) if pin and age == people.ADULT else None)
    db.add(p)
    db.commit()
    people.refresh_restricted(db)
    return people.out(p)


@router.patch("/people/{person_id}")
def update_person(person_id: int, body: dict = Body(...), db: Session = Depends(get_db)):
    p = db.get(Person, person_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Not found")
    if "name" in body:
        p.name = _name(body)
    if body.get("color"):
        p.color = str(body["color"])[:16]
    age = _age(body)
    if age is not None and age != people.age_of(p):
        if p.is_owner and age != people.ADULT:
            raise HTTPException(status_code=400, detail="The owner is always an adult")
        if age in people.RESTRICTED:
            _need_adult_pins(db, besides=p.id)
            p.pin_hash = None                       # kids and teens don't have PINs
        elif people.restricted_exist(db) and not (p.pin_hash or body.get("pin")):
            raise HTTPException(status_code=400, detail="Give them a PIN when making them an adult")
        p.age_group = age
    pin = _pin(body)
    if pin:
        if people.age_of(p) != people.ADULT:
            raise HTTPException(status_code=400, detail="Only adults have a PIN")
        p.pin_hash = people.hash_pin(pin)
    elif body.get("clear_pin"):
        if people.restricted_exist(db):
            raise HTTPException(status_code=400, detail="Adults keep a PIN while there are kid or teen profiles")
        p.pin_hash = None
    db.commit()
    people.refresh_restricted(db)
    return people.out(p)


@router.delete("/people/{person_id}")
def remove_person(person_id: int, db: Session = Depends(get_db)):
    p = db.get(Person, person_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Not found")
    try:
        people.remove(db, p)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    people.refresh_restricted(db)
    return {"ok": True}


@router.post("/people/{person_id}/avatar")
async def set_avatar(person_id: int, file: UploadFile = File(...), db: Session = Depends(get_db)):
    p = db.get(Person, person_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Not found")
    try:
        p.avatar = people.make_avatar(await file.read(people.MAX_AVATAR + 1))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    p.avatar_at = datetime.now(timezone.utc).replace(tzinfo=None)
    db.commit()
    return people.out(p)


@router.delete("/people/{person_id}/avatar")
def remove_avatar(person_id: int, db: Session = Depends(get_db)):
    p = db.get(Person, person_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Not found")
    p.avatar = p.avatar_at = None
    db.commit()
    return people.out(p)


@router.get("/people/{person_id}/avatar")
def get_avatar(person_id: int, db: Session = Depends(get_db)):
    p = db.get(Person, person_id)
    if p is None or not p.avatar:
        raise HTTPException(status_code=404, detail="No picture")
    return Response(p.avatar, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=31536000"})
