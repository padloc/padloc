// A document has one mouse hover at a time. The sidebar can require a fresh
// unlock check before revealing a field, without giving the whole UI focus.
export class HoverReveal {
    validate?: () => Promise<boolean>;
    private active?: { owner: HTMLElement; setVisible: (visible: boolean) => void };

    async start(owner: HTMLElement, setVisible: (visible: boolean) => void) {
        this.end();
        const request = (this.active = { owner, setVisible });
        const allowed = !this.validate || (await this.validate().catch(() => false));
        if (this.active !== request) return;
        if (!allowed || !owner.isConnected || owner.ownerDocument.hidden) {
            this.active = undefined;
            return;
        }
        setVisible(true);
    }

    end(owner?: HTMLElement) {
        const request = this.active;
        if (!request || (owner && owner !== request.owner)) return;
        this.active = undefined;
        request.setVisible(false);
    }
}

export const fieldHover = new HoverReveal();
