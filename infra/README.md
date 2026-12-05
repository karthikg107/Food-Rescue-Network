# AWS infrastructure and delivery

Owner: **Dereck**. This directory implements the infrastructure work for the course project.
It has been designed for one disposable demo environment per AWS account/region.
The Lambda names and `/frn/db/app-password` are shared with Krishna's existing scripts.

**For the provided student account, follow [STUDENT-LAB.md](STUDENT-LAB.md).**
Student mode is the default: it reuses LabRole/LabInstanceProfile, uses `gp2`, and
requires `us-east-1`. The verified Cloud Foundations sandbox deletes resources at
session end. Live deployment is disabled until school-funded usage is explicitly
authorized; no paid resources have been started. The standard account differences
below apply only when `DEPLOYMENT_MODE=standard` is deliberately selected.

## Architecture

```mermaid
flowchart LR
  Visitor[Student / provider] --> S3[S3 static website]
  Visitor --> Nginx[EC2 nginx :80 /api]
  Nginx --> API[Backend on 127.0.0.1:8080]
  API --> RDS[(Private PostgreSQL RDS)]
  Schedule[EventBridge every 5 minutes] --> Lambda[Expiry Lambda in private subnets]
  Lambda --> RDS
  GitHub[GitHub Actions / main] --> OIDC[Temporary IAM credentials]
  OIDC --> S3
  OIDC --> SSM[Systems Manager deployment]
  SSM --> Nginx
  Nginx --> CW[CloudWatch logs and alarms]
```

`stack.yaml` creates a VPC, one public subnet, two private subnets, route tables,
an internet gateway, EC2 (an Elastic IP only in standard mode), private RDS PostgreSQL 16, an S3
website bucket, a private artifact bucket, instance and deployment roles,
CloudWatch logs, three alarms, and an SNS alarm topic. No NAT gateway or SSH key is needed.
After migrations, student mode deploys `student-expiry.yaml` with the shared role.
Standard mode uses the existing `scripts/expiry/` to provision its separate role.

The S3 website and EC2 API use HTTP for the course demo, matching the existing
frontend deployment model. Do not use real accounts or sensitive data here.
Internet-facing production deployment needs HTTPS (CloudFront/ACM and an HTTPS
API endpoint) and real authentication. The current user switcher is demo identity.
Account-level S3 Block Public Access must permit this public website policy;
the scripts deliberately do not change account-wide settings.

## What is ready and what is pending

- Infrastructure is declared in CloudFormation and deployed by `scripts/infra/deploy.sh`.
- EC2 uses IMDSv2 and Systems Manager; only HTTP is exposed, and RDS accepts the
  API security group plus the expiry Lambda security group.
- In standard mode, RDS generates its administrator password in Secrets Manager. EC2 applies
  migrations as that administrator, then creates the limited `frn_app` role and
  stores its generated password in SSM SecureString `/frn/db/app-password`.
  The backend receives application credentials through a root-readable runtime
  environment file; its service cannot access EC2 instance metadata. Student mode
  uses SSM SecureStrings and password authentication for the restricted expiry role.
- nginx implements CORS for the exact frontend origin, `X-Demo-User`, and the
  required methods. Requests under `/api/` are forwarded without that prefix.
- Logs include nginx requests/errors, application stdout/stderr, cloud-init,
  SSM deployment output and the existing Lambda logs. Retention is seven days.
- Alarms cover EC2 status checks, low RDS disk space and expiry Lambda errors. Set `ALARM_EMAIL` and
  confirm the subscription to receive notifications. Application availability
  monitoring beyond deployment health checks remains future work.
- PRs run frontend tests/lint/build and infrastructure/Lambda checks.
  Pushes to `main` run the checks and then deploy with GitHub OIDC when configured.
- **Not yet deployed to AWS.** Account access and target region are still needed.
- Karthik's Node.js backend is included and connected through `backend/install.sh`
  and `backend/start.sh`. EC2 installs Node.js 22, installs production dependencies
  as the application user, and checks database connectivity through `/api/health`.
  `/infra-health` only confirms nginx is ready. If backend hooks are absent in a
  future source tree, the frontend falls back to clearly labeled demo mode.

The administrator password handling follows [RDS managed passwords](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html).
The deployment trust policy follows [GitHub's AWS OIDC guidance](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
and restricts access to this repository's configured branch.

## Details needed before the first deployment

1. **AWS account ID and account type:** personal account or a course/Learner Lab account.
   Course accounts may forbid IAM role creation, OIDC, or RDS; bring any lab restrictions.
2. **AWS region:** for example `eu-central-1`, or the region required by the course.
3. **Local AWS access:** sign in with AWS CLI SSO or configure a course-provided
   profile on your machine, then provide the **profile name**. For temporary lab
   credentials, configure the session token locally too. Do not paste credentials
   into chat or commit them. Access must support CloudFormation, IAM, EC2/VPC,
   RDS, S3, Lambda, EventBridge, SSM, Secrets Manager, CloudWatch and SNS.
4. **GitHub access:** sign in locally with `gh auth login` and have write access
   to `karthikg107/Food-Rescue-Network`, including permission to push workflow files
   and manage repository Actions variables. The current local GitHub token is invalid.
5. **Alarm email** (optional) and your course's AWS spending limit. EC2, RDS,
   EBS, public IPv4, Secrets Manager and logs can incur charges; teardown removes
   the demo database without a final snapshot.
6. **Pipeline requirement:** the implementation uses GitHub Actions. If your
   rubric explicitly requires AWS CodePipeline/CodeBuild, bring that requirement
   before deployment so the delivery layer can be adjusted.

No custom domain, SSH key, or manually created database is required. If the AWS
account already has a GitHub OIDC provider, bring its ARN so it can be reused.

## First deployment

Requires AWS CLI, Node.js 22.12+, Python 3.11+ with pip, curl, and authenticated AWS access.
Provisioning resources is billable; first check the selected identity.
Student account instructions and funding controls are in `STUDENT-LAB.md`. For a
standard account, set `DEPLOYMENT_MODE=standard` and set `FRN_ALLOW_BILLABLE_AWS=1`
only after billable usage has been explicitly authorized.

```bash
python3 -m venv .venv
.venv/bin/pip install -r infra/requirements-dev.txt
cp scripts/infra/infra.env.example scripts/infra/infra.env
# Edit region, optional AWS_PROFILE, alarm email and existing OIDC ARN.
# Set FRN_PYTHON to the absolute path of .venv/bin/python in infra.env.
aws sts get-caller-identity
bash scripts/infra/deploy.sh
```

The script deploys the stack, uploads a checksummed release, waits for SSM,
installs EC2 configuration, applies migrations, configures the app database role,
deploys the expiry Lambda/schedule, and tests/builds/publishes the frontend.
It never seeds or resets existing data. The default engine minor release is
`16.16`, [released by AWS in November 2026](https://aws.amazon.com/about-aws/whats-new/2026/11/amazon-rds-postgresql-18-7-17-12-16-16-15-20-14-25/).
Verify its availability in the chosen region before deployment. CloudFormation's
`DatabaseEngineVersion` parameter (set through `DATABASE_ENGINE_VERSION` in
`infra.env`) can select another supported PostgreSQL 16 minor.

If the stack fails, inspect CloudFormation events and fix the reported resource.
If the source deployment fails, inspect the printed SSM command ID and the
`/<project>/deploy` log group. Rerunning the deployment is safe; migrations use
checksums and an advisory lock, and the expiry script updates existing resources.

## Enable automatic deployments

After the first successful AWS deployment, add these **repository Actions variables**
(Settings → Secrets and variables → Actions → Variables):

| Variable | Value |
|---|---|
| `AWS_REGION` | Chosen region |
| `AWS_STACK_NAME` | `food-rescue-network` unless changed |
| `AWS_DEPLOY_ROLE_ARN` | CloudFormation output `DeploymentRoleArn` |
| `AWS_AUTH_MODE` | `oidc` for standard accounts; `student` uses the separate lab instructions |
| `AWS_DEPLOYMENT_ENABLED` | `true` only after usage authorization and initial provisioning |

The standard role uses short-lived OIDC credentials; no AWS access-key secrets are needed.
Push the changes to `main`, or run **Deploy to AWS** manually from `main`.
Deployments from other branches cannot assume the role. If you change the branch,
change both workflow branch filters and the CloudFormation `GitHubBranch` parameter.
If these variables are absent or deployment enablement is not true, checks run and
deployment is skipped. Student mode uses the session credentials and additional
funding approval described in `STUDENT-LAB.md`.

The pipeline serializes deployments. It sends a source archive to EC2 using SSM,
applies migrations, installs/restarts the backend if present, checks `/health`,
updates the expiry Lambda and publishes the frontend. A failed backend health
check restores the previous application release and fails the pipeline. Schema
migrations are not rolled back; write migrations compatible with the previous app.
Releases on S3 expire after 14 days; EC2 keeps the five most recent releases and
the active release. Backend dependency installation must be
repeatable and must not mutate database data.

## Backend deployment integration

The included hooks connect the backend to this infrastructure deployment:

```text
backend/start.sh       required: exec the API, binding 127.0.0.1:$PORT
backend/install.sh     optional: install dependencies as the unprivileged frn user
```

The machine provides Node.js 22, npm, Python 3, pip, nginx and the AWS CLI.
The Node archive checksum is checked against the official release manifest.
An alternative runtime needs to be added to EC2 provisioning before use.
`install.sh` starts in `backend/`, has no sudo, and should create a local virtual
environment if needed. `start.sh` must keep the API in the foreground using `exec`.
The application tree is read-only at runtime; writable state belongs in `/var/lib/frn`
or temporary files. Write logs to stdout/stderr and do not log credentials.

Environment: `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER=frn_app`, `DB_PASSWORD`,
`DB_SSL=verify`, `DB_SSL_CA`, `HOST=127.0.0.1`, `PORT=8080`, `CORS_ORIGINS`, `AWS_REGION`,
`NODE_ENV=production`.
`GET /health` must return 2xx when the API is ready, including database connectivity.
The public health URL is `<ApiBaseUrl>/health`.
Follow `docs/integration-notes.md` and `docs/api-contract.md` for the endpoints and
server-side role/ownership checks. This stack uses its own `frn-api` service and
root-only credential loader; the standalone scripts under `backend/deploy/` are
an alternative deployment and should not be run on the same instance.
The runtime DB role can access the application
tables and reporting views but cannot apply migrations or administer the database.

## Demo data and verification

Open a Systems Manager session on the EC2 instance after deployment:

```bash
aws ssm start-session --target <ApiInstanceId>
```

The AWS CLI Session Manager plugin is needed for an interactive session. For
database operations use a root shell, load the SSM app password only into the
process environment, and run the checked-in database tools with the verified
RDS CA bundle. Administrative migrations are already run by deployment.
Ask Krishna to load `db/seeds/demo_seed.sql` deliberately for the presentation;
normal deployments do not seed data. Use the complete acceptance walkthrough in
`docs/demo-checklist.md` once the backend is available.

Verify the S3 site, refresh a deep link such as `/my-reservations`, check CORS
preflight and API health, inspect CloudWatch logs, invoke Lambda twice to verify
idempotency, and push a small change to `main` to demonstrate automatic delivery.

## Local checks

```bash
.venv/bin/pip install -r infra/requirements-dev.txt
# Install shellcheck, then place cfn-lint and the venv on PATH.
PATH="$PWD/.venv/bin:$PATH" FRN_PYTHON="$PWD/.venv/bin/python" bash scripts/infra/validate.sh
cd frontend
npm ci
npm test
npm run lint
npm run build
```

CloudFormation validation and unit tests cannot verify account permissions, regional
capacity, IAM propagation, EC2 boot or actual AWS connectivity. Run the acceptance
checks after live deployment. No AWS resources were created during local checks.

CI also runs integration tests against a disposable PostgreSQL 16 service. These
exercise migration/application-role bootstrap, application writes, restricted
privileges, real expiry SQL, idempotency and the database consistency checks.
To run them locally, use an isolated database named `foodrescue`, then set
`FRN_TEST_DB_IS_DISPOSABLE=yes`, `FRN_TEST_DB_HOST=127.0.0.1`, `FRN_TEST_DB_PORT`,
`FRN_TEST_DB_USER`, and `FRN_TEST_DB_PASSWORD` before running unittest discovery.
**These tests deliberately reload the fictional seed data.** The flag is required
and non-loopback hosts are rejected. Local validation used PostgreSQL 18; the
PostgreSQL 16 run will be confirmed when GitHub executes the workflow.

## Remove demo resources

```bash
bash scripts/infra/teardown.sh
```

Confirm the printed account/region and type the stack name. This deletes the
database, website files, artifact files, expiry resources and CloudFormation stack,
then the app-password parameter. Lambda ENIs can take time to disappear; rerun if
the existing expiry teardown asks you to wait. Review the final tagged-resource
list and any manually created RDS snapshots or resources. CloudFormation database
replacement takes a snapshot, which must be reviewed separately. An OIDC provider
supplied through `ExistingGitHubOidcProviderArn` remains owned by its original creator.
