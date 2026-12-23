import { printLocal } from "../../src/commands/output.js";
import type { CommandIo, LocalIo, LocalResult, ParsedArgs } from "../../src/commands/types.js";

/** A local command's handler run as src/commands/run.ts runs it: no stdout for the handler, one printer for its result. A refusal is still thrown. */
export async function printed<Rest extends unknown[]>(handler: (args: ParsedArgs, io: LocalIo, ...rest: Rest) => Promise<LocalResult>, args: ParsedArgs, io: CommandIo, ...rest: Rest): Promise<number> {
  const { stdout: _stdout, ...localIo } = io;
  return printLocal(await handler(args, localIo, ...rest), args.global, io);
}
