"""Transactional email templates. Server-side only (G4): recipients come from app
records, bodies from these templates, every interpolated value escaped."""

import logging
from html import escape

from emailer import send_email

logger = logging.getLogger(__name__)

FOOTER = ('<p style="font-size:12px;color:#64748b;margin-top:20px">Sent by MediCore — Hospital, Appointment &amp; '
          'Patient Care Management. We never ask for your password or card details by email.</p>')


def _page(title: str, body_html: str) -> str:
    return ('<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:24px;'
            'font-family:Arial,Helvetica,sans-serif;background:#f8fafc">'
            f'<h2 style="color:#0f172a;font-size:18px;margin:0 0 12px">{escape(title)}</h2>'
            f'{body_html}{FOOTER}</td></tr></table>')


def _fmt(dt) -> str:
    try:
        return dt.strftime("%d %b %Y, %H:%M UTC")
    except Exception:
        return str(dt)


async def _safe_send(*, to: list, subject: str, html: str, idempotency_key: str | None = None) -> None:
    try:
        await send_email(to=to, subject=subject, html=html, idempotency_key=idempotency_key)
    except Exception as exc:
        logger.warning("Notification email not sent: %s", exc)


async def email_appointment_confirmation(patient: dict, appt: dict) -> None:
    if not patient.get("email"):
        return
    body = (f'<p style="margin:0 0 8px;color:#0f172a">Dear {escape(patient.get("full_name", ""))},</p>'
            '<p style="margin:0 0 8px;color:#0f172a">your appointment at MediCore is confirmed.</p>'
            '<table role="presentation" cellpadding="6" style="border-collapse:collapse;color:#0f172a">'
            f'<tr><td style="color:#475569">When</td><td><strong>{_fmt(appt.get("scheduled_at"))}</strong></td></tr>'
            f'<tr><td style="color:#475569">Doctor</td><td>{escape(appt.get("doctor_name") or "To be assigned")}</td></tr>'
            f'<tr><td style="color:#475569">Reason</td><td>{escape(appt.get("reason") or "Consultation")}</td></tr>'
            f'<tr><td style="color:#475569">Record no.</td><td>{escape(patient.get("mrn", ""))}</td></tr></table>')
    await _safe_send(to=[patient["email"]], subject="Appointment confirmed — MediCore",
                     html=_page("Appointment confirmed", body),
                     idempotency_key=f"appt-confirm-{appt.get('id', '')}")


async def email_appointment_cancellation(patient: dict, appt: dict) -> None:
    if not patient.get("email"):
        return
    body = (f'<p style="margin:0 0 8px;color:#0f172a">Dear {escape(patient.get("full_name", ""))},</p>'
            f'<p style="margin:0;color:#0f172a">your MediCore appointment scheduled for '
            f'<strong>{_fmt(appt.get("scheduled_at"))}</strong> has been cancelled. '
            'Please contact the front desk to reschedule.</p>')
    await _safe_send(to=[patient["email"]], subject="Appointment cancelled — MediCore",
                     html=_page("Appointment cancelled", body),
                     idempotency_key=f"appt-cancel-{appt.get('id', '')}")


async def email_doctor_care_update(doctor_email: str, patient: dict, status_label: str, actor_name: str) -> None:
    body = (f'<p style="margin:0 0 8px;color:#0f172a">Patient <strong>{escape(patient.get("full_name", ""))}</strong> '
            f'({escape(patient.get("mrn", ""))}) has moved to <strong>{escape(status_label)}</strong>.</p>'
            f'<p style="margin:0;color:#475569">Updated by {escape(actor_name)} in the MediCore workspace.</p>')
    await _safe_send(to=[doctor_email], subject=f"Care update: {patient.get('full_name', '')} — {status_label}",
                     html=_page("Patient care update", body))
