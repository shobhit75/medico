# GitHub branch protection and clinical schema review

This file is an implementation checklist. Committing CODEOWNERS does not enable repository protection by itself.

## Ruleset for `main`

In GitHub repository Settings → Rules → Rulesets, create an active branch ruleset targeting `main` with:

- Require a pull request before merging.
- Require at least one approval from a reviewer other than the PR author.
- Require review from Code Owners for changes covered by `.github/CODEOWNERS`.
- Dismiss stale approvals when new commits are pushed.
- Require all conversations to be resolved.
- Require status checks: `backend`, `frontend`, `container-validation`, and `e2e-smoke`.
- Require branches to be up to date before merging.
- Block force pushes and branch deletion.
- Restrict bypass permissions; do not allow routine administrators to bypass review.

The exact status-check names should be selected from GitHub's check-run picker after the workflow has executed successfully.

## Clinical schema review

Every schema pull request must state the assessment number, clinical impact, migration and data compatibility, backup/rollback approach, and evidence of tests against a clean PostgreSQL database. Numbered SQL migration files are immutable after application; corrections must be a new migration.

## Verification evidence to retain

After enabling the ruleset, capture the ruleset summary and a test PR showing that merging is blocked when an approval or required status check is missing. Do not mark Assessment 10 complete until that evidence exists.
