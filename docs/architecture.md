# Architecture

What runs where on AWS, for the demo's architecture step (PRD §10 and §17, step 6).
One region, no NAT gateway, no load balancer, single-AZ database (PRD cost notes).
Every resource is tagged `Project=food-rescue-network`.

```mermaid
flowchart LR
    user([Browser<br/>provider / recipient / admin])
    dev([Team terminal<br/>git push, scripts])

    subgraph AWS["AWS (one region)"]
        s3[("S3 static website<br/>frontend: React build")]
        subgraph VPC["VPC"]
            subgraph pub["Public subnet"]
                ec2["EC2: Node.js API<br/>port 8080, systemd<br/>IAM instance profile"]
            end
            subgraph priv["Private subnets"]
                rds[("RDS PostgreSQL 16<br/>private, port 5432")]
                lambda["Lambda frn-listing-expiry<br/>Python 3.13, IAM DB auth"]
            end
        end
        eb["EventBridge rule<br/>frn-listing-expiry-schedule<br/>rate(5 minutes) / 1 min in demo"]
        ssm["SSM Parameter Store<br/>/frn/db/app-password"]
        cw["CloudWatch Logs<br/>/frn/api, /aws/lambda/frn-listing-expiry"]
        sns["SNS (optional)<br/>reservation notice"]
        art[("S3 artifacts bucket<br/>backend releases")]
    end

    user -->|HTTP| s3
    user -->|"REST + X-Demo-User"| ec2
    ec2 -->|SQL, own DB user| rds
    ec2 -.->|reads password at start| ssm
    ec2 -.->|after a reservation| sns
    eb -->|invokes| lambda
    lambda -->|"UPDATE listings → EXPIRED<br/>INSERT expiry_runs"| rds
    ec2 -.->|request log| cw
    lambda -.->|expiry_run JSON line| cw
    dev -->|frontend build + upload| s3
    dev -->|"deploy.sh: package → S3 → SSM Run Command"| art
    art --> ec2
```

## Who owns what

| Component | What it does | Created / operated by | Owner |
|---|---|---|---|
| S3 website | Serves the React app (`frontend/`) | `frontend/scripts/deploy-frontend.sh` | Ashok (bucket: Dereck) |
| EC2 + API | REST API, role checks, atomic reservations | `backend/deploy/bootstrap-ec2.sh`, `backend/deploy/deploy.sh` | Karthik (instance: Dereck) |
| RDS PostgreSQL | Listings, reservations, users, locations; browse and impact views | Schema: `db/dbtool.py migrate` (from EC2). Instance: infra scripts | Krishna (instance: Dereck) |
| Lambda + EventBridge | Marks past-deadline listings `EXPIRED`, every 5 minutes; idempotent | `scripts/expiry/deploy.sh`, `schedule.sh`, `invoke.sh`, `teardown.sh` | Krishna |
| IAM | EC2 instance profile; Lambda role with `rds-db:connect` for `expiry_lambda` only | Infra scripts; Lambda role in `scripts/expiry/deploy.sh` | Dereck / Krishna |
| SSM Parameter Store | API database password (SecureString), never in Git | Infra scripts | Dereck |
| CloudWatch Logs | API request log, one `expiry_run` line per Lambda run | CloudWatch agent on EC2; Lambda log group from `scripts/expiry/deploy.sh` (7-day retention) | Dereck / Krishna |
| GitHub Actions | Frontend, backend and integration checks on every PR (`docs/ci.md`) | `.github/workflows/ci.yml` | Ashok |
| Deploy pipeline | Push to `main` → build → deploy (checklist A8) | To be added | Dereck |

## Security choices worth saying out loud

- **RDS is private.** Port 5432 accepts only the API's and the Lambda's security groups, never the internet.
- **No passwords for the Lambda.** It signs in to Postgres with a short-lived IAM token as `expiry_lambda`, a role that can only read listings, change their `status`, and record runs (`db/migrations/V003`).
- **No NAT gateway.** The Lambda needs only the database, so it sits in private subnets without internet access, and it doesn't call SNS.
- **Secrets stay out of Git.** The API password lives in SSM Parameter Store; `.env` files are git-ignored.
- **Deploys don't use SSH.** They go through S3 and SSM Run Command.
- **Demo identity is not real login.** `X-Demo-User` picks a seeded account, so keep the demo environment controlled (PRD §13).
