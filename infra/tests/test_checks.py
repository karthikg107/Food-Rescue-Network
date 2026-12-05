import io
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/infra"))
import check


class SmokeCheckTests(unittest.TestCase):
    settings = {"FrontendUrl": "http://frontend.example", "ApiBaseUrl": "http://api.example/api"}

    def responses(self):
        return [(200, {}, '<div id="root"></div>'), (404, {}, '<div id="root"></div>'),
                (200, {}, '{"db":"ok"}'),
                (204, {"Access-Control-Allow-Origin": "http://frontend.example", "Access-Control-Allow-Headers": "Content-Type, X-Demo-User"}, ""),
                (204, {}, "")]

    def test_s3_error_document_deep_links_are_valid_with_http_404(self):
        fetch = Mock(side_effect=self.responses())
        with redirect_stdout(io.StringIO()):
            check.check_http(self.settings, fetch)
        self.assertEqual(fetch.call_count, 5)

    def test_database_failure_does_not_pass_even_when_frontend_is_healthy(self):
        results = self.responses()
        results[2] = (503, {}, '{"db":"unavailable"}')
        with self.assertRaisesRegex(RuntimeError, "database connectivity"):
            check.check_http(self.settings, Mock(side_effect=results))

    def test_unrelated_origin_is_rejected(self):
        results = self.responses()
        results[4] = (204, {"Access-Control-Allow-Origin": "*"}, "")
        with self.assertRaisesRegex(RuntimeError, "unrelated origin"):
            check.check_http(self.settings, Mock(side_effect=results))
