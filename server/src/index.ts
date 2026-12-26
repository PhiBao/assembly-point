import { serve } from "@hono/node-server";
import { ConfigError, KeyGuardError, loadConfig } from "./config";
import { createApp, createContext } from "./app";

function main() {
  let config;
  try {
    config = loadConfig();
  } catch (e: any) {
    if (e instanceof KeyGuardError) {
      console.error(`Boot blocked: ${e.message}`);
    } else if (e instanceof ConfigError) {
      console.error(`Boot blocked: ${e.message}`);
    } else {
      console.error("Boot blocked: invalid configuration");
    }
    process.exit(1);
  }
  const ctx = createContext(config);
  const app = createApp(ctx);
  serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, (info) => {
    console.log(JSON.stringify({ event: "listen", port: info.port, name: "Assembly Point", mode: config.nodeEnv }));
  });
}

main();
