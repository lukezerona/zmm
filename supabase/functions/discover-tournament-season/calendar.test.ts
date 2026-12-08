import assert from "node:assert/strict";
import test from "node:test";
import { currentSeason, discoverSeason, seasonAction, type SyncConfig } from "./calendar.ts";

// The NCAA publishes multiple seasons in one table with in-table headings.
const calendar = `<table><tbody>
  <tr><th><strong>FINAL FOUR Sites</strong></th></tr>
  <tr><td>2027</td><td>April 3 &amp; 5</td></tr>
  <tr><td>2028</td><td>April 1 &amp; 3</td></tr>
  <tr><td>2029</td><td>March 31 &amp; April 2</td></tr>
  <tr><th><strong>2027&nbsp;PRELIMINARY ROUND SITES</strong></th></tr>
  <tr><td><div>Opening Round</div></td><td>March 16 &amp; 17</td></tr>
  <tr><td>Opening Round</td><td>March 16&nbsp;&amp;&nbsp;17</td></tr>
  <tr><td>First/Second</td><td>March 18 &amp; 20</td></tr>
  <tr><td>First/Second</td><td>March 19 &amp; 21</td></tr>
  <tr><th><strong>2028&nbsp;PRELIMINARY ROUND SITES</strong></th></tr>
  <tr><td>Opening Round</td><td>March 14 &amp; 15</td></tr>
  <tr><td>First/Second</td><td>March 16 &amp; 18</td></tr>
  <tr><td>First/Second</td><td>March 17 &amp; 19</td></tr>
</tbody></table>`;

const season2027 = { season_year: 2027, tournament_start: "2027-03-14", tournament_end: "2027-04-06" };
const season2028 = { season_year: 2028, tournament_start: "2028-03-12", tournament_end: "2028-04-04" };
const config: SyncConfig = { ...season2027, enabled: true, lifecycle_override: null, entry_deadline_override: null };

test("discovers distinct Selection Sundays from the same official table", () => {
  assert.deepEqual(discoverSeason(calendar, 2027), season2027);
  assert.deepEqual(discoverSeason(calendar, 2028), season2028);
  assert.equal(discoverSeason(calendar, 2029), null);
});

test("handles a Final Four that crosses from March into April", () => {
  const with2029 = calendar.replace("</tbody>", `
    <tr><th>2029 PRELIMINARY ROUND SITES</th></tr>
    <tr><td>Opening Round</td><td>March 13 &amp; 14</td></tr>
    <tr><td>First/Second</td><td>March 15 &amp; 17</td></tr>
    <tr><td>First/Second</td><td>March 16 &amp; 18</td></tr>
    </tbody>`);
  assert.deepEqual(discoverSeason(with2029, 2029), {
    season_year: 2029, tournament_start: "2029-03-11", tournament_end: "2029-04-03",
  });
});

test("refuses contradictory or unrecognized official dates", () => {
  assert.throws(() => discoverSeason(calendar.replace("March 16 &amp; 17", "March 17 &amp; 18"), 2027), /Conflicting/);
  assert.throws(() => discoverSeason(calendar.replace("March 19 &amp; 21", "March 18 &amp; 20"), 2027), /expected/);
});

test("discovers the next season in the fall and the same season in winter", () => {
  assert.equal(currentSeason("2027-09-30"), 2027);
  assert.equal(currentSeason("2027-10-01"), 2028);
  assert.equal(currentSeason("2028-03-01"), 2028);
});

test("rolls over an ended season without overwriting a running season or test override", () => {
  assert.equal(seasonAction({ ...config, enabled: false }, season2028, "2027-10-01"), "rollover");
  assert.equal(seasonAction(config, season2028, "2027-03-20"), "active_season_preserved");
  assert.equal(seasonAction({ ...config, lifecycle_override: "picks_open" }, season2028, "2027-10-01"), "override_preserved");
  assert.equal(seasonAction({ ...config, entry_deadline_override: "2027-12-01T00:00:00Z" }, season2028, "2027-10-01"), "override_preserved");
});

test("only refreshes a changed, enabled season before Selection Sunday", () => {
  const changed = { ...season2027, tournament_end: "2027-04-07" };
  assert.equal(seasonAction(config, season2027, "2027-01-01"), "unchanged");
  assert.equal(seasonAction(config, changed, "2027-01-01"), "refresh");
  assert.equal(seasonAction({ ...config, enabled: false }, changed, "2027-01-01"), "disabled_season_preserved");
  assert.equal(seasonAction(config, changed, "2027-03-14"), "active_season_preserved");
  assert.equal(seasonAction(config, changed, "2027-10-01"), "past_season_preserved");
});
