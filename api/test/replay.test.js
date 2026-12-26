// Tests of the match replayer: event filtering and timing, and a full replay
// through the real API (footboard_test) with a fake ML service.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startApi } = require('./helpers/apiServer');
const { startMlStub } = require('./helpers/mlStub');
const { wipe } = require('./helpers/testDb');
const Match = require('../models/Match');
const MatchEvent = require('../models/MatchEvent');
const { selectEvents, delaysMs, parseArgs, parseTypes, ApiClient, replay } = require('../scripts/replay');

const HOME = 'Home FC';
const AWAY = 'Away FC';
const e = (index, minute, type, team, extra = {}) => ({
  index, period: minute >= 120 ? 5 : minute >= 45 ? 2 : 1, minute, second: 0,
  type: { name: type }, team: { name: team }, location: [110, 40], play_pattern: { name: 'Regular Play' }, ...extra,
});
const shot = (index, minute, team, outcome) =>
  e(index, minute, 'Shot', team, {
    shot: { outcome: { name: outcome }, type: { name: 'Open Play' }, body_part: { name: 'Head' }, technique: { name: 'Normal' } },
  });

const EVENTS = [
  e(1, 0, 'Half Start', HOME),
  e(2, 1, 'Ball Receipt*', HOME),
  e(3, 2, 'Pass', HOME, { pass: {} }), // plain pass: dropped
  e(4, 3, 'Pass', HOME, { pass: { shot_assist: true } }), // key pass: kept
  shot(5, 3, HOME, 'Goal'),
  e(6, 10, 'Carry', AWAY),
  e(7, 12, 'Foul Committed', AWAY),
  e(8, 20, 'Bad Behaviour', AWAY),
  e(9, 50, 'Substitution', HOME),
  e(10, 60, 'Own Goal For', AWAY),
  e(11, 60, 'Own Goal Against', HOME),
  shot(12, 120, AWAY, 'Goal'), // shoot-out
];

describe('replay', () => {
  it('keeps only the useful event types, in index order', () => {
    const shuffled = [...EVENTS].reverse();
    assert.deepEqual(selectEvents(shuffled).map((x) => x.index), [4, 5, 7, 8, 9, 10, 11, 12]);
  });

  it('waits the game gap divided by the speed, never negative', () => {
    const evs = [{ minute: 0 }, { minute: 1 }, { minute: 1, second: 30 }, { minute: 0, second: 50 }];
    assert.deepEqual(delaysMs(evs, 60), [0, 1000, 500, 0]);
  });

  it('reads its arguments', () => {
    const a = parseArgs(['--match=42', '--speed', '120', '--reset']);
    assert.equal(a.matchId, '42');
    assert.equal(a.speed, 120);
    assert.equal(a.reset, true);
    assert.match(a.file, /events[\\/]42\.json$/);
    assert.throws(() => parseArgs([]), /Usage/);
  });

  it('defaults to every useful type, the match rhythm and a single round', () => {
    const a = parseArgs(['--match=42']);
    assert.equal(a.types, null);
    assert.equal(a.interval, null);
    assert.equal(a.limit, null);
    assert.equal(a.loop, 1);
  });

  it('narrows the events down with --types', () => {
    const types = parseTypes('shot, OWN-GOAL');
    assert.deepEqual([...types].sort(), ['Own Goal Against', 'Own Goal For', 'Shot']);
    assert.deepEqual(selectEvents(EVENTS, types).map((x) => x.index), [5, 10, 11, 12]);
    // key-pass keeps only the passes that create a chance, as without --types.
    assert.deepEqual(selectEvents(EVENTS, parseTypes('key-pass')).map((x) => x.index), [4]);
    assert.throws(() => parseTypes('shot,goal'), /Unknown --types: goal/);
    assert.throws(() => parseTypes(' , '), /at least one type/);
  });

  it('waits a fixed time between events with an interval', () => {
    const evs = [{ minute: 0 }, { minute: 30 }, { minute: 31 }];
    assert.deepEqual(delaysMs(evs, 60, 500), [0, 500, 500]);
  });

  it('reads the options of a single replay', () => {
    const a = parseArgs(['--match=42', '--types=shot,foul', '--interval', '2000', '--limit=5', '--loop=3']);
    assert.deepEqual([...a.types].sort(), ['Foul Committed', 'Shot']);
    assert.equal(a.interval, 2000);
    assert.equal(a.limit, 5);
    assert.equal(a.loop, 3);

    // A bare --loop repeats forever and does not swallow the next flag.
    const b = parseArgs(['--match=42', '--loop', '--reset']);
    assert.equal(b.loop, Infinity);
    assert.equal(b.reset, true);

    assert.throws(() => parseArgs(['--match=42', '--interval=0']), /--interval/);
    assert.throws(() => parseArgs(['--match=42', '--limit=2.5']), /--limit/);
    assert.throws(() => parseArgs(['--match=42', '--loop=0']), /--loop/);
    assert.throws(() => parseArgs(['--match=42', '--types=']), /at least one type/);
    assert.throws(() => parseArgs(['--agent', '--types=shot']), /not to --agent/);
  });

  describe('through the API', () => {
    let srv;
    let ml;

    before(async () => {
      ml = await startMlStub();
      ml.up();
      srv = await startApi();
      await wipe(Match, MatchEvent);
      await Match.create({ matchId: '777', homeTeam: HOME, awayTeam: AWAY, available: true });
    });

    after(async () => {
      await wipe(Match, MatchEvent);
      await srv.close();
      await ml.close();
    });

    it('sends every useful event, logging in again only after a 401', async () => {
      // Starts with an invalid token: the first request gets 401 and triggers one login.
      const client = new ApiClient(`${srv.base}/api`, {
        email: 'helper@example.com',
        password: 'helper-pass',
        token: 'expired.or.invalid',
      });
      const run = await replay({ matchId: '777', events: EVENTS, speed: 1e6, reset: true, client, log: () => {} });

      assert.equal(client.logins, 1);
      assert.equal(run.sent, 8);
      assert.equal(run.created, 8);
      assert.deepEqual(run.state.score, { home: 1, away: 1 }); // own goal for AWAY, shoot-out ignored
      assert.deepEqual(run.state.shootout, { home: 0, away: 1 });

      // Replaying again with --reset gives the same result, without duplicates.
      const again = await replay({ matchId: '777', events: EVENTS, speed: 1e6, reset: true, client, log: () => {} });
      assert.equal(again.created, 8);
      assert.equal(await MatchEvent.countDocuments({ matchId: '777' }), 8);
      assert.equal(client.logins, 1);
    });

    it('sends only the chosen types, at a fixed interval, round after round', async () => {
      const client = new ApiClient(`${srv.base}/api`, { email: 'helper@example.com', password: 'helper-pass' });
      const waits = [];
      const run = await replay({
        matchId: '777', events: EVENTS, types: parseTypes('shot,foul'), limit: 2, interval: 250, loop: 2, reset: true,
        client, wait: async (ms) => waits.push(ms), log: () => {},
      });

      // Shots 5 and 12 and foul 7 match; --limit keeps the first two in order.
      assert.equal(run.rounds, 2);
      assert.equal(run.sent, 4);
      assert.equal(run.created, 4); // the second round clears the match, so it stores again
      const stored = await MatchEvent.find({ matchId: '777' }).sort({ sequence: 1 }).lean();
      assert.deepEqual(stored.map((x) => x.sequence), [5, 7]);
      assert.deepEqual(stored.map((x) => x.type), ['Shot', 'Foul Committed']);
      assert.deepEqual(run.state.score, { home: 1, away: 0 });
      // One gap inside each round, plus the pause between the two rounds.
      assert.deepEqual(waits, [250, 250, 250]);
    });

    it('refuses to start when no event matches', async () => {
      const client = new ApiClient(`${srv.base}/api`, { email: 'helper@example.com', password: 'helper-pass' });
      const only = [e(1, 0, 'Half Start', HOME), shot(2, 5, HOME, 'Saved')];
      await assert.rejects(
        replay({ matchId: '777', events: only, types: parseTypes('foul'), client, log: () => {} }),
        /No events to send/
      );
    });

    it('stops with a clear error when the credentials are wrong', async () => {
      const client = new ApiClient(`${srv.base}/api`, { email: 'helper@example.com', password: 'wrong-pass' });
      await assert.rejects(
        replay({ matchId: '777', events: EVENTS, speed: 1e6, client, log: () => {} }),
        /Login failed \(401\)/
      );
    });
  });
});
