FROM python:3.11-slim
WORKDIR /app
COPY pyproject.toml ./
COPY app ./app
RUN pip install --no-cache-dir fastapi uvicorn pydantic httpx
EXPOSE 8082
CMD ["python", "-m", "unittest", "discover", "-s", "tests", "-v"]
