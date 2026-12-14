"""The test midnight survives restarts. A new named database starts a clean run."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func
from sqlalchemy.exc import IntegrityError
from sqlmodel import col, select

import timezones
from configs import rehearsal
from db import new_db_session
from db.models import Delivery, Rehearsal, User
from services.delivery import current_season_year

WINDOW = timedelta(days=1)


# Existing rows store an absolute instant and the organizer's display timezone.
# LOCAL stores the requested calendar date and clock as seen at UTC+0.
LOCAL = "local"


def start_time(plan: Rehearsal, tz: str = "UTC+0") -> datetime:
    start = datetime.fromtimestamp(plan.starts_at, UTC)
    if plan.timezone == LOCAL:
        start -= timedelta(minutes=timezones.offset_minutes(tz))
    return start


async def participant_zones(*, pending_only: bool = False) -> list[str]:
    """East to west. Only query zones with participants, including late arrivals."""
    async with new_db_session() as session:
        stmt = select(User.timezone).distinct().where(col(User.deleted_at).is_(None))
        if pending_only:
            stmt = stmt.where(col(User.id).not_in(select(Delivery.recipient_id)))
        zones = (await session.scalars(stmt)).all()
    return sorted(filter(timezones.is_valid, zones), key=timezones.offset_minutes, reverse=True)


def parse_start(args: str, now: datetime, *, first_zone: str = "UTC+0") -> Rehearsal:
    parts = args.upper().split()
    if parts == ["NOW"]:
        start, tz = now, "UTC+0"
    elif len(parts) == 1 and parts[0].startswith("+") and parts[0][1:].isdigit():
        minutes = int(parts[0][1:])
        if not 1 <= minutes <= 1440:
            raise ValueError("Укажи от 1 до 1440 минут.")
        start, tz = now + timedelta(minutes=minutes), "UTC+0"
    else:
        if len(parts) == 2:
            tz = LOCAL
        elif len(parts) == 3 and timezones.is_valid(parts[2]):
            tz = parts[2]
        else:
            raise ValueError("Формат — /rehearse ДД.ММ.ГГГГ ЧЧ:ММ или добавь пояс, например UTC+5.")
        try:
            local = datetime.strptime(" ".join(parts[:2]), "%d.%m.%Y %H:%M")
            zone = UTC if tz == LOCAL else timezones.tz_from_timeshift(tz)
            start = local.replace(tzinfo=zone).astimezone(UTC)
        except (ValueError, OverflowError) as err:
            raise ValueError("Проверь дату и время.") from err
    plan = Rehearsal(starts_at=int(start.timestamp()), timezone=tz, year=current_season_year(start))
    if len(parts) >= 2 and start_time(plan, first_zone) <= now:
        if tz == LOCAL:
            raise ValueError(
                f"В поясе {first_zone} это время уже прошло. Выбери более позднее время."
            )
        raise ValueError("Это время уже прошло. Для старта сейчас напиши /rehearse now.")
    return plan


async def scheduled() -> Rehearsal | None:
    if not rehearsal.NAME:
        return None
    async with new_db_session() as session:
        return await session.get(Rehearsal, 1)


async def schedule(plan: Rehearsal) -> bool:
    if not rehearsal.NAME:
        return False
    async with new_db_session() as session:
        session.add(plan)
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            if await session.get(Rehearsal, 1):
                return False
            raise
        return True


async def cancel(now: datetime) -> bool:
    plan = await scheduled()
    if not plan:
        return False
    zones = await participant_zones() if plan.timezone == LOCAL else []
    if start_time(plan, zones[0] if zones else "UTC+0") <= now:
        return False
    async with new_db_session() as session:
        result = await session.scalar(
            delete(Rehearsal)
            .where(
                col(Rehearsal.starts_at) == plan.starts_at, col(Rehearsal.timezone) == plan.timezone
            )
            .where(~select(Delivery.id).exists())
            .returning(col(Rehearsal.id))
        )
        await session.commit()
        return result is not None


async def progress() -> tuple[int, int, int]:
    async with new_db_session() as session:
        counts = await session.execute(
            select(
                func.count(col(User.id)),
                func.count(col(Delivery.id)),
                func.count(col(Delivery.opened_at)),
            )
            .select_from(User)
            .outerjoin(Delivery, col(Delivery.recipient_id) == User.id)
            .where(col(User.deleted_at).is_(None))
        )
        users, boxes, opened = counts.one()
        return users, boxes, opened
