-- TO BE REMOVED with src/legacy (by a new migration that drops this table), once the old SQLite file is gone.
-- One row: the import of the old SQLite file has been done and must not run again.
CREATE TABLE sqlite_import (
  only_one     boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  projects     integer NOT NULL,
  artifacts    integer NOT NULL,
  imported_at  timestamptz NOT NULL DEFAULT now()
);
