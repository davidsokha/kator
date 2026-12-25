/**
 * Imported first by the `kator` command. Loading `node:sqlite` prints a notice about Node's own
 * development on every start, which says nothing to the person. Other warnings still show.
 */
const emit = process.emitWarning.bind(process) as (...args: unknown[]) => void;
process.emitWarning = (...args: unknown[]) => {
  if (!String(args[0]).startsWith('SQLite is an experimental feature')) emit(...args);
};
