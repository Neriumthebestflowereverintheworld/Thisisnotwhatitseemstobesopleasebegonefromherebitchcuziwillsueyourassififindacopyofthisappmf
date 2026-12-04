import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import electron from "vite-plugin-electron/simple";
import path from "path";
import { readdir, readFile, writeFile } from "node:fs/promises";
import type { ObfuscatorOptions } from "javascript-obfuscator";
import pkg from "./package.json" with { type: "json" };


/**
 * Runs after the renderer bundle is written. Only the web assets are
 * obfuscated: the Electron main/preload bundles keep their normal Node
 * shape, and the JS bridge contract stays readable for debugging.
 */
function obfuscateRenderer(): Plugin {
  let rendererDir = "";
  return {
    name: "neritium-obfuscate-renderer",
    apply: "build",
    configResolved(config) {
      const resolved = path.resolve(config.root, config.build.outDir);
      if (path.basename(resolved) === "dist" && !config.build.ssr) {
        rendererDir = resolved;
      }
    },
    async closeBundle() {
      if (!rendererDir) return;
      const assetsDir = path.join(rendererDir, "assets");
      const files = (await readdir(assetsDir)).filter((file) => file.endsWith(".js"));
      const { obfuscate } = (await import("javascript-obfuscator")).default as unknown as {
        obfuscate: (
          source: string,
          options: ObfuscatorOptions,
        ) => { getObfuscatedCode(): string };
      };
      const options: ObfuscatorOptions = {
        compact: true,
        controlFlowFlattening: false,
        deadCodeInjection: false,
        debugProtection: false,
        disableConsoleOutput: false,
        identifierNamesGenerator: "hexadecimal",
        log: false,
        numbersToExpressions: false,
        renameGlobals: false,
        renameProperties: false,
        selfDefending: false,
        simplify: true,
        // splitStrings would cut every long string into runtime string-array
        // concatenations: it bloats every chunk by a third and adds a lookup
        // + concat on each string use, which on a phone is parse time and CPU
        // the app pays for on every launch. Strings stay hidden in the array
        // without it.
        splitStrings: false,
        stringArray: true,
        stringArrayCallsTransform: false,
        stringArrayEncoding: [],
        stringArrayIndexShift: true,
        stringArrayRotate: true,
        stringArrayShuffle: true,
        stringArrayWrappersCount: 2,
        stringArrayWrappersChainedCalls: false,
        stringArrayWrappersParametersMaxCount: 2,
        stringArrayWrappersType: "variable",
        stringArrayThreshold: 0.75,
        transformObjectKeys: false,
        unicodeEscapeSequence: false,
        sourceMap: false,
        target: "browser",
        seed: 20261121,
      };
      await Promise.all(
        files.map(async (file) => {
          const filePath = path.join(assetsDir, file);
          const source = await readFile(filePath, "utf8");
          const output = obfuscate(source, options).getObfuscatedCode();
          await writeFile(filePath, output, "utf8");
        }),
      );
      console.log(`[obfuscate] ${files.length} renderer chunks`);
    },
  };
}

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const devSigningSecret = loadEnv(mode, process.cwd(), "LINER_").LINER_DEV_SIGNING_SECRET;
    if (devSigningSecret) process.env.LINER_DEV_SIGNING_SECRET = devSigningSecret;
  }

  // `vite --mode web` builds the website port: the same renderer, without the
  // Electron main/preload bundles it would never load.
  const webOnly = mode === "web";

  return {
  // Electron loads the built renderer over file://, where root-absolute
  // /assets/... URLs point at the drive root and fail. The website keeps
  // absolute URLs so it can be served from any path.
  base: command === "build" && !webOnly ? "./" : "/",
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    react(),
    tailwindcss(),
    obfuscateRenderer(),
    ...(webOnly ? [] : [electron({
      main: {
        entry: "electron/main.ts",
        vite: {
          build: {
            sourcemap: false,
            minify: "esbuild",
          },
        },
      },
      preload: {
        input: "electron/preload.ts",
        vite: {
          build: {
            sourcemap: false,
            minify: "esbuild",
            rollupOptions: {
              output: {
                format: "cjs",
                entryFileNames: "preload.cjs",
              },
            },
          },
        },
      },
    })]),
  ],
  clearScreen: false,
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      "next/navigation": path.resolve(import.meta.dirname, "./src/lib/navigation.tsx"),
      "next/link": path.resolve(import.meta.dirname, "./src/lib/navigation.tsx"),
      "next/image": path.resolve(import.meta.dirname, "./src/components/ui/AppImage.tsx"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    minify: "esbuild",
    cssMinify: "esbuild",
    reportCompressedSize: false,
  },
  esbuild: command === "build" ? { drop: ["debugger"] } : undefined,
  };
});
