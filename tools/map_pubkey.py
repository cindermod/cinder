"""The Ed25519 public key (base64, 32 bytes) that signs Cinder's prebuilt patch maps.

Empty until the signing key is made: the private key never goes in the repo (CI reads it from the
CINDER_MAP_SIGNING_KEY secret). See docs/patch-maps.md.
"""
PUBLIC_KEY = ""
