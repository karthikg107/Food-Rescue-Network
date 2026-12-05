# Student sandbox deployment

The course account was inspected through AWS Academy and Vocareum. Its current
environment is **AWS Academy Cloud Foundations – Sandbox**, rather than a persistent
Learner Lab. The authenticated sandbox instructions state:

- Only `us-east-1` is available.
- All account resources and data are deleted when the session ends.
- IAM is read-only. Use the existing `LabRole` and `LabInstanceProfile`.
- EC2 volumes must use `gp2`, up to 35 GiB. RDS storage must use `gp2`, up to 100 GiB.
- RDS must be single-AZ with no enhanced monitoring.

This mode implements those restrictions. Actual AWS deployment and acceptance
checks are still pending; local tests cannot confirm the live lab's permissions
or regional capacity. Do not expect a public URL to survive the sandbox session.
For a lasting team deployment, request a persistent Learner Lab from the professor.

## Cost requirement

**No lab session or billable AWS resources have been started by this work.**
The user requested nothing paid. Authentication does not authorize usage charges.
Both deployment modes are disabled by default:

- Student mode requires explicit school-funded usage authorization before setting
  `FRN_ALLOW_LAB_USAGE=1` locally. This is not a claim that AWS usage is free.
- Standard mode requires `FRN_ALLOW_BILLABLE_AWS=1`; it must not be used as a fallback
  when the school sandbox denies an operation.
- GitHub requires `AWS_DEPLOYMENT_ENABLED=true`; student authentication additionally
  requires `AWS_LAB_USAGE_APPROVED=true`.
- Tests, template linting and offline checks need none of these settings.

If the requirement is zero billable AWS usage, leave the settings disabled. EC2,
RDS, public IPv4, storage and logs can generate usage. Run the existing local
application/demo instead of provisioning them. The flags do not impose an AWS
billing cap or prove that funding remains available.

## Deployment after school-funded usage is authorized

1. Start the sandbox from Canvas → Cloud Foundations → Sandbox Environment only
   after usage is approved. Wait for the lab status to become ready.
2. Obtain the session's temporary AWS CLI credentials using its Details panel or
   provided IDE. Configure them locally in a named profile, including the session
   token. Keep credentials out of chat and source control.
3. Use Python 3.11+, Node 22.12+, AWS CLI, curl and the development dependencies:

   ```bash
   python3 -m venv .venv
   .venv/bin/pip install -r infra/requirements-dev.txt
   cp scripts/infra/infra.env.example scripts/infra/infra.env
   ```

4. Configure the ignored `infra.env`: `AWS_REGION=us-east-1`,
   `DEPLOYMENT_MODE=student`, `AWS_PROFILE=<your local profile>`, the absolute
   `FRN_PYTHON` path, and—only after authorization—`FRN_ALLOW_LAB_USAGE=1`.
5. Run the read-only preflight, then deploy:

   ```bash
   AWS_PROFILE=<profile> AWS_DEFAULT_REGION=us-east-1 .venv/bin/python scripts/infra/student.py preflight
   bash scripts/infra/deploy.sh
   ```

Preflight checks account identity, the existing role and the instance profile's
role membership. Deployment applies the main stack without IAM capabilities,
uses SSM to bootstrap EC2 and the database, deploys the separate expiry stack,
publishes the frontend, then checks the public site, deep links, API/database
health, CORS and Lambda connectivity. It does not erase or reseed database data.
Krishna's seed remains an explicit presentation setup step from `docs/demo-checklist.md`.
On EC2, `db/run_as_admin_on_ec2.py` automatically reads the student administrator
password from SSM, so the existing demo reset commands work in either mode.

## Credentials and IAM

Student mode creates no IAM roles, instance profiles, OIDC provider, or Secrets
Manager secret. The RDS administrator password is generated as an SSM SecureString
before stack creation and referenced through CloudFormation's supported
[`ssm-secure` RDS password reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/dynamic-references-ssm-secure-strings.html).
EC2 applies the existing migrations, creates the limited application DB role, and
stores application/expiry passwords in SSM SecureStrings. Generated values never
enter Git, CLI command arguments, release archives, or deployment log output.

The pre-created LabRole cannot be given the standard deployment's custom
`rds-db:connect` policy. Student bootstrap therefore removes `rds_iam` membership
from the restricted `expiry_lambda` database role and sets its dedicated password.
It does not edit an applied migration. Standard mode keeps RDS IAM authentication.

Private Lambda has no NAT gateway or paid interface endpoint. Deployment reads
its password from SSM and passes it through the SDK directly to the encrypted
Lambda environment. The schedule remains disabled until configuration and a
database dry run succeed. Account administrators with Lambda configuration access
can read that environment; the value is not a substitute for application access
control. The existing handler already supports this password path.

## GitHub Actions with temporary credentials

GitHub OIDC remains available for standard accounts. Student mode uses temporary
session credentials because this sandbox cannot create an OIDC provider or a role
with the necessary GitHub trust policy.

After the first successful deployment, configure repository **Actions variables**:

| Variable | Student value |
|---|---|
| `AWS_AUTH_MODE` | `student` |
| `AWS_REGION` | `us-east-1` |
| `AWS_STACK_NAME` | Your stack name, normally `food-rescue-network` |
| `AWS_DEPLOYMENT_ENABLED` | `true` only when deployment is intended |
| `AWS_LAB_USAGE_APPROVED` | `true` only after school-funded usage is authorized |

Configure these **Actions secrets**, never repository variables:
`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`.
They must all come from the same active lab session. Refresh them whenever that
session changes or expires. Do not put the Canvas password into GitHub secrets;
it is not an AWS API credential. Deployment must be run while the lab is active.

PR and main-branch checks still run with deployment disabled. A push to `main`
deploys only when the explicit enablement and funding settings are satisfied.
Expired credentials fail the job; the workflow does not try a different account.
After the sandbox resets, rerun initial provisioning before trying a code release.

## Verification and cleanup

Run the smoke check again after a deploy, with the same approved profile/settings:

```bash
AWS_PROFILE=<profile> AWS_DEFAULT_REGION=us-east-1 FRN_ALLOW_LAB_USAGE=1 \
  .venv/bin/python scripts/infra/check.py --stack food-rescue-network
```

Smoke checks do not reserve food, reseed data or expire listings. The Lambda dry
run still invokes AWS services, so funding authorization is required. Full team
acceptance (including seed data, reservation concurrency and pickup expiry) is
documented in `docs/demo-checklist.md`.

`bash scripts/infra/teardown.sh` asks for the exact stack name and deletes the
student expiry stack before the main stack. It never calls the standard expiry
IAM teardown and never deletes or edits LabRole/LabInstanceProfile. It deletes
only password parameters tagged with the matching stack name. Untagged or foreign
parameters are preserved. The sandbox will also remove resources at session end.
