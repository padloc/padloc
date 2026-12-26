// Choose a stable, viewport-contained rectangle that leaves the entire sign-in
// group visible. Its size must not reveal the number of vault matches.
type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
export function placement(rects: Bounds[], viewportWidth: number, viewportHeight: number) {
    const gap = 8;
    const left = Math.min(...rects.map((r) => r.left));
    const top = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    const width = Math.min(372, viewportWidth - 2 * gap);
    const maxHeight = Math.min(364, viewportHeight - 2 * gap);
    if (width < 300 || maxHeight < 212 || left < 0 || top < 0 || right > viewportWidth || bottom > viewportHeight)
        return;
    const x = Math.min(Math.max(gap, left), viewportWidth - gap - width);
    const below = viewportHeight - bottom - 2 * gap,
        above = top - 2 * gap;
    if (below >= 280 || (below >= 212 && below >= above))
        return { left: x, top: bottom + gap, width, height: Math.min(below, maxHeight) };
    if (above >= 212) {
        const height = Math.min(above, maxHeight);
        return { left: x, top: top - height - gap, width, height };
    }
    const y = Math.min(Math.max(gap, top), viewportHeight - gap - maxHeight);
    if (viewportWidth - right >= width + 2 * gap) return { left: right + gap, top: y, width, height: maxHeight };
    if (left >= width + 2 * gap) return { left: left - gap - width, top: y, width, height: maxHeight };
    return;
}

export function unchanged(a: Bounds, b: Bounds) {
    return (
        Math.abs(a.left - b.left) < 1 &&
        Math.abs(a.top - b.top) < 1 &&
        Math.abs(a.right - b.right) < 1 &&
        Math.abs(a.bottom - b.bottom) < 1
    );
}
