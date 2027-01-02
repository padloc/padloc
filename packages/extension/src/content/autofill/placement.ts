type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

// Reserve two actions for every view, including single fields and locked
// vaults. Frame geometry must reveal nothing about the available actions.
export function placement(
    rects: Bounds[],
    button: Bounds,
    viewportWidth: number,
    viewportHeight: number,
    preferAbove = false
) {
    const height = 142;
    const gap = 6;
    const left = Math.min(button.left, ...rects.map((r) => r.left));
    const top = Math.min(button.top, ...rects.map((r) => r.top));
    const right = Math.max(button.right, ...rects.map((r) => r.right));
    const bottom = Math.max(button.bottom, ...rects.map((r) => r.bottom));
    const width = Math.min(332, viewportWidth - 2 * gap);
    if (width < 278 || left < 0 || top < 0 || right > viewportWidth || bottom > viewportHeight) return;
    const cx = (button.left + button.right) / 2;
    const cy = (button.top + button.bottom) / 2;
    const align = (start: number, end: number, length: number, viewport: number, reverse: boolean) =>
        Math.min(Math.max(gap, reverse ? end - length : start), viewport - gap - length);
    const x = align(button.left, button.right, width, viewportWidth, cx > (left + right) / 2);
    if (height + 2 * gap > viewportHeight) return;
    const y = align(button.top, button.bottom, height, viewportHeight, button.top + height > viewportHeight - gap);
    const below = { left: x, top: bottom + gap };
    const above = { left: x, top: top - height - gap };
    const options = [below, above, { left: right + gap, top: y }, { left: left - width - gap, top: y }].filter(
        (p) =>
            p.left >= gap &&
            p.top >= gap &&
            p.left + width <= viewportWidth - gap &&
            p.top + height <= viewportHeight - gap
    );
    const distance = (p: (typeof options)[number]) =>
        Math.hypot(Math.max(p.left - cx, 0, cx - p.left - width), Math.max(p.top - cy, 0, cy - p.top - height));
    // Leave room below passkey inputs for the browser's own suggestions.
    const priority = (p: typeof above) => (!preferAbove ? 0 : p === above ? -1 : p === below ? 1 : 0);
    // Never stretch the button across another field to reach a distant edge.
    const best = options
        .filter(
            (p) =>
                distance(p) <= 64 &&
                ((p.left <= button.left && p.left + width >= button.right) ||
                    (p.top <= button.top && p.top + height >= button.bottom))
        )
        .sort((a, b) => priority(a) - priority(b) || distance(a) - distance(b))[0];
    if (best) return { ...best, width, height };
}

export function unchanged(a: Bounds, b: Bounds) {
    return (
        Math.abs(a.left - b.left) < 1 &&
        Math.abs(a.top - b.top) < 1 &&
        Math.abs(a.right - b.right) < 1 &&
        Math.abs(a.bottom - b.bottom) < 1
    );
}

// Draw a single rounded contour from the stationary button around the picker.
// Work along the expansion axis, then reflect/transpose for the other sides.
export function outline(anchor: Bounds, panel: Bounds, progress: number) {
    const horizontal = panel.left >= anchor.right || panel.right <= anchor.left;
    const reverse = horizontal ? panel.right <= anchor.left : panel.bottom <= anchor.top;
    const size = 26;
    const near = horizontal
        ? reverse
            ? anchor.right - panel.right
            : panel.left - anchor.left
        : reverse
        ? anchor.bottom - panel.bottom
        : panel.top - anchor.top;
    const span = horizontal ? panel.right - panel.left : panel.bottom - panel.top;
    const start = horizontal ? panel.top - anchor.top : panel.left - anchor.left;
    const end = horizontal ? panel.bottom - anchor.bottom : panel.right - anchor.right;
    const from = (a: number, b: number) => a + (b - a) * progress;
    const join = from(size / 2, near);
    const far = from(size, near + span);
    const upper = from(0, start);
    const lower = from(size, size + end);
    const radius = from(8, 14);
    const point = (x: number, y: number) => {
        const u = reverse ? size - x : x;
        return horizontal ? u + " " + y : y + " " + u;
    };
    const line = (x: number, y: number) => "L" + point(x, y);
    const curve = (x: number, y: number, toX: number, toY: number) => "Q" + point(x, y) + " " + point(toX, toY);
    // Ease the two inside corners out of the flat edge of the closed button.
    const a = Math.min(8, -upper / 2);
    const b = Math.min(8, (lower - size) / 2);
    return (
        "M" +
        point(0, 8) +
        curve(0, 0, 8, 0) +
        line(join - a, 0) +
        curve(join, 0, join, -a) +
        line(join, upper + a) +
        curve(join, upper, join + a, upper) +
        line(far - radius, upper) +
        curve(far, upper, far, upper + radius) +
        line(far, lower - radius) +
        curve(far, lower, far - radius, lower) +
        line(join + b, lower) +
        curve(join, lower, join, lower - b) +
        line(join, size + b) +
        curve(join, size, join - b, size) +
        line(8, size) +
        curve(0, size, 0, size - 8) +
        "Z"
    );
}

function underlying(x: number, y: number, host: HTMLElement) {
    let hit = document.elementsFromPoint(x, y).find((el) => el !== host);
    for (let depth = 0; hit?.shadowRoot && depth < 10; depth++) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
    }
    return hit;
}

// Ignore our own overlay when checking for controls under the launcher.
export function fits(left: number, top: number, width: number, host: HTMLElement, field?: HTMLInputElement) {
    if (left < 0 || left + width > innerWidth || top < 0 || top + 26 > innerHeight) return false;
    for (const x of [left + 4, left + width / 2, left + width - 4]) {
        for (const y of [top + 5, top + 13, top + 21]) {
            const hit = underlying(x, y, host);
            if (
                field
                    ? hit !== field
                    : !hit ||
                      hit.closest(
                          "button,a,input,select,textarea,[role=button],[tabindex]:not([tabindex='-1']),iframe,img,video,[contenteditable],html > span"
                      )
            )
                return false;
        }
    }
    return true;
}

// Placement is independent of form detection. A recognized pair may
// still have only one safe place for an icon.
export function launcherPlacement(
    field: HTMLInputElement,
    host: HTMLElement
): { left: number; top: number } | { reason: "no-room-for-icon" } {
    const width = 26;
    const rect = field.getBoundingClientRect();
    if (!field.isConnected || rect.width < 85 || rect.height < 16 || rect.top < 0 || rect.bottom > innerHeight)
        return { reason: "no-room-for-icon" };
    const rtl = getComputedStyle(field).direction === "rtl";
    const top = Math.max(0, rect.top + (rect.height - 26) / 2);
    const inset = rtl ? rect.left + 6 : rect.right - width - 6;
    // Keep the center clear for the visibility check immediately before a fill.
    if (rect.height >= width && rect.width / 2 > width + 6 && fits(inset, top, width, host, field))
        return { left: inset, top };

    const outside = (box: Bounds) => (rtl ? box.left - width - 4 : box.right + 4);
    const edge = outside(rect);
    if (fits(edge, top, width, host)) return { left: edge, top };

    // Reveal controls can sit next to a short input or inside its label.
    // Only step around an adjacent control, never across a second field.
    const neighbor = underlying(edge + width / 2, top + width / 2, host)?.closest('button,[role="button"]');
    for (const element of [neighbor, field.closest("label")]) {
        if (!element) continue;
        const box = element.getBoundingClientRect();
        const left = outside(box);
        const distance = rtl ? edge - left : left - edge;
        if (distance > 0 && distance <= 56 && fits(left, top, width, host)) return { left, top };
    }
    const opposite = rtl ? rect.right + 4 : rect.left - width - 4;
    if (fits(opposite, top, width, host)) return { left: opposite, top };
    return { reason: "no-room-for-icon" };
}
