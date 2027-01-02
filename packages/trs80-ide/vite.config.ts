import {defineConfig} from "vite";

export default defineConfig({
    build: {
        // The app is one large bundle, which is fine. Only warn if it gets much bigger.
        chunkSizeWarningLimit: 5000, // kB
        // Keep the license notices of code that came from elsewhere, which Vite leaves out by default.
        rolldownOptions: {output: {comments: {legal: true}}},
    },
});
