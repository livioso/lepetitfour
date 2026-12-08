import { test, describe as group } from 'node:test';
import assert from 'node:assert/strict';
import { parseWhen, nextRun, describe } from '../src/schedule.js';

// Local times, so the tests hold in any time zone.
const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);
// Tuesday 8 December 2026, 10:00.
const NOW = at(2026, 12, 8, 10, 0);
const local = (iso) => { const d = new Date(iso); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; };
const bad = (text, re) => assert.throws(() => parseWhen(text, NOW), (e) => e.status === 400 && re.test(e.message));

group('parseWhen: once, relative', () => {
  test('in 2h', () => assert.deepEqual(parseWhen('in 2h', NOW), { kind: 'once', at: new Date(NOW.getTime() + 2 * 3600e3).toISOString() }));
  test('in 30m', () => assert.equal(parseWhen('in 30m', NOW).at, new Date(NOW.getTime() + 30 * 60e3).toISOString()));
  test('in 1d', () => assert.equal(parseWhen('in 1d', NOW).at, new Date(NOW.getTime() + 86400e3).toISOString()));
  test('in 45 minutes (spaced, long unit)', () => assert.equal(parseWhen('in 45 minutes', NOW).at, new Date(NOW.getTime() + 45 * 60e3).toISOString()));
  test('in 1.5h', () => assert.equal(parseWhen('in 1.5h', NOW).at, new Date(NOW.getTime() + 1.5 * 3600e3).toISOString()));
  test('in 10 with no unit means minutes', () => assert.equal(parseWhen('in 10', NOW).at, new Date(NOW.getTime() + 10 * 60e3).toISOString()));
  test('once in 2h is in 2h', () => assert.deepEqual(parseWhen('once in 2h', NOW), parseWhen('in 2h', NOW)));
  test('upper case and extra spaces', () => assert.deepEqual(parseWhen('  IN   2H ', NOW), parseWhen('in 2h', NOW)));
  test('in without a length', () => bad('in', /in needs a length/));
  test('in with nonsense', () => bad('in soon', /in needs a length/));
});

group('parseWhen: once, at a time', () => {
  test('18:00 later today', () => assert.deepEqual(local(parseWhen('18:00', NOW).at), [2026, 12, 8, 18, 0]));
  test('09:00 has passed: tomorrow', () => assert.deepEqual(local(parseWhen('09:00', NOW).at), [2026, 12, 9, 9, 0]));
  test('10:00 exactly now: tomorrow', () => assert.deepEqual(local(parseWhen('10:00', NOW).at), [2026, 12, 9, 10, 0]));
  test('9:05 pads the hour', () => assert.deepEqual(local(parseWhen('9:05', NOW).at), [2026, 12, 9, 9, 5]));
  test('once 18:00', () => assert.deepEqual(local(parseWhen('once 18:00', NOW).at), [2026, 12, 8, 18, 0]));
  test('today 15:30', () => assert.deepEqual(local(parseWhen('today 15:30', NOW).at), [2026, 12, 8, 15, 30]));
  test('today with no time is 09:00, passed', () => bad('today', /has passed/));
  test('today 08:00 has passed', () => bad('today 08:00', /today 08:00 has passed/));
  test('tomorrow 09:00', () => assert.deepEqual(local(parseWhen('tomorrow 09:00', NOW).at), [2026, 12, 9, 9, 0]));
  test('tomorrow alone is 09:00', () => assert.deepEqual(local(parseWhen('tomorrow', NOW).at), [2026, 12, 9, 9, 0]));
  test('tomorrow at a bad time', () => bad('tomorrow noon', /"noon" is not a time/));
  test('over the month and year end', () => {
    const late = at(2026, 12, 31, 23, 0);
    assert.deepEqual(local(parseWhen('tomorrow 09:00', late).at), [2027, 1, 1, 9, 0]);
    assert.deepEqual(local(parseWhen('08:00', late).at), [2027, 1, 1, 8, 0]);
  });
});

group('parseWhen: once, a date', () => {
  test('once 2026-12-24 09:00', () => assert.deepEqual(local(parseWhen('once 2026-12-24 09:00', NOW).at), [2026, 12, 24, 9, 0]));
  test('once 2026-12-24T18:30', () => assert.deepEqual(local(parseWhen('once 2026-12-24T18:30', NOW).at), [2026, 12, 24, 18, 30]));
  test('once alone is not understood', () => bad('once', /does not understand when "once"/));
  test('once with a broken date', () => bad('once 2026-13-45 99:99', /once needs a date and time/));
});

group('parseWhen: repeating', () => {
  test('daily 18:30', () => assert.deepEqual(parseWhen('daily 18:30', NOW), { kind: 'daily', time: '18:30' }));
  test('daily with no time is 09:00', () => assert.deepEqual(parseWhen('daily', NOW), { kind: 'daily', time: '09:00' }));
  test('weekdays 9:00 pads', () => assert.deepEqual(parseWhen('weekdays 9:00', NOW), { kind: 'weekdays', time: '09:00' }));
  test('tue,thu 09:00', () => assert.deepEqual(parseWhen('tue,thu 09:00', NOW), { kind: 'days', days: ['tue', 'thu'], time: '09:00' }));
  test('full day names shorten', () => assert.deepEqual(parseWhen('monday,friday 08:15', NOW), { kind: 'days', days: ['mon', 'fri'], time: '08:15' }));
  test('one day', () => assert.deepEqual(parseWhen('sat', NOW), { kind: 'days', days: ['sat'], time: '09:00' }));
  test('every 4h from 08:00', () => assert.deepEqual(parseWhen('every 4h from 08:00', NOW), { kind: 'hours', every: 4, time: '08:00' }));
  test('every 2 08:00 (no h, no from)', () => assert.deepEqual(parseWhen('every 2 08:00', NOW), { kind: 'hours', every: 2, time: '08:00' }));
  test('every 3h, from 09:00 by default', () => assert.deepEqual(parseWhen('every 3h', NOW), { kind: 'hours', every: 3, time: '09:00' }));
  test('every with no number', () => bad('every hour', /every needs a number of hours/));
  test('daily at a bad time', () => bad('daily 25', /"25" is not a time/));
  test('a bad day', () => bad('tue,funday 09:00', /does not understand/));
  test('nonsense', () => bad('whenever you like', /does not understand when "whenever you like"/));
  test('empty', () => bad('', /does not understand/));
  test('nothing at all', () => assert.throws(() => parseWhen(undefined, NOW), /does not understand/));
});

group('nextRun', () => {
  // NOW is a Tuesday: check it, so the weekday tests mean what they say.
  test('the fixture is a Tuesday', () => assert.equal(NOW.getDay(), 2));
  test('once in the future', () => assert.equal(nextRun({ kind: 'once', at: at(2026, 12, 9, 9).toISOString() }, NOW).getTime(), at(2026, 12, 9, 9).getTime()));
  test('once passed: never', () => assert.equal(nextRun({ kind: 'once', at: at(2026, 12, 1).toISOString() }, NOW), null));
  test('once exactly now: never (strictly after)', () => assert.equal(nextRun({ kind: 'once', at: NOW.toISOString() }, NOW), null));
  test('daily, later today', () => assert.deepEqual(local(nextRun({ kind: 'daily', time: '18:00' }, NOW)), [2026, 12, 8, 18, 0]));
  test('daily, passed today: tomorrow', () => assert.deepEqual(local(nextRun({ kind: 'daily', time: '09:00' }, NOW)), [2026, 12, 9, 9, 0]));
  test('daily, at exactly now: tomorrow', () => assert.deepEqual(local(nextRun({ kind: 'daily', time: '10:00' }, NOW)), [2026, 12, 9, 10, 0]));
  test('daily with no time: 09:00', () => assert.deepEqual(local(nextRun({ kind: 'daily' }, NOW)), [2026, 12, 9, 9, 0]));
  test('weekdays from Friday evening: Monday', () => assert.deepEqual(local(nextRun({ kind: 'weekdays', time: '09:00' }, at(2026, 12, 11, 18))), [2026, 12, 14, 9, 0]));
  test('weekdays from Saturday: Monday', () => assert.deepEqual(local(nextRun({ kind: 'weekdays', time: '09:00' }, at(2026, 12, 12, 8))), [2026, 12, 14, 9, 0]));
  test('weekdays on a weekday morning: today', () => assert.deepEqual(local(nextRun({ kind: 'weekdays', time: '11:00' }, NOW)), [2026, 12, 8, 11, 0]));
  test('days: the next of the days', () => assert.deepEqual(local(nextRun({ kind: 'days', days: ['mon', 'thu'], time: '09:00' }, NOW)), [2026, 12, 10, 9, 0]));
  test('days: today if still to come', () => assert.deepEqual(local(nextRun({ kind: 'days', days: ['tue'], time: '12:00' }, NOW)), [2026, 12, 8, 12, 0]));
  test('days: today passed, a week on', () => assert.deepEqual(local(nextRun({ kind: 'days', days: ['tue'], time: '09:00' }, NOW)), [2026, 12, 15, 9, 0]));
  test('days with none: never', () => assert.equal(nextRun({ kind: 'days', days: [], time: '09:00' }, NOW), null));
  test('weekly (from before) is one day', () => assert.deepEqual(local(nextRun({ kind: 'weekly', day: 'fri', time: '17:00' }, NOW)), [2026, 12, 11, 17, 0]));
  test('weekly with no day: Monday', () => assert.deepEqual(local(nextRun({ kind: 'weekly', time: '09:00' }, NOW)), [2026, 12, 14, 9, 0]));
  test('every 4h from 08:00 at 10:00: 12:00', () => assert.deepEqual(local(nextRun({ kind: 'hours', every: 4, time: '08:00' }, NOW)), [2026, 12, 8, 12, 0]));
  test('every 4h from 08:00 at 12:00 exactly: 16:00', () => assert.deepEqual(local(nextRun({ kind: 'hours', every: 4, time: '08:00' }, at(2026, 12, 8, 12))), [2026, 12, 8, 16, 0]));
  test('every 4h before its start: the start', () => assert.deepEqual(local(nextRun({ kind: 'hours', every: 4, time: '11:00' }, NOW)), [2026, 12, 8, 11, 0]));
  test('every 0h counts as every hour', () => assert.deepEqual(local(nextRun({ kind: 'hours', every: 0, time: '08:00' }, NOW)), [2026, 12, 8, 11, 0]));
  test('every result is strictly after', () => {
    for (const when of [{ kind: 'daily', time: '10:00' }, { kind: 'hours', every: 1, time: '10:00' }, { kind: 'weekdays', time: '10:00' }]) {
      assert.ok(nextRun(when, NOW) > NOW, JSON.stringify(when));
    }
  });
});

group('describe', () => {
  test('daily', () => assert.equal(describe({ kind: 'daily', time: '18:30' }), 'every day at 18:30'));
  test('weekdays', () => assert.equal(describe({ kind: 'weekdays', time: '09:00' }), 'weekdays at 09:00'));
  test('one day', () => assert.equal(describe({ kind: 'days', days: ['mon'], time: '08:00' }), 'every Mon at 08:00'));
  test('days in week order, with and', () => assert.equal(describe({ kind: 'days', days: ['fri', 'mon', 'wed'], time: '08:00' }), 'every Mon, Wed and Fri at 08:00'));
  test('weekly from before', () => assert.equal(describe({ kind: 'weekly', day: 'thu', time: '09:00' }), 'every Thu at 09:00'));
  test('every hour', () => assert.equal(describe({ kind: 'hours', every: 1, time: '08:00' }), 'every 1 hour, from 08:00'));
  test('every 4 hours', () => assert.equal(describe({ kind: 'hours', every: 4, time: '08:00' }), 'every 4 h, from 08:00'));
  test('once', () => assert.match(describe({ kind: 'once', at: at(2026, 12, 24, 9).toISOString() }), /^once, /));
  test('no time: 09:00', () => assert.equal(describe({ kind: 'daily' }), 'every day at 09:00'));
});
