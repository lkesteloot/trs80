import {CanvasScreen} from "trs80-emulator-web";

// Async callback to the caller with the screen they can use. They must use the
// screen only during the (async) lifetime of the callback.
type Callback = (canvasScreen: CanvasScreen) => Promise<void>;

// Record all the people waiting for a screen of a particular size.
interface Waiter {
    // How to call them with the screen, when it's available.
    callback: Callback;
}

// Record the screen and the queue of people waiting for it.
class ScreenPoolEntry {
    public readonly canvasScreen: CanvasScreen;
    public readonly waiters: Waiter[] = [];
    public used = false;

    constructor(canvasScreen: CanvasScreen) {
        this.canvasScreen = canvasScreen;
    }

    // Give the screen to the next person waiting, if any.
    public dispatch(): void {
        if (!this.used) {
            const waiter = this.waiters.shift();
            if (waiter !== undefined) {
                this.used = true;
                waiter.callback(this.canvasScreen)
                    .finally(() => {
                        this.used = false;
                        this.dispatch();
                    });
            }
        }
    }
}

// Map from text width to entry.
const gPool = new Map<number,ScreenPoolEntry>();

/**
 * Given a text width in CSS pixels (see CanvasScreen), requests a canvas screen to be given
 * to the callback. The screen must be used entirely within the lifetime of the callback.
 */
export function withCanvasScreen(textWidth: number, callback: Callback): void {
    let entry = gPool.get(textWidth);
    if (entry === undefined) {
        entry = new ScreenPoolEntry(new CanvasScreen(textWidth));
        gPool.set(textWidth, entry);
    }

    entry.waiters.push({callback});
    entry.dispatch();
}
