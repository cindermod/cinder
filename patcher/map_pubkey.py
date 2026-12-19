"""The Ed25519 public key (base64, 32 bytes) that signs Cinder's prebuilt patch maps.

The private half never goes in the repo: its seed is derived from a Bitwarden item and CI reads it
from the CINDER_MAP_SIGNING_KEY secret. See docs/patch-maps.md.
"""
PUBLIC_KEY = "JWzcF4OamjkgA2olQrE8dghVTnYNe65knRUFEXcGUGY="
