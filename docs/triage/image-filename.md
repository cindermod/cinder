# ImageFilename: a tooltip with the file name on image hover

Vencord adds `title` (the file name, or the full URL for GIF hosts and with `showFullUrl`) to the image element in the message accessories. Static triage only (2026-12-19).

## What it needs on Phoenix

1. **The image tile and its URL.** Image attachments and embeds render in the media mosaic. Candidates on 2.0.101989:
   - The ALT badge code sits in `0xe76954b`. Its strings are `media-alt-button-{}-{}`, `MEDIA_MOSAIC_ALT_TEXT_CTA` and "Image Description (Alt Text)".
   - The hover element id is `mosaic-item-hover` (docs/render-hooks-plan.md).

   The tile builder that has the attachment (filename, url) in hand is not located yet.
2. **A tooltip on that element.** Phoenix's tooltips are leyline/mana-gpui components:
   - `leyline/src/tooltip.rs`, `leyline/src/hosted/tooltip.rs`, `hosted/rich_tooltip.rs`, `hosted/void_tooltip.rs`
   - `mana-gpui/src/components/anchored_tooltip.rs`

   Cinder cannot attach a tooltip to a Phoenix element today. The only plugin tooltips are lines appended to the message time's existing tooltip (ui/message_header.cpp). render-hooks-plan.md lists the two ways:
   - "wrap with listeners" (B1): wrap Phoenix's element in a Div with hover/tooltip handlers;
   - the overlay with hit regions (3.D).

   ImageFilename is one of the users of either.

## Estimate

M to L. Most of the work is the generic tooltip piece (wrap or overlay), which then also serves MemberListDecorators, PlatformIndicators and ShowHiddenThings tooltips. Finding the mosaic tile builder with the URL is M. Both need live checks in the sandbox.
