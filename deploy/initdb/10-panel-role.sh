#!/bin/sh
# Runs once, when the database volume is created: a role for the web panel that can only
# read, including tables that later migrations add.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v panel_password="$PANEL_DB_PASSWORD" <<'SQL'
create role peregrine_panel login password :'panel_password';
grant connect on database peregrine to peregrine_panel;
grant usage on schema public to peregrine_panel;
grant select on all tables in schema public to peregrine_panel;
alter default privileges for role peregrine in schema public grant select on tables to peregrine_panel;
SQL
