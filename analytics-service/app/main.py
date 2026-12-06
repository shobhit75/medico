from __future__ import annotations

import os
from datetime import date, timedelta
from typing import Any, Callable

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.auth import resolve_member
from app.repository import AnalyticsRepository


load_dotenv()


class DateRange(BaseModel):
    start_date: date
    end_date: date

    @classmethod
    def validate_range(cls, start_date: date, end_date: date) -> "DateRange":
        if end_date < start_date:
            raise HTTPException(status_code=422, detail="end_date must not precede start_date")
        if (end_date - start_date).days > 366:
            raise HTTPException(status_code=422, detail="Date range cannot exceed 366 days")
        return cls(start_date=start_date, end_date=end_date)


def create_app(
    repository: AnalyticsRepository | None = None,
    member_resolver: Callable[[Request], dict[str, Any]] | None = None,
) -> FastAPI:
    repo = repository or AnalyticsRepository()
    resolve = member_resolver or resolve_member

    def current_member(request: Request) -> dict[str, Any]:
        return resolve(request)

    app = FastAPI(
        title="MediCore Analytics Service",
        version="1.0.0",
        description=(
            "Bounded read-only analytics over aggregate PostgreSQL data. "
            "This service does not diagnose patients or recommend treatment."
        ),
    )

    @app.get("/health/live", tags=["Health"])
    def live():
        return {"status": "ok", "service": "medicore-analytics"}

    @app.get("/health/ready", tags=["Health"])
    def ready():
        try:
            repo.health()
        except Exception:
            return JSONResponse(
                status_code=503,
                content={"status": "not_ready", "database": "unavailable"},
            )
        return {"status": "ready", "database": "connected"}

    @app.get("/api/analytics/operations", tags=["Operations"])
    def operations(member: dict[str, Any] = Depends(current_member)):
        return repo.operations_summary()

    @app.get("/api/analytics/appointments/trends", tags=["Appointments"])
    def appointment_trends(
        start_date: date = Query(default_factory=lambda: date.today() - timedelta(days=30)),
        end_date: date = Query(default_factory=date.today),
        member: dict[str, Any] = Depends(current_member),
    ):
        date_range = DateRange.validate_range(start_date, end_date)
        return repo.appointment_trends(date_range.start_date, date_range.end_date)

    @app.get("/api/analytics/labs/turnaround", tags=["Laboratory"])
    def lab_turnaround(
        start_date: date = Query(default_factory=lambda: date.today() - timedelta(days=30)),
        end_date: date = Query(default_factory=date.today),
        member: dict[str, Any] = Depends(current_member),
    ):
        date_range = DateRange.validate_range(start_date, end_date)
        return repo.lab_turnaround(date_range.start_date, date_range.end_date)

    @app.get("/api/analytics/population/summary", tags=["Population"])
    def population_summary(member: dict[str, Any] = Depends(current_member)):
        return repo.synthetic_population_summary()

    return app


app = create_app()
