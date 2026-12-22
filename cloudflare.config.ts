import { bindings, defineConfig, triggers } from "cf/config";

const PROD_D1_ID = "d6284fb2-7138-4280-96a9-c763dfbddaaa";
const PROD_KV_ID = "7f553452b2104b32a3def91990695d15";
const PREVIEW_D1_ID = "eb0e5b83-8e56-4b1b-b31a-feb5acd9b405";
const PREVIEW_KV_ID = "58e1909555e245758f18d2fd2bb4f9ea";

export default defineConfig(({ isPreview }) => ({
  worker: {
    name: "hng-stats",
    compatibilityDate: "2026-12-22",
    entrypoint: "./worker/index.ts",
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    ...(isPreview ? {} : { triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })] }),
    placement: {
      mode: "smart",
    },
    cache: {
      enabled: true,
      crossVersionCache: true,
    },
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        invocationLogs: true,
        persist: true,
      },
      traces: {
        enabled: true,
        headSamplingRate: 1,
        persist: true,
      },
      issues: {
        enabled: true,
      },
    },
    env: {
      DB: bindings.d1({
        name: isPreview ? "hng-stats-preview" : "hng-stats",
        id: isPreview ? PREVIEW_D1_ID : PROD_D1_ID,
      }),
      CACHE: bindings.kv({
        id: isPreview ? PREVIEW_KV_ID : PROD_KV_ID,
      }),
      HNG_USER: bindings.secret(),
      HNG_PASS: bindings.secret(),
      REFRESH_TOKEN: bindings.secret(),
      ALLOWED_ORIGIN: bindings.text("*"),
      SETTINGS_URL: bindings.text("http://game.hng-group.com/settings.js"),
    },
  },
}));
