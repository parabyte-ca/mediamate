"""Kid and teen profiles reach only Calendar, Watchlist, Browse and Search (titles).

Runs after the login check. Works out who the device is (people.level): a signed
person token, or, once kids or teens exist, "kid" for a device that hasn't said."""
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

from ..database import get_db
from ..services import age, people

_OPEN = ("/api/public/", "/api/auth/")


class RestrictMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        if request.method == "OPTIONS" or not path.startswith("/api/") or path.startswith(_OPEN):
            return await call_next(request)
        raw = request.headers.get(people.HEADER) or request.query_params.get(people.QUERY)
        if not raw and not people.restricted_cached():
            return await call_next(request)            # no kids or teens: everyone's an adult
        # The same database the routes use (tests swap it through get_db).
        gen = request.app.dependency_overrides.get(get_db, get_db)()
        db = next(gen)
        try:
            lvl = people.level(db, request)
            anonymous = people.current(db, request) is None
        finally:
            gen.close()
        if lvl != people.ADULT and not age.allowed(request.method, path):
            return JSONResponse({"detail": "That isn't available on this profile."}, status_code=403)
        if lvl != people.ADULT and anonymous and request.method != "GET" and not path.endswith("/select"):
            return JSONResponse({"detail": "Pick who you are first."}, status_code=403)
        request.state.age_level = lvl
        return await call_next(request)
