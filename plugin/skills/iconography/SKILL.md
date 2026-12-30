---
name: iconography
description: Design, review or implement app icons in the Space Monkey family. Use for a new or updated launcher, home screen icon, favicon, Windows tray icon or Mac menu bar mark for one of my apps. Covers concept sheets and reuse of the chosen color and monochrome designs. Leave in-app action glyphs and unrelated logos to their own design systems.
---

# Space Monkey iconography

Open the two reference images beside this file before designing. Use the images themselves as visual inputs when the image tool supports them. They are the approved designs. The letters refer to the original review rounds.

- [G · Quiet color](references/G-quiet.png) for launchers, home screens and color app identity.
- [L · Simplified monochrome](references/L-simplified.png) for tray and menu bars. For a tiny browser favicon, compare both at its display size and keep the clearest recognizable version that fits the app.

## Where to look, and where not

The two sheets are the only style reference. They are examples of the family, not a list of every app,
and a new icon needs nothing added to them. Read only the folder of the app being worked on. Another
app's folder, icons included, is read only when the person names that app.

## Find the pair

Both sheets have the same positions, numbered left to right from the top. For an existing app, use its chosen pair as source art. Preserve its silhouette, tilt, expression and colors. Regenerate only when a redesign or a missing detail calls for it.

| Cell | G | L |
|---|---|---|
| 1 | Red smiling horned agent with three satellites on petrol teal | Horns, grin and eyes alone |
| 2 | Tilted smiling ivory dictation microphone on orange | Capsule and short stem |
| 3 | Pink soap bar and two bubbles on plum for screen capture | Bar, curved glint and one bubble |
| 4 | Clipboard, wavy pasta and tomato on gold for sharing snippets | Folded sheet, one wave and tomato |
| 5 | Smiling space chimp in a helmet on teal | Face, ears and antenna |
| 6 | Flying envelope on turquoise for messaging | Envelope, V fold and short wings |
| 7 | Open book with a rising chart on plum for dashboards | Three bars and book baseline |
| 8 | Winged stone guardian on disks against orange for data storage | Profile and swept wing |
| 9 | Scored ivory cube with red dot on teal for a design system | Cube, Y cut and dot |

## Design a new pair

Read the app description and inspect the app's own existing artwork. Find one familiar object or character and one memorable twist tied to the name, purpose or story. Keep the joke understandable without lettering. Pick a distinct silhouette beside its siblings on the sheets. The family resemblance comes from the shapes and attitude, so vary the background color across apps.

For concept art use the image generator. Describe the subject, the identifying feature and the intended size, then adapt these directions. Generate only the requested treatments.

**G.** One large, optically centered subject with comfortable margins on an uninterrupted square field of saturated color. Aim for a witty midcentury screen print with bold flat planes, asymmetric curves, tapered angles and restrained ink texture. Pair warm ivory and vermilion with petrol teal, orange, turquoise, gold or plum. Use a friendly confident expression when the subject has a face. Give objects personality through tilt or shape. Keep sparkles, scenery, floating triangles, cast shadows, extra orbits, lettering and glossy effects out. Details intrinsic to the subject, like the satellites in G1, stay.

**L.** Use the chosen color drawing as the subject reference and L as the reduction guide. Keep one unmistakable contour and carve out just enough negative space for the expression or signature detail. Use one solid ink, broad openings and no tile. Drop secondary parts before shrinking the face. The white paper in the sheet stands for empty space. For a real template, the outside and the cutouts must be transparent.

## Review and handoff

- For exploration, show labeled comparisons in a local HTML page when useful. Keep the art free of labels. Give each option a stable ID, room for notes and a way to save feedback. Reuse the chosen sheet unchanged for comparison. Keep this stage separate from implementation.
- Check the color design beside its siblings on the G sheet and under the target launcher mask. Preview the small mark at 16, 18, 22 and 32 pixels on both light and dark bars. Check that gaps stay open and similar shapes remain distinguishable. Simplify if the face or key detail disappears.
- When asked to implement, work on the named app only. Inspect its asset pipeline, platform requirements and project instructions. Keep the original sheets intact. Isolate the chosen cell without gutters or neighbors. The sheets are concept art, so check source resolution and redraw faithfully when needed for larger exports. Verify actual assets and integration at the requested sizes. Flag any conflict with an older project style before changing that project's rules.
- When adding the approved icon to an app repository, center its color artwork directly below the existing README title and before the introduction. Keep the title as written. Use a repository-relative image in `<p align="center">` with descriptive alt text and an explicit width (128 px by default). Reuse or update an existing logo there instead of duplicating it. Check the rendered placement at phone and desktop widths.
