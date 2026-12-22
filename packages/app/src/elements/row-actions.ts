import { css, html } from "lit";
import { translate as $l } from "@padloc/locale/src/translate";
import type { Scroller } from "./scroller";

export const rowActionStyles = css`
    .drag-handle {
        border: none;
        background: transparent;
        font: inherit;
        color: inherit;
        width: 2.5em;
        height: 2.5em;
        touch-action: none;
        user-select: none;
        cursor: grab;
    }
    .drag-handle:active {
        cursor: grabbing;
    }
    .drag-handle::before {
        content: "";
        display: block;
        margin: auto;
        width: 12px;
        height: 18px;
        background: radial-gradient(circle, currentColor 1.5px, transparent 1.8px) 0 0 / 6px 6px;
    }
    .row-actions {
        margin-block: calc(-0.5 * var(--spacing));
    }
`;

export function rowActions(label: string, remove: () => void, move?: (to: number) => void) {
    const hint = $l("Drag to reorder or use the up and down arrow keys");
    return html`<div class="row-actions vertical centering layout">
        ${move
            ? html`<button
                  type="button"
                  class="drag-handle"
                  title=${hint}
                  aria-label=${hint}
                  @pointerdown=${(event: PointerEvent) => startDrag(event, move)}
                  @keydown=${(event: KeyboardEvent) => {
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                      event.preventDefault();
                      event.stopPropagation();
                      const { rows, index } = getRows(event);
                      const to = index + (event.key === "ArrowUp" ? -1 : 1);
                      if (to < 0 || to >= rows.length) return;
                      const handle = event.currentTarget as HTMLElement;
                      move(to);
                      queueMicrotask(() => handle.focus());
                  }}
              ></button>`
            : ""}
        <pl-button class="transparent" .label=${label} title=${label} @click=${remove}>
            <pl-icon icon="delete"></pl-icon>
        </pl-button>
    </div>`;
}

function getRows(event: Event) {
    const row = event
        .composedPath()
        .find((node) => node instanceof HTMLElement && node.hasAttribute("data-reorder")) as HTMLElement;
    const rows = Array.from(row.parentElement!.querySelectorAll<HTMLElement>(":scope > [data-reorder]"));
    return { row, rows, index: rows.indexOf(row) };
}

function startDrag(event: PointerEvent, move: (to: number) => void) {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    const { row, rows, index } = getRows(event);
    const scroller = row.closest<Scroller>("pl-scroller")!;
    const startScroll = scroller.scrollTop;
    const boxes = rows.map((el) => el.getBoundingClientRect());
    const origin = boxes[index];
    const bounds = scroller.getBoundingClientRect();
    let y = event.clientY;
    let target = index;
    let frame = 0;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    handle.setPointerCapture(event.pointerId);
    row.classList.add("reordering");

    // Preview the move without detaching the captured handle or copying field values.
    function preview() {
        const dy = y - event.clientY + scroller.scrollTop - startScroll;
        target = index;
        while (target < boxes.length - 1 && origin.bottom + dy > boxes[target + 1].top + boxes[target + 1].height / 2)
            target++;
        while (target > 0 && origin.top + dy < boxes[target - 1].top + boxes[target - 1].height / 2) target--;
        rows.forEach((el, i) => {
            const shift =
                i === index
                    ? dy
                    : i >= target && i < index
                    ? origin.height
                    : i <= target && i > index
                    ? -origin.height
                    : 0;
            el.style.translate = shift ? "0 " + shift + "px" : "";
        });
    }
    function scroll() {
        frame = 0;
        if (!handle.isConnected) {
            cancel();
            return;
        }
        const speed = Math.min(
            12,
            Math.max(-12, (Math.min(0, y - bounds.top - 36) + Math.max(0, y - bounds.bottom + 36)) / 3)
        );
        if (!speed) return;
        const before = scroller.scrollTop;
        scroller.scrollImmediately(speed);
        if (before === scroller.scrollTop) return;
        preview();
        frame = requestAnimationFrame(scroll);
    }
    function cancel() {
        listeners.abort();
        cancelAnimationFrame(frame);
        row.classList.remove("reordering");
        rows.forEach((el) => (el.style.translate = ""));
        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    }
    handle.addEventListener(
        "pointermove",
        (e) => {
            if (e.pointerId !== event.pointerId) return;
            y = e.clientY;
            preview();
            if (!frame) frame = requestAnimationFrame(scroll);
        },
        options
    );
    handle.addEventListener(
        "pointerup",
        (e) => {
            if (e.pointerId !== event.pointerId) return;
            y = e.clientY;
            preview();
            cancel();
            if (target !== index) move(target);
        },
        options
    );
    handle.addEventListener("lostpointercapture", cancel, options);
    handle.addEventListener("pointercancel", cancel, options);
    window.addEventListener(
        "keydown",
        (e) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancel();
            }
        },
        { ...options, capture: true }
    );
}
