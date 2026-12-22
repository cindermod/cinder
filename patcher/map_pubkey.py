"""The Ed25519 public key (base64, 32 bytes) that signs Cinder's prebuilt patch maps.

The private half never goes in the repo: tools/mapkey.py and the
CINDER_MAP_SIGNING_KEY variable hold it where maps are signed. See docs/patch-maps.md.
"""
PUBLIC_KEY = "JWzcF4OamjkgA2olQrE8dghVTnYNe65knRUFEXcGUGY="
