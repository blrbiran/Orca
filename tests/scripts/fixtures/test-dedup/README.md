Fixture repository for tests/scripts/testDedupFixture.test.ts (spec 2026-12-09 §9.2, review I11). Files are named
`<path with __ for />.fixture.ts` so this repository's vitest never collects them; the criterion copies them into a
temporary git repository as `<path>.ts` and runs scripts/test-dedup there.
