// Command line behind the /autolearn skill. Prints what it did; exits non-zero when it refused.
import { runSetup } from "../setup-cli.ts";

const { out, code } = await runSetup(process.argv.slice(2));
process.stdout.write(`${out}\n`);
process.exitCode = code;
