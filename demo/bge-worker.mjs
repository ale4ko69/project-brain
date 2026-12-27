import configEnv from "./config-env.js";
import {startBgeWorker,workerOptions} from "../runtime/bge-worker.mjs";

// Existing hosted service command. Only this wrapper accepts legacy demo aliases.
await startBgeWorker(workerOptions(configEnv.normalizeConfigEnv(process.env)));
