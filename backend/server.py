"""MediCore API application factory and HTTP lifecycle."""
import asyncio
import logging
import os
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from dotenv import load_dotenv
from fastapi import APIRouter, FastAPI
from fastapi.responses import JSONResponse
from starlette.middleware.cors import CORSMiddleware

ROOT_DIR = Path(__file__).resolve().parent
load_dotenv(ROOT_DIR / ".env")

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

from lib.db import client, db, ensure_indexes
from lib.auth import move_retired_roles
from clerk_auth import clerk_router
from routers.appointments import router as appointments_router
from routers.ai import router as ai_router
from routers.clinical import router as clinical_router
from routers.files import router as files_router
from routers.patients import router as patients_router
from routers.resources import router as resources_router
from routers.operations import router as operations_router
from routers.notifications import router as notifications_router
from routers.analytics import router as analytics_router
from routers.waitlist import router as waitlist_router
from routers.consents import router as consents_router
from routers.fhir import router as fhir_router
from routers.integrations import router as integrations_router
from routers.users import router as users_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.index_task = asyncio.create_task(ensure_indexes())
    try:
        await asyncio.wait_for(move_retired_roles(), timeout=3)
    except Exception:
        logger.exception("Role migration skipped during startup; retry after MongoDB is available")
    yield
    app.state.index_task.cancel()
    with suppress(asyncio.CancelledError):
        await app.state.index_task
    client.close()


app = FastAPI(
    title="MediCore API",
    version="2.0.0",
    description="Hospital, appointment and patient care management API",
    lifespan=lifespan,
)
api_router = APIRouter(prefix="/api")


@api_router.get("/")
async def api_root():
    return {"name": "MediCore API", "version": app.version, "docs": "/docs"}


@api_router.get("/health/live")
async def liveness():
    return {"status": "ok"}


@api_router.get("/health/ready")
async def readiness():
    try:
        await asyncio.wait_for(db.command("ping"), timeout=2)
    except Exception:
        return JSONResponse(status_code=503, content={"status": "not_ready", "database": "unavailable"})
    return {"status": "ready", "database": "connected"}


app.include_router(clerk_router)
app.include_router(api_router)
for router in (
    patients_router, appointments_router, files_router, ai_router, users_router,
    clinical_router, resources_router, operations_router, notifications_router, analytics_router, waitlist_router,\n    consents_router, fhir_router, integrations_router,
):
    app.include_router(router)


@app.get("/healthz")
async def healthz():
    return {"status": "ok", "service": "medicore-api"}


origins = [origin.strip() for origin in os.getenv("CORS_ORIGINS", "http://localhost:3000").split(",") if origin.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
)
