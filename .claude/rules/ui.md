---
paths:
  - "ui/**"
  - "tests/**"
---

# The page

- `app.js` begins with small helpers (`$`, `make`, `run`, `call`, `say`). Use them. `run` shows an error to the listener by itself.
- Text from the library goes in through `textContent` or `make`, never `innerHTML`. The content policy in `app/tauri.conf.json` allows nothing from the internet; keep it so.
- Every button has a name for screen readers, works with the keyboard, and shows focus. `Esc` always goes one step back.
- Deleting asks first. What can be put back is done at once and offers **Undo** in the notice (`say(text, undo)`).

## Colours

- All colours are set in OKLCH at the top of `style.css`, light and dark together with `light-dark()`. Use those variables; do not write a colour into a rule.
- Text keeps a contrast of at least **4.5:1**, controls and their edges **3:1**, also on translucent surfaces over a black or a white cover. Measure it.
- The six accents are 60 degrees of hue apart and equal in contrast. A new one needs a line in that list, solved to the same contrast, and a button in `index.html`.

## Tooltips

- Never `title`: the system draws those over our menus, and WebKit on Linux keeps an old one. Use `data-tip` in `index.html` and `tip` in `make`; the end of `app.js` shows them. A button still needs its `aria-label`.

## Traps

- Many short class names have a meaning already: `.off` and `.on` switch icons in full screen, `.choice` is a row in the playlist picker. Search `style.css` before you make a new one.
- `app.js` is one script with one scope. Search for a name before you add it at the top level.
- The page also runs in WebKit, on macOS and Linux. Check that a new CSS or JavaScript feature exists there, or do without it when it does not.

## Visualizers

- One file each in `ui/visuals`; `ui/visuals/index.js` tells what a frame gets and how to add one. WebGL2 only, no libraries.
- They follow the music: quiet parts small and dim, lively music faster and stronger in colour. They stay a little calmer than the music, move less when the system asks for that, and rest when paused.
- Drift is not like that: it is a plain slideshow. The music decides only when the next photo comes; nothing moves, pulses or changes its light with it.
- Show a few moving sketches and let the maintainer choose before finishing one.

## Tests

- A scene in `tests/*.test.mjs` tells one thing a listener does. `tests/app.mjs` has the helpers: `until` waits for something, `is` is for what must be true now, `click` uses the mouse and waits until nothing covers the place.
- Functions given to `until`, `is` and `js` run in the page. They see only the helpers in `inPage` and the arguments after them, nothing from the test file.
- Wait for what the listener would see, not for a time. Break the code once to see the new scene fail.
- Never play on "System default" in a test: somebody may be listening there. Choose it only while the queue is empty.
