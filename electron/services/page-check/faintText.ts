/** Text a person can hardly read, found inside the page (pageCheck.ts) */

/**
 * Text almost the colour of what is behind it, as [element, text colour,
 * background colour]. "Order Ahead" on a bakery page was brown on orange: the
 * menu links' colour won over the button's white, and Bonsai 2.5 MTP called
 * the page verified (website test, 2026-12-30). Under 2:1 only, well below
 * the 4.5:1 of the accessibility rules, so a soft design is left alone. What
 * cannot be told (a picture behind it, a see-through layer) is left out.
 */
export const FAINT_TEXT = `(() => {
  const rgb = (text) => {
    const m = /^rgba?\\(([\\d.]+), ([\\d.]+), ([\\d.]+)(?:, ([\\d.]+))?\\)$/.exec(text);
    return m && { c: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : +m[4] };
  };
  const light = (c) => {
    const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const painted = (style) => style.backgroundImage !== "none" || style.backdropFilter !== "none";
  // The colours of a plain gradient, or null for anything else
  const stops = (style) => {
    const image = style.backgroundImage;
    if (style.backdropFilter !== "none" || !/^(linear|radial)-gradient\\((?!.*(gradient|url)\\()/.test(image)) return null;
    const found = (image.match(/rgba?\\([^)]*\\)/g) ?? []).map(rgb);
    return found.length > 0 && found.every((f) => f && f.a === 1) ? found.map((f) => f.c) : null;
  };
  // The colours behind a point, or null when they cannot be told
  const behind = (el, x, y) => {
    const stack = document.elementsFromPoint(x, y);
    if (!stack.includes(el)) return null;
    for (const under of stack.slice(stack.indexOf(el))) {
      if (/^(IMG|VIDEO|CANVAS|IFRAME|svg|PICTURE)$/.test(under.tagName)) return null;
      const style = getComputedStyle(under);
      if (painted(style)) return stops(style);
      for (const part of ["::before", "::after"]) {
        const extra = getComputedStyle(under, part);
        if (extra.content !== "none" && (painted(extra) || rgb(extra.backgroundColor)?.a !== 0)) return null;
      }
      const color = rgb(style.backgroundColor);
      if (!color || (color.a > 0 && color.a < 1)) return null;
      if (color.a === 1) return [color.c];
    }
    return [[255, 255, 255]];
  };
  // A button among menu links that took their colour: what a button of the
  // same class and background has elsewhere. On 4 of 9 bakery pages, some of
  // them at 2.7:1, where white on the same gold is a common design
  const meantColor = (el, style) => {
    const menu = el.closest("nav, header, ul");
    const classes = [...el.classList];
    if (!menu || classes.length === 0 || !/^(A|BUTTON)$/.test(el.tagName)) return null;
    const plain = [...menu.querySelectorAll("a")].some((a) => {
      const other = getComputedStyle(a);
      return a !== el && other.color === style.color && other.backgroundImage === "none" && rgb(other.backgroundColor)?.a === 0;
    });
    if (!plain) return null;
    for (const twin of document.querySelectorAll("a, button")) {
      if (menu.contains(twin) || !classes.some((name) => twin.classList.contains(name))) continue;
      const other = getComputedStyle(twin);
      if (other.backgroundColor === style.backgroundColor && other.backgroundImage === style.backgroundImage && other.color !== style.color)
        return other.color;
    }
    return null;
  };
  const all = document.createElement("style");
  all.textContent = "*, ::before, ::after { pointer-events: auto !important; transition: none !important; scroll-behavior: auto !important; }";
  document.head.append(all);
  const found = [];
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = 0; walker.nextNode() && n < 600 && found.length < 4; n++) {
    const text = walker.currentNode.textContent.trim().replace(/\\s+/g, " ");
    const el = walker.currentNode.parentElement;
    if (!/[\\p{L}\\p{N}]/u.test(text) || seen.has(el)) continue;
    seen.add(el);
    if (el.closest("[aria-hidden=true], :disabled, svg") || !el.checkVisibility({ visibilityProperty: true })) continue;
    const style = getComputedStyle(el);
    const color = rgb(style.color);
    if (!color || color.a < 1 || style.webkitTextFillColor !== style.color || style.textShadow !== "none") continue;
    el.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    const r = range.getClientRects()[0];
    if (!r || r.width < 4 || r.height < 4) continue;
    const backs = behind(el, r.left + r.width / 2, r.top + r.height / 2);
    if (!backs) continue;
    const contrast = (back) => {
      const [a, b] = [light(color.c), light(back)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    };
    // On a gradient, the colour it stands out from most
    const back = backs.sort((x, y) => contrast(y) - contrast(x))[0];
    const meant = contrast(back) < 4.5 ? meantColor(el, style) : null;
    if (contrast(back) >= 2 && !meant) continue;
    const name = el.tagName.toLowerCase() + (el.id ? "#" + el.id : el.classList.length ? "." + [...el.classList].join(".") : "");
    found.push([name + ' "' + text.slice(0, 40) + '"', style.color, "rgb(" + back.join(", ") + ")" + (meant ? " (the same button elsewhere on the page has " + meant + " text)" : "")]);
  }
  all.remove();
  scrollTo(0, 0);
  return found;
})()`;
