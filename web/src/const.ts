// Replaces the Manus OAuth portal handoff. This deployment authenticates with
// the capsule's own recovery-token boundary, so "start login" is simply
// showing the local login form rather than navigating to an identity provider.
export const SESSION_COOKIE = "b1mu_session";
export const UNAUTHED_ERR_MSG = "Please login (10001)";
