// Various sizes that the screen can be.
export class ScreenSize {
    public constructor(
        public readonly text: string,
        public readonly textWidth: number,
        public readonly label: string) {}
}
export const SCREEN_SIZES: ScreenSize[] = [
    new ScreenSize("Small", 512, "small"),
    new ScreenSize("Medium", 640, "medium"),
    new ScreenSize("Large", 768, "large"),
];
export const DEFAULT_SCREEN_SIZE = SCREEN_SIZES[SCREEN_SIZES.length - 1];
export const SCREEN_SIZES_MAP = new Map(SCREEN_SIZES.map(screenSize => [screenSize.label, screenSize]));
