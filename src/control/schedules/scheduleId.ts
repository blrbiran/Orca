/**
 * B3: `sch-` + the name's slug (lower-cased, runs of non-alphanumerics as `-`), for a client that names a new one.
 * A leaf (#644): `orca schedule` rows compute it while the registry loads, and model.ts's imports (flow templates, the
 * plan library, cron) are not worth loading for every command, `orca --help` included.
 */
export function scheduleIdFor(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 59).replace(/-+$/, "");
  return `sch-${slug === "" ? "schedule" : slug}`;
}
