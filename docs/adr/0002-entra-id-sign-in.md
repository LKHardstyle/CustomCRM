# ADR 0002: Sign-in through Entra ID, with access and Roles managed in Entra

Status: accepted (2026-12-06)

Users sign in through Microsoft Entra ID over plain OIDC (no vendor SDK, so another provider is a configuration change). Whether someone may use the CRM, and whether they are a **Member** or an **Admin**, is decided only by membership of two Entra groups. The CRM has no screens for managing Users or Roles, because IT already manages people in Entra, and a second place to grant or revoke access would drift out of step with it. Users are identified by their permanent Entra object ID, never by email address, because email addresses change. Users who lose access are kept as **Deactivated**, so their name stays attached to their past work.

## Considered Options

- **A fixed session maximum (8 hours)** was rejected. Active Users must be able to stay signed in through a long day. Instead, the server rechecks each session with Entra every 10 minutes using the refresh token. A User who is disabled or removed from the groups loses access within 10 minutes, and Entra's own policies decide when someone must sign in again. Sessions also end after 1 hour without activity.
- **Roles assigned inside the CRM by Admins** were rejected, so that access is managed in one place. The cost: IT must keep every member of the admin group in the main CRM group too.
- **Instant revocation through Entra's logout notifications** was rejected as more moving parts than a 10-minute window justifies.
