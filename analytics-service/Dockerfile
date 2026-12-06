FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip && pip install --no-cache-dir -r requirements.txt \
    && useradd --create-home --uid 10003 analytics
COPY --chown=analytics:analytics . .
USER analytics
EXPOSE 8003
HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8003/health/ready',timeout=3)"
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8003"]
