# Security policy

Artifact Center hosts content uploaded by its users and serves it to other people, so security reports matter to us.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue or pull request.

Include what you can of the following:

- the affected component (CLI, platform API, web app, content gateway, deployment templates);
- the version or commit;
- steps to reproduce, or a proof of concept;
- the impact you expect.

We aim to acknowledge a report within three working days and to agree on a disclosure date with you once we understand the issue.

## Supported versions

Until 1.0, only the latest release receives security fixes.

## Scope

In scope: anything that lets one user read, change or delete another user's artifacts, sessions or account; ways for artifact content to act on the platform origin or on other artifacts; bypasses of upload validation or access checks; vulnerabilities in the deployment templates in this repository.

Out of scope: content that users publish on their own instances, denial of service through sheer request volume, and findings that require a compromised server or administrator account.
