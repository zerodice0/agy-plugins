import { runHook } from "../../shared/hook.ts";
import { handleHook } from "../hooks.ts";
import { PLUGIN } from "../project.ts";

await runHook(PLUGIN, handleHook);
