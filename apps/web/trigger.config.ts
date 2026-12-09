import { defineConfig } from "@trigger.dev/sdk/v3";

export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF,
  maxDuration: 300,
  // Several stages hold a wallet's whole history in memory; the 0.5 GB default runs out of it.
  machine: "medium-1x",
  dirs: ["./src/server/trigger/tasks"],
} as never);