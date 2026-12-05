# Food-Rescue-Network

Campus cafeterias post surplus food; students and community partners reserve portions
before a pickup deadline. A cloud computing course project on AWS.

| Area | Folder | Owner |
|---|---|---|
| Frontend (React + Vite, deployed to S3) | [`frontend/`](frontend/README.md) | Ashok |
| Backend API on EC2 (Node.js + Express) | [`backend/`](backend/README.md), [API reference](backend/docs/API.md) | Karthik |
| AWS infrastructure and pipeline | [`infra/`](infra/README.md) (implemented; AWS deployment pending) | Dereck |
| Database, expiry Lambda, integration | [`db/`](db/README.md), [`lambda/expiry/`](lambda/expiry/), [`scripts/expiry/`](scripts/expiry/) | Krishna |

- Database ↔ API ↔ frontend contract: [`docs/integration-notes.md`](docs/integration-notes.md)
- What the frontend needs from the API: [`docs/api-contract.md`](docs/api-contract.md)
- Architecture on AWS (diagram + who owns what): [`docs/architecture.md`](docs/architecture.md)
- Acceptance checklist and demo script: [`docs/demo-checklist.md`](docs/demo-checklist.md)
- Database and expiry job on AWS, step by step: [`docs/database-and-expiry-runbook.md`](docs/database-and-expiry-runbook.md)
- Whole-stack check on your machine (needs Docker): `scripts/e2e-local.sh`

All demo data is fictional. This is a course prototype, not a food-safety service.

AWS setup, deployment workflows, team handoff and the access needed for live
deployment are documented in [`infra/README.md`](infra/README.md).
