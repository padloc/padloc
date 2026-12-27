type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

// Keep the picker next to the button without covering any destination. Size
// the list for one or multiple matches without exposing the exact count.
export function placement(
    rects: Bounds[],
    button: Bounds,
    viewportWidth: number,
    viewportHeight: number,
    multiple: boolean
) {
    const gap = 6;
    const left = Math.min(button.left, ...rects.map((r) => r.left));
    const top = Math.min(button.top, ...rects.map((r) => r.top));
    const right = Math.max(button.right, ...rects.map((r) => r.right));
    const bottom = Math.max(button.bottom, ...rects.map((r) => r.bottom));
    const width = Math.min(332, viewportWidth - 2 * gap);
    if (width < 278 || left < 0 || top < 0 || right > viewportWidth || bottom > viewportHeight) return;
    const cx = (button.left + button.right) / 2;
    const cy = (button.top + button.bottom) / 2;
    const x = Math.min(Math.max(gap, cx - (cx > (left + right) / 2 ? width - 20 : 20)), viewportWidth - gap - width);
    for (let rows = multiple ? 2 : 1; rows > 0; rows--) {
        const height = 42 + rows * 72;
        if (height + 2 * gap > viewportHeight) continue;
        const y = Math.max(gap, Math.min(viewportHeight - gap - height, cy - 20));
        const options = [
            { left: x, top: bottom + gap },
            { left: x, top: top - height - gap },
            { left: right + gap, top: y },
            { left: left - width - gap, top: y },
        ].filter(
            (p) =>
                p.left >= gap &&
                p.top >= gap &&
                p.left + width <= viewportWidth - gap &&
                p.top + height <= viewportHeight - gap
        );
        const distance = (p: (typeof options)[number]) =>
            Math.hypot(Math.max(p.left - cx, 0, cx - p.left - width), Math.max(p.top - cy, 0, cy - p.top - height));
        const best = options.sort((a, b) => distance(a) - distance(b))[0];
        if (best) return { ...best, width, height };
    }
}

export function unchanged(a: Bounds, b: Bounds) {
    return (
        Math.abs(a.left - b.left) < 1 &&
        Math.abs(a.top - b.top) < 1 &&
        Math.abs(a.right - b.right) < 1 &&
        Math.abs(a.bottom - b.bottom) < 1
    );
}
