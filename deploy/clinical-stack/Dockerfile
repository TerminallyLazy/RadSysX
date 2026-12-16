FROM python:3.12-slim-bookworm AS backend
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/var/lib/radsysx
COPY backend/requirements-clinical.txt ./
RUN pip install --no-cache-dir -r requirements-clinical.txt && pip check \
    && install -d -o 10001 -g 10001 -m 0700 /var/lib/radsysx
COPY backend/__init__.py backend/server.py backend/biomedparse_demo.py backend/
COPY backend/clinical/*.py backend/clinical/
COPY backend/evidence_review/*.py backend/evidence_review/
USER 10001:10001
CMD ["python", "-m", "uvicorn", "backend.server:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log", "--log-level", "warning"]

FROM node:24-bookworm-slim AS workspace
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY desktop/package.json desktop/
COPY frontend/package.json frontend/
COPY packages/clinical-web/package.json packages/clinical-web/
COPY viewer/package.json viewer/
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-fund --no-audit

FROM workspace AS viewer-build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY viewer/ohif-build/ viewer/ohif-build/
COPY viewer/scripts/build-ohif-source.mjs viewer/scripts/
RUN node --input-type=module -e "import { buildOhifSource } from './viewer/scripts/build-ohif-source.mjs'; buildOhifSource()"
COPY packages/ packages/
COPY RadSysX-Logo.png RadSysX-Logo-Light.png ./
COPY viewer/ viewer/
RUN npm run build --workspace viewer && npm run test:security --workspace viewer

FROM workspace AS shell-build
ENV RADSYSX_APP_MODE=clinical NEXT_PUBLIC_RADSYSX_APP_MODE=clinical NEXT_PUBLIC_BACKEND_URL="" NEXT_PUBLIC_VIEWER_BASE_URL=/viewer
COPY packages/ packages/
COPY RadSysX-Logo-Light.png ./
COPY frontend/ frontend/
RUN npm run build --workspace frontend

FROM node:24-bookworm-slim AS frontend
WORKDIR /app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1 RADSYSX_APP_MODE=clinical NEXT_PUBLIC_RADSYSX_APP_MODE=clinical
COPY --from=shell-build --chown=node:node /app/frontend/.next/standalone/ ./
COPY --from=shell-build /app/frontend/.next/static/ frontend/.next/static/
USER node
CMD ["node", "frontend/server.js"]

FROM nginx:stable-alpine AS gateway
COPY --from=viewer-build /app/viewer/dist/ /usr/share/nginx/html/viewer/
COPY deploy/clinical-stack/nginx.conf /etc/nginx/conf.d/default.conf
COPY --chmod=755 deploy/clinical-stack/orthanc-auth.sh /docker-entrypoint.d/40-orthanc-auth.sh
