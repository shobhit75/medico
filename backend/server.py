"""MediCore — Hospital, Appointment & Patient Care Management Platform."""

import asyncio
import logging
import os
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, APIRouter
from starlette.middleware.cors import CORSMiddleware

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# MongoDB connection
from lib.db import client, db, ensure_indexes
from lib.auth import move_retired_roles

try:  # launched as `backend.server` (the default)
    from backend.clerk_auth import clerk_router
except ModuleNotFoundError:  # launched from inside backend/ as `server`
    from clerk_auth import clerk_router

from routers.appointments import router as appointments_router
from routers.ai import router as ai_router
from routers.files import router as files_router
from routers.patients import router as patients_router
from routers.users import router as users_router


# Startup runs before the yield, shutdown after it. Add your own setup/teardown here.
@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.index_task = asyncio.create_task(ensure_indexes())  # background: a big index build must not block boot
    try:
        await move_retired_roles()  # Preview on restart, Live on the next publish
    except Exception:
        logger.exception("move_retired_roles failed")
    yield
    app.state.index_task.cancel()  # stop a build still running before its client closes
    with suppress(asyncio.CancelledError):
        await app.state.index_task
    client.close()


# Create the main app without a prefix
app = FastAPI(lifespan=lifespan)

# Create a router with the /api prefix
api_router = APIRouter(prefix="/api")

api_router.include_router(patients_router)
api_router.include_router(appointments_router)
api_router.include_router(files_router)
api_router.include_router(ai_router)
api_router.include_router(users_router)

# Clerk auth routes (/api/clerk/config and the production /api/__clerk relay)
app.include_router(clerk_router)


@api_router.get("/")
async def root():
    return {"message": "MediCore API"}


# Include the router in the main app
app.include_router(api_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=os.environ.get('CORS_ORIGINS', '*').split(','),
    allow_methods=["*"],
    allow_headers=["*"],
)
