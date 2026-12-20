from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.fsm.scene import SceneRegistry
from aiogram.fsm.storage.base import BaseStorage, DefaultKeyBuilder
from aiogram.fsm.storage.redis import RedisStorage

import handlers
from configs import rehearsal
from configs.bot import BotConfig
from middlewares.media_group import MediaGroupMiddleware


def setup_storage() -> BaseStorage | None:
    bot_config = BotConfig()
    if bot_config.states_redis_url and not rehearsal.NAME:
        return RedisStorage.from_url(
            url=bot_config.states_redis_url.get_secret_value(),
            key_builder=DefaultKeyBuilder(with_destiny=True),
        )
    return None


def bot() -> Bot:
    return Bot(
        token=BotConfig().token.get_secret_value(),
        default=DefaultBotProperties(parse_mode=ParseMode.MARKDOWN),
    )


def dispatcher() -> Dispatcher:
    dp = Dispatcher(storage=setup_storage())

    if rehearsal.NAME:
        from handlers.rehearsal import router

        if not rehearsal.ADMINS:
            raise ValueError("Set ADMIN_TG_IDS for the rehearsal bot")
        dp.include_router(router)
    dp.include_router(handlers.main_router)
    dp.include_router(handlers.wish_open_router)
    dp.include_router(handlers.wish_validate_router)

    registry = SceneRegistry(dp)
    registry.add(*handlers.all_scenes)
    dp.message.middleware(MediaGroupMiddleware())

    return dp
