import { runHook } from "../../shared/hook.ts";
import { handleEvent, PLUGIN } from "../handler.ts";

await runHook(PLUGIN, handleEvent);
