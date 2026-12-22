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
    env: {
      DB: bindings.d1({
        name: "hng-stats",
        // Replace after creating the database: npx cf d1 create hng-stats
        id: "11111111-1111-4111-8111-111111111111",
      }),
      CACHE: bindings.kv({
        // Replace after creating the namespace: npx cf kv namespaces create --title hng-stats-cache
        id: "11111111111111111111111111111111",
      }),
      HNG_USER: bindings.secret(),
      HNG_PASS: bindings.secret(),
      REFRESH_TOKEN: bindings.secret(),
      ALLOWED_ORIGIN: bindings.text("*"),
      SETTINGS_URL: bindings.text("http://game.hng-group.com/settings.js"),
    },
    observability: { enabled: true },
  },
});
