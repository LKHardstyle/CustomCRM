# ADR 0004: The sign-in callback's checks stay in the route

Status: accepted (2026-12-07)

The Entra callback route checks a sign-in itself: the sealed sign-in cookie, its 10-minute expiry, the state compare, Entra's error and the code. Only then does it hand Entra's answer to the Session module. These checks are what binds a sign-in to the browser that started it, so what the browser sees (cookies and redirects) is their natural interface. They are tested there, through HTTP with a fake Entra.

## Considered Options

- **A separate sign-in flow module** (begin, then complete, with the route only translating outcomes into cookies and redirects) was rejected. Its one caller would be the route, which would still have to turn every outcome into a cookie and a redirect. The module would move the checks rather than concentrate them. Most of what made it look worthwhile, the access rule, already moved into the Session module. Reopen this if a second sign-in path needs the same checks, such as another identity provider.
