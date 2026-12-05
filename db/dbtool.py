#!/usr/bin/env python3
"""Database tool for Food Rescue Network (PostgreSQL).

    python db/dbtool.py migrate          # apply pending db/migrations/V*.sql in order
    python db/dbtool.py status           # list applied / pending migrations
    python db/dbtool.py seed             # DESTRUCTIVE: reload fictional demo data
    python db/dbtool.py run FILE.sql     # run any SQL file (e.g. db/seeds/short_lived_listing.sql)
    python db/dbtool.py check            # integrity checks; exit 1 if any fail
    python db/dbtool.py impact           # print v_impact_totals

Connection comes from environment variables (never hard-code secrets):
    DB_HOST (default localhost), DB_PORT (5432), DB_NAME (foodrescue),
    DB_USER (foodrescue), DB_PASSWORD, DB_SSL = disable | require | verify (default disable)
    DB_SSL_CA = path to CA bundle when DB_SSL=verify (RDS: global-bundle.pem)

Requires: pip install pg8000
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import ssl
import sys
from pathlib import Path

import pg8000.native

DB_DIR = Path(__file__).resolve().parent
MIGRATIONS_DIR = DB_DIR / "migrations"
MIGRATION_RE = re.compile(r"^V(\d{3,})__[\w-]+\.sql$")
LOCK_KEY = 74_201_001  # arbitrary advisory-lock id for this project


def ssl_context() -> ssl.SSLContext | bool | None:
    mode = os.environ.get("DB_SSL", "disable").lower()
    if mode == "disable":
        return None
    if mode == "require":  # encrypted, certificate not verified
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        return ctx
    if mode == "verify":
        return ssl.create_default_context(cafile=os.environ.get("DB_SSL_CA"))
    sys.exit(f"DB_SSL must be disable, require or verify (got {mode!r})")


def connect() -> pg8000.native.Connection:
    return pg8000.native.Connection(
        host=os.environ.get("DB_HOST", "localhost"),
        port=int(os.environ.get("DB_PORT", "5432")),
        database=os.environ.get("DB_NAME", "foodrescue"),
        user=os.environ.get("DB_USER", "foodrescue"),
        password=os.environ.get("DB_PASSWORD"),
        ssl_context=ssl_context(),
        application_name="frn-dbtool",
    )


def migration_files() -> list[tuple[str, Path]]:
    found = []
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        m = MIGRATION_RE.match(path.name)
        if not m:
            sys.exit(f"Bad migration file name: {path.name} (expected V###__name.sql)")
        found.append((m.group(1), path))
    versions = [v for v, _ in found]
    if len(versions) != len(set(versions)):
        sys.exit("Duplicate migration version numbers in db/migrations")
    return found


def checksum(path: Path) -> str:
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def ensure_history(con) -> dict[str, str]:
    con.run(
        """CREATE TABLE IF NOT EXISTS schema_migrations (
               version    TEXT PRIMARY KEY,
               filename   TEXT NOT NULL,
               checksum   TEXT NOT NULL,
               applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"""
    )
    return {v: c for v, c in con.run("SELECT version, checksum FROM schema_migrations")}


def cmd_migrate(_args) -> int:
    con = connect()
    try:
        con.run("SELECT pg_advisory_lock(:k)", k=LOCK_KEY)
        applied = ensure_history(con)
        pending = 0
        for version, path in migration_files():
            digest = checksum(path)
            if version in applied:
                if applied[version] != digest:
                    print(f"ERROR: {path.name} changed after it was applied. "
                          "Add a new migration instead of editing an old one.", file=sys.stderr)
                    return 1
                continue
            print(f"Applying {path.name} ...")
            con.run("BEGIN")
            try:
                con.run(path.read_text(encoding="utf-8"))
                con.run("INSERT INTO schema_migrations (version, filename, checksum) VALUES (:v, :f, :c)",
                        v=version, f=path.name, c=digest)
                con.run("COMMIT")
            except Exception:
                con.run("ROLLBACK")
                raise
            pending += 1
        print(f"Done: {pending} migration(s) applied." if pending else "Database is up to date.")
        return 0
    finally:
        con.run("SELECT pg_advisory_unlock(:k)", k=LOCK_KEY)
        con.close()


def cmd_status(_args) -> int:
    con = connect()
    try:
        applied = ensure_history(con)
        for version, path in migration_files():
            state = "applied" if version in applied else "PENDING"
            if version in applied and applied[version] != checksum(path):
                state = "CHANGED-AFTER-APPLY"
            print(f"{state:20} {path.name}")
        return 0
    finally:
        con.close()


def run_file(path: Path) -> list:
    con = connect()
    try:
        return con.run(path.read_text(encoding="utf-8")) or []
    finally:
        con.close()


def cmd_seed(args) -> int:
    if not args.yes:
        answer = input(f"This ERASES all data in database '{os.environ.get('DB_NAME', 'foodrescue')}' "
                       f"on {os.environ.get('DB_HOST', 'localhost')}. Type 'seed' to continue: ")
        if answer.strip() != "seed":
            print("Cancelled.")
            return 1
    run_file(DB_DIR / "seeds" / "demo_seed.sql")
    print("Demo data loaded.")
    return cmd_impact(args)


def cmd_run(args) -> int:
    for row in run_file(Path(args.file)):
        print(*row, sep=" | ")
    return 0


def cmd_check(_args) -> int:
    sql = (DB_DIR / "checks" / "consistency_checks.sql").read_text(encoding="utf-8")
    statements = [s for s in re.split(r";\s*\n", sql) if re.search(r"\bSELECT\b", s)]
    con = connect()
    failures = 0
    try:
        for stmt in statements:
            name = re.search(r"'(\w+)' AS check_name", stmt).group(1)
            rows = con.run(stmt)
            print(f"{'PASS' if not rows else 'FAIL':5} {name}")
            for row in rows:
                print("      ", row)
            failures += bool(rows)
    finally:
        con.close()
    return 1 if failures else 0


def cmd_impact(_args) -> int:
    con = connect()
    try:
        rows = con.run("SELECT * FROM v_impact_totals")
        for col, value in zip((c["name"] for c in con.columns), rows[0]):
            print(f"{col:26} {value}")
        return 0
    finally:
        con.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("migrate").set_defaults(func=cmd_migrate)
    sub.add_parser("status").set_defaults(func=cmd_status)
    seed = sub.add_parser("seed")
    seed.add_argument("--yes", action="store_true", help="skip the confirmation prompt")
    seed.set_defaults(func=cmd_seed)
    run = sub.add_parser("run")
    run.add_argument("file")
    run.set_defaults(func=cmd_run)
    sub.add_parser("check").set_defaults(func=cmd_check)
    sub.add_parser("impact").set_defaults(func=cmd_impact)
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
