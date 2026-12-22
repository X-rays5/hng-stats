import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "hng-stats",
    compatibilityDate: "2026-12-22",
    entrypoint: "./worker/index.ts",
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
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
        name: "hng-stats",
        id: "d6284fb2-7138-4280-96a9-c763dfbddaaa",
      }),
      CACHE: bindings.kv({
        id: "7f553452b2104b32a3def91990695d15",
      }),
      HNG_USER: bindings.secret(),
      HNG_PASS: bindings.secret(),
      REFRESH_TOKEN: bindings.secret(),
      ALLOWED_ORIGIN: bindings.text("*"),
      SETTINGS_URL: bindings.text("http://game.hng-group.com/settings.js"),
    },
  },
});
