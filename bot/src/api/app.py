"""
HTTP API for the Telegram Mini App and the website.
"""

import json
import logging
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import UUID

from aiogram import Bot
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlmodel import col, select

import db
import timezones
from configs import rehearsal
from configs.notify import NotifyConfig
from configs.webapp import WebAppConfig
from db import new_db_session
from db.models import Letter, Media, MediaType, User, Wish
from handlers.referral import parse_ref_code, ref_code
from repos.media.sqlmodel import SQLModelMediaRepository
from repos.user.sqlmodel import SQLModelUserRepository
from repos.wish.sqlmodel import SQLModelWishRepository
from services import accounts, creators, debug, email, google, mandarins, push, shop
from services import rehearsal as runs
from services.delivery import (
    REACTIONS,
    DeliveryDTO,
    DeliveryError,
    DeliveryService,
    current_season_year,
    season_start,
)
from services.feedback import notify_author
from services.notify import AiogramNotifyService
from services.tree import BALL_COLORS, BALL_PATTERNS, build_tree
from services.user import UserService
from services.wish import WishMediaData, WishService

from . import accounts as accounts_api
from . import auth
from . import rehearsal as rehearsal_api
from .deps import BOT_TOKEN, CurrentPrincipal, RegisteredUser
from .media import (
    check_media_token,
    media_type_by_mime,
    media_url,
    ranged_response,
    sniff_mime,
)

log = logging.getLogger(__name__)

MAX_MEDIA_SIZE = 10 * 2**20
MAX_MEDIA_PER_WISH = 5
MAX_WISHES_PER_SEASON = 10


user_service = UserService(user_repo_type=SQLModelUserRepository)
wish_service = WishService(
    user_repo_type=SQLModelUserRepository,
    wish_repo_type=SQLModelWishRepository,
    media_repo_type=SQLModelMediaRepository,
)
delivery_service = DeliveryService(wish_service=wish_service, wish_repo_type=SQLModelWishRepository)

state: dict = {}


@asynccontextmanager
async def lifespan(_: FastAPI):
    await db.setup_relations()
    await shop.seed_catalog()
    if not rehearsal.NAME:
        await creators.seed(current_season_year())
    bot = Bot(token=BOT_TOKEN, default=DefaultBotProperties(parse_mode=ParseMode.MARKDOWN))
    state["bot"] = bot
    state["bot_username"] = (await bot.me()).username
    state["notify"] = AiogramNotifyService(
        bot=bot, reciever_tg_ids=NotifyConfig().wish_validate_tg_ids
    )
    yield
    await bot.session.close()


app = FastAPI(
    title="Secret Santa API",
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)


# ====== Auth: see api/accounts.py ====== #
app.include_router(accounts_api.router)
app.include_router(rehearsal_api.router)


# ====== Public ====== #
CSP_REPORTS_PER_MINUTE = 30
_csp_reports: list[float] = []


@app.post("/api/csp-report", status_code=204)
async def csp_report(request: Request) -> None:
    """
    What the Content-Security-Policy (Caddyfile, report-only for now) would block: logged,
    a few a minute at most (anyone can post here)
    """
    now = time.monotonic()
    _csp_reports[:] = [t for t in _csp_reports if now - t < 60]
    if len(_csp_reports) >= CSP_REPORTS_PER_MINUTE:
        return None
    _csp_reports.append(now)
    body = (await request.body())[:2048]
    try:
        report = json.loads(body).get("csp-report", {})
        summary = {
            key: str(report.get(key, ""))[:300]
            for key in ("violated-directive", "blocked-uri", "source-file", "line-number")
        }
    except (ValueError, AttributeError):
        summary = {"raw": body[:300].decode(errors="replace")}
    log.warning("CSP report: %s", summary)


@app.get("/api/config")
async def config() -> dict:
    return {
        "bot_username": state.get("bot_username"),
        "reactions": REACTIONS,
        "timezones": timezones.ALL_TIMEZONES,
        "ball_colors": BALL_COLORS,
        "ball_patterns": BALL_PATTERNS,
        "rewards": mandarins.REWARDS,
        # Ways to sign in besides Telegram (empty / false: hidden)
        "google_client_id": google.client_id(),
        "email_login": email.enabled(),
        "vapid_public_key": push.public_key(),
    }


@app.get("/api/stats")
async def stats() -> dict:
    return await delivery_service.stats()


# ====== Profile ====== #
def new_year_moment(tz: str, now: datetime | None = None) -> datetime:
    """The closest (or current, during 1 January) New Year midnight in UTC"""
    local = timezones.local_now(tz, now)
    year = local.year if (local.month == 1 and local.day == 1) else local.year + 1
    offset = timedelta(minutes=timezones.offset_minutes(tz))
    return datetime(year, 1, 1, tzinfo=UTC) - offset


async def gift_schedule(user: User) -> dict:
    tz = user.timezone
    if not timezones.is_valid(tz) or (rehearsal.NAME and not rehearsal.allowed(user.telegram_id)):
        return {"new_year_at": None}
    if not rehearsal.NAME:
        return {"new_year_at": new_year_moment(tz)}
    plan = await runs.scheduled()
    if not plan:
        return {"new_year_at": None}
    return {"new_year_at": runs.start_time(plan, tz), "local_start": plan.timezone == runs.LOCAL}


def invite_link(user_id: UUID) -> str | None:
    if username := state.get("bot_username"):
        return f"https://t.me/{username}?start={ref_code(user_id)}"
    if url := WebAppConfig().url_for():
        return f"{url}?ref={ref_code(user_id)}"
    return None


async def me_payload(principal: auth.Principal, user: User | None) -> dict:
    if not user:
        return {"registered": False, "first_name": principal.first_name}
    if user.deleted_at:
        # Only what the restore page needs
        return {
            "registered": True,
            "deleted": True,
            "purge_at": accounts.aware(user.deleted_at) + accounts.PURGE_AFTER,
            "first_name": principal.first_name or user.name,
            "signed_in_with": principal.kind,
            "fresh": principal.is_fresh(),
        }
    friends = await delivery_service.invited_count(user.id)
    async with new_db_session() as session:
        came = await shop.invited_count(session, user.id)
    return {
        "registered": True,
        "first_name": principal.first_name or user.name,
        "timezone": user.timezone,
        **await gift_schedule(user),
        "rehearsal": rehearsal.allowed(user.telegram_id),
        "manage_rehearsal": rehearsal_api.can_manage(principal),
        "invite_link": invite_link(user.id),
        # Friends who count (wrote an approved wish) and those who came but haven't yet
        "invited": friends,
        "invited_pending": max(0, came - friends),
        # The debug panel on the tree: DEBUG_TOOLS=1 and an admin only
        "debug": bool(user.telegram_id and debug.allowed(user.telegram_id)),
        # Settings: ways to sign in and notification channels
        "signed_in_with": principal.kind,
        "identities": {
            "telegram": user.telegram_id is not None,
            "email": user.email,
            "google": user.google_id is not None,
        },
        "notify": accounts.channels(user),
        # Signed in recently enough to change the ways into the account (api/deps.py FreshUser)
        "fresh": principal.is_fresh(),
        "push_devices": await push.count(user.id),
    }


@app.get("/api/me")
async def me(principal: CurrentPrincipal) -> dict:
    return await me_payload(principal, await accounts.get_user(principal))


class ProfileIn(BaseModel):
    timezone: str
    ref: str | None = None
    # Language of the interface (for letters and pushes of those who came not from Telegram)
    language: str | None = Field(default=None, max_length=8)


@app.put("/api/me")
async def save_profile(principal: CurrentPrincipal, body: ProfileIn) -> dict:
    if not timezones.is_valid(body.timezone):
        raise HTTPException(status_code=422, detail="Unknown timezone")

    user = await accounts.get_user(principal)
    if user and user.deleted_at:
        raise HTTPException(status_code=403, detail="account_deleted")
    if user:
        await user_service.edit_timezone(user.id, body.timezone)
    else:
        await accounts.register(
            principal,
            timezone=body.timezone,
            language=(principal.language_code or body.language or "")[:8] or None,
            referrer_id=parse_ref_code(body.ref or principal.start_param),
        )
    return await me(principal)


# ====== Wishes ====== #
async def media_of(wish_ids: list[UUID]) -> dict[UUID, list[dict]]:
    """Media list (without bytes) of the wishes"""
    result: dict[UUID, list[dict]] = {wish_id: [] for wish_id in wish_ids}
    if not wish_ids:
        return result
    async with new_db_session() as session:
        rows = (
            await session.execute(
                select(Media.id, Media.wish_id, Media.type)
                .where(col(Media.wish_id).in_(wish_ids))
                .order_by(col(Media.id))
            )
        ).all()
    for media_id, wish_id, media_type in rows:
        result[wish_id].append(
            {"id": media_id, "type": media_type, "url": media_url(media_id, BOT_TOKEN)}
        )
    return result


@app.get("/api/wishes")
async def my_wishes(user: RegisteredUser) -> list[dict]:
    async with new_db_session() as session:
        wishes = (
            await session.scalars(
                select(Wish).where(Wish.author_id == user.id).order_by(col(Wish.timestamp).desc())
            )
        ).all()

    ids = [w.id for w in wishes]
    media = await media_of(ids)
    feedback = await delivery_service.feedback(ids)
    return [
        {
            "id": w.id,
            "text": w.text,
            "timestamp": w.timestamp,
            "status": w.valid_status,
            "media": media[w.id],
            "feedback": feedback[w.id],
        }
        for w in wishes
    ]


@app.post("/api/wishes", status_code=201)
async def new_wish(
    user: RegisteredUser,
    text: str = Form(min_length=8, max_length=4096),
    files: list[UploadFile] = File(default=[]),
    ball_color: str | None = Form(default=None),
    ball_pattern: str | None = Form(default=None),
) -> dict:
    if len(files) > MAX_MEDIA_PER_WISH:
        raise HTTPException(status_code=422, detail=f"Max {MAX_MEDIA_PER_WISH} files")

    if ball_color not in (None, *BALL_COLORS) or ball_pattern not in (None, *BALL_PATTERNS):
        raise HTTPException(status_code=422, detail="Unknown ball look")

    year = current_season_year()
    async with new_db_session() as session:
        count = await session.scalar(
            select(func.count(col(Wish.id)))
            .where(Wish.author_id == user.id)
            .where(col(Wish.timestamp) >= season_start(year))
        )
    if (count or 0) >= MAX_WISHES_PER_SEASON:
        raise HTTPException(status_code=429, detail="Too many wishes")

    media: list[WishMediaData] = []
    for file in files:
        data = await file.read(MAX_MEDIA_SIZE + 1)
        if len(data) > MAX_MEDIA_SIZE:
            raise HTTPException(status_code=413, detail="File is too large")
        media_type = media_type_by_mime(file.content_type or "")
        if not media_type:
            raise HTTPException(status_code=415, detail=f"Unsupported file: {file.content_type}")
        media.append({"data": data, "type": media_type})

    wish_id = await wish_service.new_wish(
        author_id=user.id,
        text=text.strip(),
        media=media,
        ball_color=ball_color,
        ball_pattern=ball_pattern,
    )

    if wish := await wish_service.get_one(wish_id):
        try:
            await state["notify"].new_wish_to_check(wish)
        except Exception:
            log.exception("Failed to send wish to moderation")
    return {"id": wish_id}


@app.delete("/api/wishes/{wish_id}", status_code=204)
async def delete_wish(wish_id: UUID, user: RegisteredUser) -> None:
    async with new_db_session() as session:
        wish = await session.get(Wish, wish_id)
        delivered = await session.scalar(
            select(func.count(col(Letter.id))).where(Letter.wish_id == wish_id)
        )
    if not wish or wish.author_id != user.id:
        raise HTTPException(status_code=404)
    if delivered:
        raise HTTPException(status_code=409, detail="Wish is already delivered")
    await wish_service.delete(wish_id)


# ====== Tree & mandarins ====== #
@app.get("/api/tree")
async def tree(user: RegisteredUser) -> dict:
    return (await build_tree(user.id, delivery_service)).model_dump(mode="json")


@app.get("/api/mandarins")
async def mandarins_history(user: RegisteredUser) -> dict:
    async with new_db_session() as session:
        return {
            "balance": await mandarins.balance(session, user.id),
            "history": [
                {"amount": tx.amount, "reason": tx.reason, "created_at": tx.created_at}
                for tx in await mandarins.history(session, user.id)
            ],
        }


# ====== Shop ====== #
SHOP_ERRORS: dict[type[shop.ShopError], int] = {
    shop.UnknownItem: 404,
    shop.NotForSale: 403,
    shop.NotOwned: 403,
    shop.AlreadyOwned: 409,
    shop.NotEnoughMandarins: 402,
    shop.InvalidPlacement: 400,
}


def shop_http_error(err: shop.ShopError) -> HTTPException:
    return HTTPException(status_code=SHOP_ERRORS.get(type(err), 400), detail=str(err))


class BuyIn(BaseModel):
    item: str


class PlaceIn(BaseModel):
    item: str
    pad: int | None = None
    # Which copy of the figure: the one standing on this place (absent: a spare copy)
    from_pad: int | None = None


@app.get("/api/shop")
async def shop_items(user: RegisteredUser) -> dict:
    return (await shop.shop_payload(user.id)).model_dump(mode="json")


@app.post("/api/shop/buy")
async def shop_buy(body: BuyIn, user: RegisteredUser) -> dict:
    try:
        bonus = await shop.buy(user.id, body.item)
    except shop.ShopError as err:
        raise shop_http_error(err) from err
    return {**(await shop.shop_payload(user.id)).model_dump(mode="json"), "bonus": bonus}


@app.put("/api/shop/place")
async def shop_place(body: PlaceIn, user: RegisteredUser) -> dict:
    try:
        await shop.place(user.id, body.item, body.pad, body.from_pad)
    except shop.ShopError as err:
        raise shop_http_error(err) from err
    return (await shop.shop_payload(user.id)).model_dump(mode="json")


# ====== Debug (DEBUG_TOOLS=1) ====== #
class DebugIn(BaseModel):
    # Festive level to show (1..10); null gives the real one back; absent: unchanged
    level: int | None = Field(default=-1, ge=-1, le=10)
    mandarins: int | None = Field(default=None, ge=0, le=1_000_000)


@app.put("/api/debug")
async def debug_state(body: DebugIn, user: RegisteredUser) -> dict:
    """Development only: set the level and the balance without touching anything else"""
    if not (user.telegram_id and debug.allowed(user.telegram_id)):
        raise HTTPException(status_code=404)
    if body.level != -1:
        if body.level == 0:
            raise HTTPException(status_code=422, detail="level is 1..10 or null")
        debug.force_level(user.id, body.level)
    if body.mandarins is not None:
        async with new_db_session() as session:
            await debug.set_balance(session, user.id, body.mandarins)
            await session.commit()
    return (await build_tree(user.id, delivery_service)).model_dump(mode="json")


# ====== Gifts ====== #
async def delivery_out(delivery: DeliveryDTO) -> dict:
    """A gift box: the creators' letter on top, then letters from participants"""
    media = await media_of([letter.wish.id for letter in delivery.letters if letter.wish])
    letters = []
    for letter in delivery.letters:
        wish = None
        if letter.wish:
            wish = {"text": letter.wish.text, "media": media[letter.wish.id]}
        letters.append(
            {
                "id": letter.id,
                "creators": letter.creators_text.model_dump() if letter.creators_text else None,
                "wish": wish,
                "reaction": letter.reaction,
                "reply": letter.reply,
                "erased": letter.erased,
            }
        )
    return {
        "id": delivery.id,
        "year": delivery.year,
        "opened_at": accounts.aware(delivery.opened_at) if delivery.opened_at else None,
        "letters": letters,
    }


@app.get("/api/gift")
async def gift(user: RegisteredUser) -> dict:
    """Current gift: ``waiting`` (New Year hasn't come), ``ready`` or ``opened``"""
    if rehearsal.NAME and not rehearsal.allowed(user.telegram_id):
        return {"status": "closed"}
    delivery = await delivery_service.current(user.id)
    if not delivery:
        schedule = await gift_schedule(user)
        target = schedule["new_year_at"]
        if rehearsal.NAME and target and datetime.now(UTC) >= target + runs.WINDOW:
            return {"status": "closed"}
        return {"status": "waiting", **schedule}
    if not delivery.opened_at:
        return {"status": "ready"}
    return {"status": "opened", "delivery": await delivery_out(delivery)}


@app.post("/api/gift/open")
async def open_gift(user: RegisteredUser) -> dict:
    delivery = await delivery_service.open(user.id)
    if not delivery:
        raise HTTPException(status_code=409, detail="New Year hasn't come yet")
    return {"status": "opened", "delivery": await delivery_out(delivery)}


@app.get("/api/inbox")
async def inbox(user: RegisteredUser) -> list[dict]:
    return [await delivery_out(d) for d in await delivery_service.inbox(user.id)]


class ReactionIn(BaseModel):
    reaction: str | None = None
    reply: str | None = Field(default=None, max_length=1024)


@app.post("/api/inbox/{letter_id}/react")
async def react(letter_id: UUID, body: ReactionIn, user: RegisteredUser) -> dict:
    try:
        result = await delivery_service.react(
            user.id,
            letter_id=letter_id,
            reaction=body.reaction,
            reply=body.reply,
        )
    except DeliveryError as err:
        raise HTTPException(status_code=422, detail=str(err)) from err
    await notify_author(bot=state["bot"], result=result)
    return {"reaction": result.reaction, "reply": result.reply}


# ====== Media ====== #
@app.get("/api/media/{media_id}")
async def media(media_id: UUID, t: str, request: Request):
    if not check_media_token(media_id, t, BOT_TOKEN):
        raise HTTPException(status_code=403)
    async with new_db_session() as session:
        item = await session.get(Media, media_id)
    if not item:
        raise HTTPException(status_code=404)
    return ranged_response(request, item.data, sniff_mime(item.data, MediaType(item.type)))
