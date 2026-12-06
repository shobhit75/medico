#!/bin/sh
set -eu

: "${POSTGRES_APP_USER:?POSTGRES_APP_USER is required}"
: "${POSTGRES_APP_PASSWORD:?POSTGRES_APP_PASSWORD is required}"
: "${POSTGRES_ANALYTICS_USER:?POSTGRES_ANALYTICS_USER is required}"
: "${POSTGRES_ANALYTICS_PASSWORD:?POSTGRES_ANALYTICS_PASSWORD is required}"

psql \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=app_user="$POSTGRES_APP_USER" \
  --set=app_password="$POSTGRES_APP_PASSWORD" \
  --set=analytics_user="$POSTGRES_ANALYTICS_USER" \
  --set=analytics_password="$POSTGRES_ANALYTICS_PASSWORD" \
  --set=database_name="$POSTGRES_DB" \
  --set=owner_user="$POSTGRES_USER" <<'SQL'
CREATE ROLE :"app_user" LOGIN PASSWORD :'app_password';
GRANT CONNECT ON DATABASE :"database_name" TO :"app_user";
GRANT USAGE ON SCHEMA public TO :"app_user";

ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_user" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";

ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_user" IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO :"app_user";

CREATE ROLE :"analytics_user" LOGIN PASSWORD :'analytics_password';
GRANT CONNECT ON DATABASE :"database_name" TO :"analytics_user";
GRANT USAGE ON SCHEMA public TO :"analytics_user";
GRANT SELECT ON ALL TABLES IN SCHEMA public TO :"analytics_user";

ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_user" IN SCHEMA public
  GRANT SELECT ON TABLES TO :"analytics_user";
SQL
