"""Verification primitives for Google Identity Services sign-in.

This module deliberately has no account creation or email-based lookup.  It
only converts a Google-verified ID token into a small internal identity that
the API can resolve through an explicit ``ExternalIdentity`` mapping.

The endpoint accepts an ID token in an explicit JSON request body; it does not
use cookies, redirects, account-linking challenges, or a Google access token.
Google validates the credential before Archer issues its own session token.
"""
from dataclasses import dataclass
from typing import Any, Callable, Mapping, Optional



GOOGLE_PROVIDER = "google"
GOOGLE_CANONICAL_ISSUER = "https://accounts.google.com"
VALID_GOOGLE_ISSUERS = frozenset({"accounts.google.com", GOOGLE_CANONICAL_ISSUER})
MAX_GOOGLE_SUBJECT_LENGTH = 255


class GoogleIdentityVerificationError(ValueError):
    """Raised when a credential cannot establish a verified Google identity."""


@dataclass(frozen=True)
class VerifiedGoogleIdentity:
    provider: str
    issuer: str
    subject: str
    email_at_link_time: Optional[str]
    hosted_domain: Optional[str] = None


TokenVerifier = Callable[[str, str], Mapping[str, Any]]


def canonical_google_issuer(issuer: object) -> str:
    """Map Google's two documented issuer spellings to one database value."""
    if not isinstance(issuer, str) or issuer not in VALID_GOOGLE_ISSUERS:
        raise GoogleIdentityVerificationError("Invalid Google issuer")
    return GOOGLE_CANONICAL_ISSUER


def normalize_google_email(value: object) -> Optional[str]:
    """Return one conservative canonical form without Gmail alias rewriting."""
    if not isinstance(value, str) or not value or value != value.strip() or len(value) > 254:
        return None
    local, separator, domain = value.rpartition("@")
    if not separator or not local or not domain or any(character.isspace() for character in value):
        return None
    return f"{local.casefold()}@{domain.casefold()}"


def normalized_hosted_domain(value: object) -> Optional[str]:
    if not isinstance(value, str) or not value or value != value.strip():
        return None
    domain = value.casefold()
    if "@" in domain or "." not in domain or len(domain) > 253:
        return None
    return domain


def google_is_authoritative_for_email(identity: VerifiedGoogleIdentity) -> bool:
    """Google is authoritative for Gmail and a matching signed Workspace hd."""
    if not identity.email_at_link_time or "@" not in identity.email_at_link_time:
        return False
    domain = identity.email_at_link_time.rsplit("@", 1)[1]
    return domain == "gmail.com" or identity.hosted_domain == domain


def _verify_with_google_auth(credential: str, audience: str) -> Mapping[str, Any]:
    """Verify a Google-signed token using google-auth and Google's public keys."""
    try:
        from google.auth import exceptions as google_exceptions
        from google.auth.transport.requests import Request
        from google.oauth2 import id_token
    except ImportError as exc:  # pragma: no cover - dependency installation issue
        raise GoogleIdentityVerificationError("Google verification is unavailable") from exc

    try:
        # verify_oauth2_token validates Google signing keys, the provided
        # audience, and expiry before returning the claims.
        return id_token.verify_oauth2_token(credential, Request(), audience=audience)
    except (ValueError, google_exceptions.GoogleAuthError) as exc:
        raise GoogleIdentityVerificationError("Invalid Google credential") from exc


def verify_google_id_token(
    credential: object,
    web_client_id: object,
    *,
    token_verifier: Optional[TokenVerifier] = None,
) -> VerifiedGoogleIdentity:
    """Verify an ID token and return only stable data suitable for lookup.

    ``token_verifier`` is an intentional test seam.  Runtime callers use the
    maintained ``google-auth`` implementation above; tests never need live
    Google credentials or network access.
    """
    if not isinstance(web_client_id, str) or not web_client_id.strip():
        raise GoogleIdentityVerificationError("Google client ID is not configured")
    if not isinstance(credential, str) or not credential or len(credential) > 16_384:
        raise GoogleIdentityVerificationError("Invalid Google credential")

    verifier = token_verifier or _verify_with_google_auth
    try:
        claims = verifier(credential, web_client_id.strip())
    except GoogleIdentityVerificationError:
        raise
    except (TypeError, ValueError) as exc:
        raise GoogleIdentityVerificationError("Invalid Google credential") from exc

    if not isinstance(claims, Mapping):
        raise GoogleIdentityVerificationError("Invalid Google credential")

    issuer = canonical_google_issuer(claims.get("iss"))
    subject = claims.get("sub")
    if (
        not isinstance(subject, str)
        or not subject
        or subject != subject.strip()
        or len(subject) > MAX_GOOGLE_SUBJECT_LENGTH
    ):
        raise GoogleIdentityVerificationError("Invalid Google subject")

    # Email is never used to select or merge an Archer account.  Retain it for
    # future audit/display only when Google marks the returned address verified.
    email_at_link_time = normalize_google_email(claims.get("email")) if claims.get("email_verified") is True else None
    return VerifiedGoogleIdentity(
        provider=GOOGLE_PROVIDER,
        issuer=issuer,
        subject=subject,
        email_at_link_time=email_at_link_time,
        hosted_domain=normalized_hosted_domain(claims.get("hd")),
    )
