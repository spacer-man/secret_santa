"""Private commands on the dedicated rehearsal bot."""

from datetime import UTC, datetime

from aiogram import F, Router
from aiogram.filters import Command, CommandObject
from aiogram.types import Message

from configs import rehearsal
from services import rehearsal as runs

router = Router(name="rehearsal")

HELP = """🌍 По местному времени каждого администратора
/rehearse ДД.ММ.ГГГГ ЧЧ:ММ

🎄 Одновременно для всех администраторов
/rehearse ДД.ММ.ГГГГ ЧЧ:ММ UTC+5
⏳ /rehearse +2 — через две минуты
🎁 /rehearse now — сейчас
✖️ /rehearse cancel — отменить до старта
📊 /rehearse — обновить статус"""


async def report(args: str, now: datetime) -> str:
    note = ""
    if args.lower() == "cancel":
        note = "Старт отменён." if await runs.cancel(now) else "Нет будущего старта для отмены."
    elif args:
        try:
            zones = await runs.participant_zones() or ["UTC+0"]
            plan = runs.parse_start(args, now, first_zone=zones[0])
        except ValueError as err:
            return f"{err}\n\n{HELP}"
        if not await runs.schedule(plan):
            note = "Старт уже назначен. Расписание сохранено без изменений."

    info = await runs.status(now)
    lines = [f"🎄 Репетиция · {rehearsal.NAME}"]
    if note:
        lines.append(note)
    if not info.local_time:
        lines.append("Время пока не выбрано.")
    elif info.timezone == runs.LOCAL:
        lines.append(f"🌍 {info.local_time:%d.%m.%Y в %H:%M} по времени каждого администратора.")
        if info.next_at:
            lines.append(f"Ближайший старт · {info.next_zone} ({info.next_at:%d.%m в %H:%M} UTC)")
    else:
        lines.append(f"Общий старт {info.local_time:%d.%m.%Y в %H:%M:%S} {info.timezone}.")
    if info.state in ("running", "finished"):
        lines.append("Рассылка завершена." if info.state == "finished" else "Репетиция идёт.")
    lines.append(
        f"Администраторов — {info.participants} · Коробок — {info.boxes} · Открыто — {info.opened}"
    )
    lines.append(
        "Для следующей репетиции запусти стенд с новым именем REHEARSAL."
        if info.state in ("running", "finished")
        else "\n" + HELP
    )
    return "\n".join(lines)


@router.message(Command("rehearse"), F.chat.type == "private")
async def rehearse(message: Message, command: CommandObject) -> None:
    if not message.from_user or not rehearsal.allowed(message.from_user.id):
        return
    await message.answer(
        await report((command.args or "").strip(), datetime.now(UTC)), parse_mode=None
    )
