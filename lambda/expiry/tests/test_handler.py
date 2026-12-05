"""Unit tests for the expiry Lambda using an in-memory fake connection.

Run from the repo root:  python lambda/expiry/tests/test_handler.py -v
(needs pg8000 importable: pip install -r lambda/expiry/requirements.txt)

The fake mimics the UPDATE's WHERE clause so idempotency can be checked without
a database; the real SQL is exercised in docs/demo-checklist.md against Postgres.
"""
import datetime as dt
import os
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import handler  # noqa: E402

NOW = dt.datetime(2026, 12, 5, 12, 0, tzinfo=dt.timezone.utc)
PAST = NOW - dt.timedelta(minutes=10)
FUTURE = NOW + dt.timedelta(hours=1)


class FakeConnection:
    def __init__(self, listings):
        self.listings = {l["id"]: dict(l) for l in listings}
        self.runs = []
        self.statements = []
        self.closed = False
        self._tx_snapshot = None

    def _due(self):
        return [l for l in self.listings.values()
                if l["status"] in ("ACTIVE", "FULLY_RESERVED") and l["pickup_end"] <= NOW]

    def run(self, sql, **params):
        stmt = sql.strip().split()[0].upper()
        self.statements.append(stmt)
        if stmt == "BEGIN":
            self._tx_snapshot = ({k: dict(v) for k, v in self.listings.items()}, list(self.runs))
        elif stmt == "ROLLBACK":
            self.listings, self.runs = self._tx_snapshot
        elif stmt == "COMMIT":
            self._tx_snapshot = None
        elif stmt == "UPDATE":
            due = self._due()
            for l in due:
                l["status"] = "EXPIRED"
            return [[l["id"]] for l in due]
        elif stmt == "SELECT":
            return [[l["id"]] for l in self._due()]
        elif stmt == "INSERT":
            if getattr(self, "fail_insert", False):
                raise RuntimeError("insert failed")
            self.runs.append(params)
        return []

    def close(self):
        self.closed = True


def seed():
    return [
        {"id": 1, "status": "ACTIVE", "pickup_end": FUTURE},
        {"id": 2, "status": "ACTIVE", "pickup_end": PAST},
        {"id": 3, "status": "FULLY_RESERVED", "pickup_end": PAST},
        {"id": 4, "status": "EXPIRED", "pickup_end": PAST},
        {"id": 5, "status": "COMPLETED", "pickup_end": PAST},
        {"id": 6, "status": "CANCELLED", "pickup_end": PAST},
    ]


class ExpiryTests(unittest.TestCase):
    def setUp(self):
        self.con = FakeConnection(seed())
        patcher = mock.patch.object(handler, "connect", return_value=self.con)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.ctx = SimpleNamespace(aws_request_id="req-1")

    def statuses(self):
        return {i: l["status"] for i, l in self.con.listings.items()}

    def test_expires_only_bookable_past_deadline(self):
        result = handler.handler({"source": "aws.events"}, self.ctx)
        self.assertEqual(result["expiredListingIds"], [2, 3])
        self.assertEqual(result["expiredCount"], 2)
        self.assertEqual(self.statuses(), {1: "ACTIVE", 2: "EXPIRED", 3: "EXPIRED",
                                           4: "EXPIRED", 5: "COMPLETED", 6: "CANCELLED"})
        self.assertEqual(self.con.runs[0]["ids"], "{2,3}")
        self.assertEqual(self.con.runs[0]["source"], "aws.events")
        self.assertTrue(self.con.closed)

    def test_second_run_is_a_no_op(self):
        handler.handler({}, self.ctx)
        before = self.statuses()
        result = handler.handler({}, self.ctx)
        self.assertEqual(result["expiredCount"], 0)
        self.assertEqual(self.statuses(), before)
        self.assertEqual(self.con.runs[1]["ids"], "{}")

    def test_dry_run_changes_nothing(self):
        result = handler.handler({"dryRun": True}, self.ctx)
        self.assertEqual(result["expiredListingIds"], [2, 3])
        self.assertEqual(self.statuses()[2], "ACTIVE")
        self.assertEqual(self.con.runs, [])
        self.assertNotIn("UPDATE", self.con.statements)

    def test_failure_rolls_back_and_closes(self):
        self.con.fail_insert = True
        with self.assertRaises(RuntimeError):
            handler.handler({}, self.ctx)
        self.assertEqual(self.statuses()[2], "ACTIVE")
        self.assertIn("ROLLBACK", self.con.statements)
        self.assertTrue(self.con.closed)

    def test_non_dict_event_is_tolerated(self):
        self.assertEqual(handler.handler(None, None)["source"], "manual")


if __name__ == "__main__":
    unittest.main()
