"""The Ed25519 public key (base64, 32 bytes) that signs Cinder's prebuilt patch maps.

The private half never goes in the repo: its seed stays in the signing vault and CI reads it
from the CINDER_MAP_SIGNING_KEY secret. See docs/patch-maps.md.
"""
PUBLIC_KEY = "Z6CsQxL7msTuKwDgB92shKBDCxy3uMSSJnKfOOeID6Y="
