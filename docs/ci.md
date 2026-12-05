# Checks on every pull request

`.github/workflows/ci.yml` runs on each pull request and is reused by
`deploy.yml` on each push to `main`, without touching AWS during checks:

- **Frontend:** lint, type check and build, unit tests.
- **Backend:** the API test suite.
- **Integration:** Postgres 16 with the migrations and demo seed, the API, the
  frontend's HTTP client against it, the expiry Lambda (expires listing 7 once,
  then nothing), and the impact totals from `docs/demo-checklist.md`.
- **Infrastructure:** CloudFormation and shell validation, deployment tests, and
  real PostgreSQL checks for database bootstrap and restricted runtime roles.

A failing check shows on the pull request with the step that failed. Please
merge only when all four are green. AWS deployment follows successful checks on
`main` when the deployment role and region variables are configured; otherwise
the deployment job is skipped. See `infra/README.md` for setup.

To try the integration job's steps without GitHub, see the comments at the top
of the workflow file: every step is plain shell, Python or Node.
