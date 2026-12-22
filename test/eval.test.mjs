import assert from 'node:assert/strict';
import test from 'node:test';
import { median, summarize, traceTokens } from '../scripts/eval.mjs';

const trace = (n) =>
  `{"type":"assistant"}\n${JSON.stringify({ type: 'result', usage: { input_tokens: n, cache_creation_input_tokens: 1, cache_read_input_tokens: 1, output_tokens: 1 } })}\n`;
const run = (passed, tokens, error) => ({ passed, tracePath: tokens, error });
const output = (...withRuns) => ({
  cases: [
    {
      name: 's.loads',
      runsPerCase: withRuns.length,
      arms: { with: withRuns, without: withRuns.map(() => run(false, 0)) },
      aggregates: { passRate: 2 / 3, passRateWithout: 0 },
    },
  ],
});

test('a result holds both pass rates and the median tokens of the runs with the skill', () => {
  const s = summarize(output(run(true, 10), run(true, 30), run(false, 20)), trace);
  assert.deepEqual(s, {
    passRate: 0.667,
    passRateWithout: 0,
    medianTokens: 23,
    runsPerCase: 3,
    cases: { 's.loads': { passRate: 0.667, passRateWithout: 0 } },
  });
});

test('running out of turns is a score, any other error is not', () => {
  assert.equal(summarize(output(run(false, 1, 'exit 1: Reached maximum number of turns (6)')), trace).passRate, 0);
  assert.throws(() => summarize(output(run(false, 1, 'API error')), trace), /API error/);
});

test('an eval that did not finish has no score', () => {
  assert.throws(() => summarize({ ...output(run(true, 1)), partial: true }, trace), /did not finish/);
  assert.throws(() => summarize({ cases: [] }, trace), /did not finish/);
});

test('median and missing usage', () => {
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.throws(() => traceTokens('{"type":"result"}'), /no usage/);
});
