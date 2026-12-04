import { afterAll, expect, it } from "vitest";
import { recordProjectionChange } from "../../src/control/projectionJournal.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { createHarness, get } from "./fixtures/controlPanel.js";

const h = createHarness();
afterAll(() => h.dispose());
const { panelFixture, seedZeroQuestion } = createOverviewFixtures(h);
const path = "/api/control/open-groups";

it("uses the parsed archive mark for both membership changes and diagnostics", async () => {
  const { panel } = await panelFixture();
  const ids = ["duplicate-invalid", "duplicate-terminal", "escaped-terminal"];
  for (const id of ids) seedZeroQuestion(panel, id);
  const initial = await (await get(panel, path)).json();
  const stored = panel.store.db.prepare("SELECT body FROM groups WHERE id=?");
  const write = panel.store.db.prepare("UPDATE groups SET body=? WHERE id=?");
  const suffixes = [
    '"archived":{"at":1,"actor":"human"},"archived":null',
    '"archived":null,"archived":{"at":1,"actor":"human"}',
    '"arch\\u0069ved":{"at":1,"actor":"human"}',
  ];
  panel.store.transaction(() => {
    ids.forEach((id, i) => write.run(`${String(stored.get(id)!.body).slice(0, -1)},${suffixes[i]}}`, id));
    recordProjectionChange(panel.store, ids);
  });
  const delta = await get(panel, `${path}?sinceChangeSeq=${initial.changeSeq}`);
  expect(delta.status).toBe(200);
  expect(await delta.json()).toMatchObject({ resetRequired: false, groups: [],
    removedGroupIds: ["duplicate-terminal", "escaped-terminal"],
    unreadable: [{ groupId: "duplicate-invalid", reason: "group-archived-invalid", requirement: true }] });
  const full = await get(panel, path);
  expect(full.status).toBe(200);
  expect(await full.json()).toMatchObject({ resetRequired: true, groups: [{ groupId: "grp-1" }], removedGroupIds: [],
    unreadable: [{ groupId: "duplicate-invalid", reason: "group-archived-invalid", requirement: true }] });
});
