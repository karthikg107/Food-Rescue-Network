# Food-Rescue-Network

Campus cafeterias post surplus food; students and community partners reserve portions
before a pickup deadline. A cloud computing course project on AWS.

| Area | Folder | Owner |
|---|---|---|
| Frontend (React + Vite, deployed to S3) | [`frontend/`](frontend/README.md) | Ashok |
| Backend API on EC2 | [`backend/`](backend/README.md), [API reference](backend/docs/API.md) | Karthik |
| AWS infrastructure and pipeline | `infra/` (to come); API deploy needs in [backend/docs/DEPLOY.md](backend/docs/DEPLOY.md) | Dereck |
| Database, expiry Lambda, integration | [`db/`](db/README.md), [`lambda/expiry/`](lambda/expiry/), [`scripts/expiry/`](scripts/expiry/) | Krishna |

- Shared API contract: [`docs/api-contract.md`](docs/api-contract.md)
- Database ↔ API ↔ frontend contract: [`docs/integration-notes.md`](docs/integration-notes.md)
- Acceptance checklist and demo script: [`docs/demo-checklist.md`](docs/demo-checklist.md)

Quick start for the API: see [backend/README.md](backend/README.md).

All demo data is fictional. This is a course prototype, not a food-safety service.
