# Architecture

What runs where on AWS, for the demo's architecture step (PRD §10 and §17, step 6).
It matches Dereck's CloudFormation stack (`infra/stack.yaml`, details in
[`infra/README.md`](../infra/README.md)). One region, no NAT gateway, no load balancer,
single-AZ database (PRD cost notes). Every resource is tagged `Project=food-rescue-network`.

```mermaid
flowchart LR
    user([Browser<br/>provider / recipient / admin])
    gh([GitHub Actions<br/>checks on PRs, deploy on main])

    subgraph AWS["AWS (one region)"]
        s3[("S3 static website<br/>React frontend")]
        subgraph VPC["VPC"]
            subgraph pub["Public subnet"]
                ec2["EC2 + Elastic IP<br/>nginx :80 /api → Node.js API 127.0.0.1:8080<br/>instance role, SSM, no SSH"]
            end
            subgraph priv["Private subnets"]
                rds[("RDS PostgreSQL 16<br/>food-rescue-network-db<br/>private, port 5432")]
                lambda["Lambda frn-listing-expiry<br/>Python 3.13, IAM DB auth"]
            end
        end
        eb["EventBridge rule<br/>frn-listing-expiry-schedule<br/>every 5 min (1 min in demo)"]
        secrets["Secrets Manager: RDS admin<br/>SSM: /frn/db/app-password"]
        cw["CloudWatch Logs + alarms<br/>/food-rescue-network/api<br/>/aws/lambda/frn-listing-expiry"]
        sns["SNS alarm topic"]
        art[("S3 artifacts bucket<br/>releases")]
    end

    user -->|HTTP| s3
    user -->|"REST /api + X-Demo-User"| ec2
    ec2 -->|"SQL as frn_app"| rds
    ec2 -.->|"root-only loader frn-db-env.service<br/>reads the app password"| secrets
    eb -->|invokes| lambda
    lambda -->|"UPDATE listings → EXPIRED<br/>INSERT expiry_runs"| rds
    ec2 -.->|logs| cw
    lambda -.->|expiry_run JSON line| cw
    cw -.->|alarm| sns
    gh -->|"OIDC role: build + upload"| s3
    gh -->|"deploy.yml → release.py:<br/>release archive"| art
    art -->|"SSM deploy: migrate, restart, /health"| ec2
```

## Who owns what

| Component | What it does | Created / operated by | Owner |
|---|---|---|---|
| CloudFormation stack | VPC, subnets, EC2, RDS, S3 buckets, roles, logs, alarms | `scripts/infra/deploy.sh`, `teardown.sh` | Dereck |
| S3 website | Serves the React app (`frontend/`) | `frontend/scripts/deploy-frontend.sh` (called by the deploy) | Ashok |
| EC2: nginx + API | CORS and `/api` proxy; REST API, role checks, atomic reservations | `infra/ec2/setup.sh` installs; `scripts/infra/release.py` deploys through SSM; `backend/install.sh`, `start.sh` run the API | Dereck (instance), Karthik (API) |
| RDS PostgreSQL | Listings, reservations, users, locations; browse and impact views | Schema: `db/dbtool.py migrate` on every deploy. Demo data: `db/run_as_admin_on_ec2.py seed --yes` | Krishna (instance: Dereck) |
| Lambda + EventBridge | Marks past-deadline listings `EXPIRED` every 5 minutes; idempotent | `scripts/expiry/deploy.sh` (called by the infra deploy), `schedule.sh`, `invoke.sh`, `logs.sh`, `teardown.sh` | Krishna |
| IAM | EC2 instance role; GitHub OIDC deploy role; Lambda role with `rds-db:connect` for `expiry_lambda` only | Stack (EC2, deploy role); `scripts/expiry/deploy.sh` (Lambda role) | Dereck / Krishna |
| Secrets | RDS admin password (Secrets Manager); API's `frn_app` password (SSM SecureString). Never in Git | Stack + `infra/ec2/database.py` | Dereck |
| CloudWatch | API/nginx and deploy logs; `expiry_run` lines; alarms for EC2, RDS disk, Lambda errors → SNS | Stack + CloudWatch agent; Lambda log group from `scripts/expiry/deploy.sh` (7-day retention) | Dereck / Krishna |
| GitHub Actions | Checks on every PR (`ci.yml`); deploy on push to `main` (`deploy.yml`) | `.github/workflows/` | Ashok (checks), Dereck (deploy) |

## Security choices worth saying out loud

- **RDS is private.** Port 5432 accepts only the API's and the Lambda's security groups, never the internet.
- **Three database identities, least privilege.** The admin (Secrets Manager) applies migrations and resets demo data. `frn_app` (the API) can only use the app tables. `expiry_lambda` can only read listings, change their `status` and record runs (`db/migrations/V003`).
- **No passwords for the Lambda.** It signs in with a short-lived IAM token.
- **No NAT gateway.** The Lambda needs only the database, so it sits in private subnets without internet access.
- **No SSH, no long-lived deploy keys.** Deploys go through SSM; GitHub gets short-lived credentials through OIDC.
- **Demo identity is not real login.** `X-Demo-User` picks a seeded account, and the site is HTTP only, so keep the demo environment controlled (PRD §13).
