"""Schedule the test bot from a registered administrator's Telegram Mini App."""

from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, NaiveDatetime

from configs import rehearsal
from services import rehearsal as runs

from . import auth
from .deps import CurrentPrincipal, RegisteredUser


def can_manage(principal: auth.Principal) -> bool:
    return principal.via_tma and rehearsal.allowed(principal.telegram_id)


async def require_admin(principal: CurrentPrincipal, user: RegisteredUser) -> None:
    if not can_manage(principal) or principal.telegram_id != user.telegram_id:
        raise HTTPException(status_code=404)


router = APIRouter(prefix="/api/rehearsal", dependencies=[Depends(require_admin)])


class StartNow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["now"]


class Schedule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["scheduled"]
    local_time: NaiveDatetime
    timezone: str  # "local" or a fixed UTC offset


@router.get("")
async def status() -> runs.Status:
    return await runs.status(datetime.now(UTC))


@router.post("")
async def start(body: StartNow | Schedule) -> runs.Status:
    now = datetime.now(UTC)
    if isinstance(body, StartNow):
        plan = runs.parse_start("now", now)
    else:
        zones = await runs.participant_zones() or ["UTC+0"]
        try:
            plan = runs.plan_for(body.local_time, body.timezone, now, zones[0])
        except runs.StartInPast as err:
            raise HTTPException(status_code=422, detail=f"past:{err.timezone}") from err
        except ValueError as err:
            raise HTTPException(status_code=422, detail=str(err)) from err
    if not await runs.schedule(plan):
        raise HTTPException(status_code=409, detail="already_scheduled")
    return await status()


@router.delete("")
async def cancel() -> runs.Status:
    if not await runs.cancel(datetime.now(UTC)):
        raise HTTPException(status_code=409, detail="cannot_cancel")
    return await status()
