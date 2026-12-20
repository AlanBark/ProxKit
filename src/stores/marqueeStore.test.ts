import { beforeEach, describe, expect, it } from "vitest";
import { useMarqueeStore } from "./marqueeStore";

const marquee = () => useMarqueeStore.getState();

describe("marqueeStore", () => {
    beforeEach(() => marquee().clear());

    it("starts again with a plain drag, adds with Shift and takes away with Alt", () => {
        // Taking away from nothing does nothing.
        marquee().drag({ x: 0, y: 0 }, { x: 10, y: 10 }, "subtract");
        expect(marquee().boxes).toEqual([]);

        marquee().drag({ x: 0, y: 0 }, { x: 10, y: 10 }, "new");
        marquee().drag({ x: 20, y: 0 }, { x: 30, y: 10 }, "add");
        expect(marquee().rings).toHaveLength(2);
        marquee().drag({ x: 2, y: 2 }, { x: 8, y: 8 }, "subtract");
        expect(marquee().rings).toHaveLength(3);
        marquee().drag({ x: 40, y: 40 }, { x: 50, y: 50 }, "new");
        expect(marquee().boxes).toHaveLength(1);
    });

    it("takes back the last box, and hands the region over once", () => {
        marquee().drag({ x: 0, y: 0 }, { x: 10, y: 10 }, "new");
        marquee().drag({ x: 20, y: 0 }, { x: 30, y: 10 }, "add");
        marquee().undoBox();
        expect(marquee().rings).toHaveLength(1);
        expect(marquee().take()).toHaveLength(1);
        expect(marquee().rings).toEqual([]);
        expect(marquee().take()).toBeNull();
    });
});
