// Preloaded into the pi process (NODE_OPTIONS=--import): snapshot the heap at
// the moment the first RPC reply is written, so memo-memory-pi measures a real
// startup's memory instead of a fixture's.
import { writeFileSync } from "node:fs";

const out = process.env.PI_MEM_OUT;
if (out) {
  const write = process.stdout.write.bind(process.stdout);
  let done = false;
  process.stdout.write = (chunk, ...rest) => {
    if (!done && typeof chunk === "string" && chunk.includes('"command":"get_state"')) {
      done = true;
      try {
        writeFileSync(out, JSON.stringify(process.memoryUsage()));
      } catch {}
    }
    return write(chunk, ...rest);
  };
}
