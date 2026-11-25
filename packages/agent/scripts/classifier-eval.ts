// Runs the labelled cases through the real classifier and prints raw probabilities plus the
// decisions the runtime would make.  TYPESAFE_API_KEY=… node packages/agent/scripts/classifier-eval.ts
import { Effect, Layer } from 'effect';
import { Classifier, ClassifierLive, addresses, decideOverlap, decideReply } from '../src/index.ts';
import * as cases from './classifier-cases.ts';

const heldOut = process.env.HELD_OUT === '1';
const turnCases = heldOut ? cases.heldOutTurnCases : cases.turnCases;
const overlapCases = heldOut ? cases.heldOutOverlapCases : cases.overlapCases;

const line = (raw: string) => {
  const [speaker, ...rest] = raw.split(': ');
  return { speaker: speaker === 'A' ? 'Coral' : speaker!, text: rest.join(': ') };
};
const f = (n: number) => n.toFixed(2);
const repeats = Number(process.env.REPEATS ?? 1);

const program = Effect.gen(function* () {
  const classifier = yield* Classifier;
  let wrong = 0;
  let flips = 0;
  let soft = 0;
  const latencies: number[] = [];
  console.log('reply  want   names toAgent toOther expects answers topic complete research  case');
  for (const c of turnCases) {
    const transcript = c.lines.map(line);
    // "engaged" = the agent spoke within the last few lines, as the runtime would see it.
    const engaged = c.lines.slice(-4, -1).some((l) => l.startsWith('A: '));
    const spoke = c.lines.findLastIndex((l) => l.startsWith('A: '));
    const context = {
      named: addresses('Coral', transcript.at(-1)!.text),
      engaged,
      oneOnOne: c.oneOnOne === true,
      sameSpeaker: spoke > 0 && transcript[spoke - 1]!.speaker === transcript.at(-1)!.speaker,
    };
    const decisions = new Set<string>();
    let v = yield* classifier.turn({ agent: 'Coral', transcript });
    for (let i = 0; i < repeats; i++) {
      const t = Date.now();
      v = yield* classifier.turn({ agent: 'Coral', transcript });
      latencies.push(Date.now() - t);
      decisions.add(decideReply(v, context));
    }
    if (decisions.size > 1) flips++;
    const d = decideReply(v, context);
    // For a line that should be ignored, `maybe` is a soft miss: a speaker turn starts with a
    // warning and may still end without speech. Counted separately.
    const ok = c.reply === 'either' || (c.reply === 'yes' ? d === 'reply' : d !== 'reply');
    if (c.reply === 'no' && d === 'maybe') soft++;
    if (c.reply === 'yes' && d === 'maybe') soft++;
    const completeOk = c.complete === undefined || c.complete === v.complete >= 0.5;
    const researchOk = c.research === undefined || c.research === v.needsResearch >= 0.8;
    if (!ok || !completeOk || !researchOk) wrong++;
    console.log(
      `${d.padEnd(6)} ${c.reply.padEnd(6)} ${f(v.namesAgent)}  ${f(v.toAgent)}    ${f(v.toSomeoneElse)}    ${f(v.expectsResponse)}    ${f(v.answersAgent)}    ${f(v.onAgentTopic)}  ${f(v.complete)}${completeOk ? ' ' : '!'}   ${f(v.needsResearch)}${researchOk ? ' ' : '!'}    ${ok ? '  ' : 'X '}${engaged ? '[engaged] ' : ''}${c.oneOnOne ? '[1:1] ' : ''}${c.name}`,
    );
  }
  console.log('\nstop   want   wantsStop toAgent  case');
  for (const c of overlapCases) {
    const v = yield* classifier.overlap({
      agent: 'Coral',
      agentSaying: c.agentSaying,
      said: line(c.said),
    });
    const d = decideOverlap(v);
    const ok = typeof c.stop !== 'boolean' || (d === 'stop') === c.stop;
    if (!ok) wrong++;
    console.log(
      `${d.padEnd(6)} ${String(c.stop).padEnd(6)} ${f(v.wantsStop)}      ${f(v.toAgent)}     ${ok ? '  ' : 'X '}${c.name}: ${c.said}`,
    );
  }
  latencies.sort((a, b) => a - b);
  console.log(
    `\n${soft} landed in the middle band (maybe); ${wrong} wrong of ${turnCases.length + overlapCases.length}; ${flips} turn cases changed decision across ${repeats} repeats; turn classifier p50 ${latencies[Math.floor(latencies.length / 2)]}ms p95 ${latencies[Math.floor(latencies.length * 0.95)]}ms`,
  );
});

Effect.runPromise(program.pipe(Effect.provide(ClassifierLive as Layer.Layer<Classifier>))).then(
  () => process.exit(0),
  (e) => (console.error(e), process.exit(1)),
);
