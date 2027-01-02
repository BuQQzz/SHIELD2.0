/** How a page looks at a phone's size, measured inside the page (pageCheck.ts) */

/** How a page fits a phone's screen */
export interface PhoneFit {
  /** Pixels it reaches past the screen's right edge */
  over: number;
  /** What reaches past it, widest first: "div.row (101 px)" */
  wide: string[];
  /**
   * Texts drawn over each other, in pairs, each with its element and box. A
   * label given a new top but still held at the bottom was stretched over the
   * caption; without the box, Bonsai 2.5 MTP took the report for an old one
   * and went looking for a browser again (2026-12-30)
   */
  overlaps: [string, string][];
  /** No viewport line: a phone shows the desktop page, shrunk */
  noViewport: boolean;
  /**
   * Smaller things a person may call weird. Told only that nothing sticks
   * out or overlaps, Bonsai 2.5 MTP worked out letter widths in its head for
   * ten minutes; the page had faint emoji behind its headline, cramped boxes
   * and fields an iPhone zooms in on (website test, 2026-12-30)
   */
  /** Emoji placed over or behind text, with that text */
  behind?: [string, string][];
  /** Text squeezed into a narrow box, three lines or more */
  cramped?: string[];
  /** Fields with letters under 16 px: tapping one zooms an iPhone in */
  zooms?: string[];
}

/** How long it gets to lay itself out again at a phone's size */
const PHONE_SETTLE_MS = 400;

/** A common phone's screen, in CSS pixels */
const PHONE = { width: 390, height: 844 };

/**
 * What sticks out at phone width, and which texts cover each other. Told "it looks weird on her phone", Bonsai
 * 2.5 MTP read its page 17 times without an answer, and on the next try
 * installed a browser to look at it; both ran out of time (2026-12-29). Told
 * only that nothing sticks out, it still went looking, and never found the
 * label lying over a caption (2026-12-30).
 * Something inside a box that scrolls or cuts off sideways does not widen
 * the page, so it is not named; nor does a page that blocks it slide.
 */
const PHONE_FIT = `(() => {
  const root = document.documentElement;
  // Parts that fade in once scrolled to never do in a hidden window: shown
  // here as they end up. Most of a bakery page went unmeasured (2026-12-30).
  // See-through layers over the page (menus, dialogs) stay out
  for (const el of document.querySelectorAll("body *")) {
    const { opacity, position } = getComputedStyle(el);
    if (opacity !== "0" || position === "absolute" || position === "fixed") continue;
    el.style.setProperty("transition", "none", "important");
    el.style.setProperty("animation", "none", "important");
    el.style.setProperty("opacity", "1", "important");
    el.style.setProperty("transform", "none", "important");
  }
  const width = root.clientWidth;
  const slides = ![root, document.body].some((el) =>
    ["hidden", "clip"].includes(getComputedStyle(el).overflowX)
  );
  const nameOf = (el) =>
    el.tagName.toLowerCase() +
    (el.id ? "#" + el.id : el.classList.length ? "." + [...el.classList].join(".") : "");
  const contained = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement)
      if (getComputedStyle(p).overflowX !== "visible") return true;
    return false;
  };
  const wide = [...document.querySelectorAll("body *")]
    .map((el) => ({ el, by: Math.round(el.getBoundingClientRect().right - width) }))
    .filter(({ el, by }) => by > 1 && !contained(el))
    .sort((a, b) => b.by - a.by)
    .slice(0, 3)
    .map(({ el, by }) => nameOf(el) + " (" + by + " px)");
  // Each line of text as drawn, cut to the boxes that clip it. Fixed and
  // sticky parts are meant to lie over the page
  const lines = [];
  const emoji = [];
  const cramped = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && lines.length < 600) {
    const text = walker.currentNode.textContent.trim();
    const el = walker.currentNode.parentElement;
    const words = /[\\p{L}\\p{N}]/u.test(text);
    if (!words && !/\\p{Extended_Pictographic}/u.test(text)) continue;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    let floats = false;
    let box = [0, -1e6, width, 1e6];
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (style.position === "fixed" || style.position === "sticky") floats = true;
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const r = p.getBoundingClientRect();
      box = [Math.max(box[0], r.left), Math.max(box[1], r.top), Math.min(box[2], r.right), Math.min(box[3], r.bottom)];
    }
    if (floats) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    const rows = [...range.getClientRects()];
    const across = Math.round(el.getBoundingClientRect().width);
    if (words && rows.length > 2 && across < 100 && cramped.length < 3)
      cramped.push(nameOf(el) + ' "' + text.replace(/\\s+/g, " ").slice(0, 40) + '" (' + rows.length + " lines in " + across + " px)");
    for (const r of rows) {
      const c = [Math.max(r.left, box[0]), Math.max(r.top, box[1]), Math.min(r.right, box[2]), Math.min(r.bottom, box[3])];
      if (c[2] - c[0] > 4 && c[3] - c[1] > 4) (words ? lines : emoji).push({ el, text, c });
    }
  }
  const overlaps = [];
  const behind = [];
  // Line boxes are taller than their letters: neighbours may touch
  const compare = (a, b, found = overlaps) => {
    if (found.length === 3 || a.el.contains(b.el) || b.el.contains(a.el)) return;
    const w = Math.min(a.c[2], b.c[2]) - Math.max(a.c[0], b.c[0]);
    const h = Math.min(a.c[3], b.c[3]) - Math.max(a.c[1], b.c[1]);
    const least = Math.min(a.c[3] - a.c[1], b.c[3] - b.c[1]);
    if (w < 6 || h < least * 0.4) return;
    const pair = [a, b].map(({ el, text }) => {
      const r = el.getBoundingClientRect();
      const [x, y, right, bottom] = [r.left, r.top, r.right, r.bottom].map(Math.round);
      return nameOf(el) + ' "' + text.replace(/\\s+/g, " ").slice(0, 50) + '" (x ' + x + " to " + right + ", y " + y + " to " + bottom + ")";
    });
    if (!found.some((o) => pair.every((text) => o.includes(text)))) found.push(pair);
  };
  lines.forEach((a, i) => lines.slice(i + 1).forEach((b) => compare(a, b)));
  // A label with its own background, placed over the page, hides the text
  // under all of it, not only under its letters
  const placed = new Set();
  for (const { el } of lines)
    for (let p = el; p && p !== document.body; p = p.parentElement)
      if (getComputedStyle(p).position === "absolute") placed.add(p);
  for (const el of placed) {
    const { backgroundColor, backgroundImage } = getComputedStyle(el);
    if (backgroundImage === "none" && /^transparent$|, 0\\)$/.test(backgroundColor)) continue;
    const r = el.getBoundingClientRect();
    const label = { el, text: el.innerText.trim(), c: [r.left, r.top, r.right, r.bottom] };
    for (const line of lines) compare(label, line);
  }
  for (const a of emoji)
    if (!behind.some(([name]) => name.startsWith(nameOf(a.el) + ' "' + a.text)))
      lines.forEach((b) => behind.some(([name]) => name.startsWith(nameOf(a.el) + ' "' + a.text)) || compare(a, b, behind));
  const zooms = [...document.querySelectorAll("input, select, textarea")]
    .filter((el) => el.checkVisibility() && !/^(checkbox|radio|range|color|file|hidden|submit|button|reset|image)$/.test(el.type))
    .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
    .slice(0, 8)
    .map(nameOf);
  return {
    overlaps,
    behind,
    cramped,
    zooms,
    over: slides ? Math.max(0, root.scrollWidth - width) : 0,
    wide,
    noViewport: !document.querySelector('meta[name="viewport"]'),
  };
})()`;

/** The loaded page, measured again at a phone's size */
export async function phoneFit(
  contents: Electron.WebContents
): Promise<PhoneFit | undefined> {
  try {
    contents.debugger.attach();
    await contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
      ...PHONE,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, PHONE_SETTLE_MS));
    return (await contents.executeJavaScript(PHONE_FIT)) as PhoneFit;
  } catch {
    return undefined;
  }
}
