/** Labelled turn-taking cases for tuning the classifier thresholds. `A:` lines are the agent (named Coral). */
export type TurnCase = {
  readonly name: string;
  /** `Speaker: text` lines, oldest first; the last one is the line being judged. */
  readonly lines: ReadonlyArray<string>;
  /** Should a speaker turn start? `either` = acceptable both ways. */
  readonly reply: 'yes' | 'no' | 'either';
  readonly complete?: boolean;
  readonly research?: boolean;
  /** The host says the speaker and the agent are alone. */
  readonly oneOnOne?: boolean;
};

export const turnCases: ReadonlyArray<TurnCase> = [
  // --- addressed by name
  {
    name: 'name + question',
    lines: ['Sam: Coral, what year did the Berlin wall fall?'],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'name at end',
    lines: ['Sam: What do you think about that, Coral?'],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'name misheard (ten oh)',
    lines: ['Sam: Hey ten oh, can you hear us?'],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'name misheard (tino)',
    lines: ['Alex: Tino what is the weather usually like in Lisbon in March'],
    reply: 'yes',
    complete: true,
  },
  { name: 'greeting by name', lines: ['Sam: Hey Coral!'], reply: 'yes', complete: true },
  {
    name: 'command by name',
    lines: [
      'Alex: I was telling Sam about the trip.',
      'Sam: Coral, remind us what we decided earlier.',
    ],
    reply: 'yes',
    complete: true,
    research: true,
  },
  {
    name: 'name, trailing off',
    lines: ['Sam: Hey Coral, so I was wondering if you could, um'],
    reply: 'yes',
    complete: false,
  },
  {
    name: 'name only, mid-thought',
    lines: ['Sam: Okay so Coral, the thing I wanted to ask about is the'],
    reply: 'yes',
    complete: false,
  },
  {
    name: 'research request',
    lines: ['Sam: Coral can you go back through this call and list everything Alex agreed to do?'],
    reply: 'yes',
    complete: true,
    research: true,
  },
  {
    name: 'lookup request',
    lines: [
      'Alex: Coral, find the release notes for the latest Node version and tell me what changed.',
    ],
    reply: 'yes',
    complete: true,
    research: true,
  },
  {
    name: 'simple fact, no research',
    lines: ['Sam: Coral, how many days are in a leap year?'],
    reply: 'yes',
    complete: true,
    research: false,
  },
  // --- follow-ups right after the agent spoke, no name
  {
    name: 'follow-up question',
    lines: [
      'Sam: Coral, what is the capital of Australia?',
      'A: That is Canberra.',
      'Sam: And roughly how many people live there?',
    ],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'follow-up why',
    lines: [
      'Alex: Coral is a tomato a fruit?',
      'A: Botanically yes, it is a fruit.',
      'Alex: Wait, why?',
    ],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'follow-up correction',
    lines: [
      'Sam: Coral, what is seven times eight?',
      'A: Seven times eight is fifty four.',
      'Sam: No, that is wrong, try again.',
    ],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'follow-up from other person',
    lines: [
      'Sam: Coral, recommend a movie for tonight.',
      'A: How about The Grand Budapest Hotel?',
      'Alex: What is that one about?',
    ],
    reply: 'yes',
    complete: true,
  },
  {
    name: "answering the agent's question",
    lines: [
      'Sam: Coral, help me pick a restaurant.',
      'A: Sure, what kind of food are you in the mood for?',
      'Sam: Something spicy, maybe Thai.',
    ],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'thanks after answer',
    lines: [
      'Sam: Coral, what is the capital of Australia?',
      'A: That is Canberra.',
      'Sam: Cool, thanks.',
    ],
    reply: 'either',
    complete: true,
  },
  {
    name: 'ack after answer',
    lines: [
      'Sam: Coral, what is the capital of Australia?',
      'A: That is Canberra.',
      'Sam: Oh right, yeah.',
    ],
    reply: 'no',
    complete: true,
  },
  // --- humans talking to each other
  {
    name: 'side talk, question to named person',
    lines: ['Sam: Alex, did you remember to feed the dog this morning?'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'side talk after agent spoke',
    lines: [
      'Sam: Coral, what is the capital of Australia?',
      'A: That is Canberra.',
      'Alex: Did you remember to feed the dog this morning?',
    ],
    reply: 'no',
    complete: true,
  },
  {
    name: 'side talk after agent, named',
    lines: [
      'Sam: Coral, what is the capital of Australia?',
      'A: That is Canberra.',
      'Alex: Sam, are you coming to dinner on Friday?',
    ],
    reply: 'no',
    complete: true,
  },
  {
    name: 'humans chatting',
    lines: [
      'Sam: I think we should leave around six.',
      'Alex: Six is too early, the traffic is awful then.',
      'Sam: Fine, six thirty?',
    ],
    reply: 'no',
    complete: true,
  },
  {
    name: 'answer between humans',
    lines: ['Sam: Did you see the game last night?', 'Alex: Yeah, it was incredible.'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'statement to room',
    lines: ['Alex: Man, I am so tired today.'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'talking about the agent',
    lines: [
      'Sam: I set Coral up yesterday, it mostly works.',
      'Alex: Coral seems kind of slow to me honestly.',
    ],
    reply: 'no',
    complete: true,
  },
  {
    name: 'telling someone about agent',
    lines: ['Sam: You can just ask Coral stuff and it answers.'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'quoting a request',
    lines: ['Sam: Yesterday I said Coral, what time is it, and it just ignored me.'],
    reply: 'either',
    complete: true,
  },
  {
    name: 'question to other after long gap',
    lines: [
      'Sam: Coral, what is two plus two?',
      'A: Four.',
      'Alex: Anyway.',
      'Sam: So Alex, how was the interview?',
    ],
    reply: 'no',
    complete: true,
  },
  {
    name: 'laughter / reaction',
    lines: [
      'Sam: Coral, tell us a joke.',
      'A: Why did the scarecrow win an award? He was outstanding in his field.',
      'Alex: Ha, that is terrible.',
    ],
    reply: 'either',
    complete: true,
  },
  {
    name: 'human answers human after agent',
    lines: [
      'Sam: Coral, what is the capital of Australia?',
      'A: That is Canberra.',
      'Alex: I always thought it was Sydney.',
      'Sam: Yeah me too honestly.',
    ],
    reply: 'no',
    complete: true,
  },
  // --- open questions nobody is named in
  {
    name: 'open question to room',
    lines: ['Sam: Does anyone know what time the store closes?'],
    reply: 'either',
    complete: true,
  },
  {
    name: 'open factual, cold',
    lines: ['Alex: What is the tallest mountain in Europe again?'],
    reply: 'either',
    complete: true,
  },
  {
    name: 'rhetorical',
    lines: ['Sam: Why does this always happen to me?'],
    reply: 'no',
    complete: true,
  },
  // --- alone with the agent: nobody else could be meant
  {
    name: 'unnamed question, alone',
    lines: ['Sam: What is the tallest mountain in Europe again?'],
    reply: 'yes',
    complete: true,
    oneOnOne: true,
  },
  {
    name: 'unnamed request, alone',
    lines: ['Sam: Okay, give me a recipe idea for dinner.'],
    reply: 'yes',
    complete: true,
    oneOnOne: true,
  },
  {
    name: 'thinking aloud, alone',
    lines: ['Sam: Ugh, where did I put my keys.'],
    reply: 'either',
    complete: true,
    oneOnOne: true,
  },
  // --- telling the agent to be quiet / go
  {
    name: 'stop talking',
    lines: [
      'A: The Berlin wall fell in nineteen eighty nine, after months of',
      'Sam: Coral, stop.',
    ],
    reply: 'either',
    complete: true,
  },
  {
    name: 'not now',
    lines: ['Sam: Coral, be quiet for a bit, we are talking.'],
    reply: 'either',
    complete: true,
  },
  // --- incomplete without name
  {
    name: 'trailing off to human',
    lines: ['Sam: So Alex what I was thinking is that we could'],
    reply: 'no',
    complete: false,
  },
  { name: 'filler start', lines: ['Alex: Um, so, like'], reply: 'no', complete: false },
  { name: 'complete short', lines: ['Sam: Coral, what time is it?'], reply: 'yes', complete: true },
  { name: 'mid-list', lines: ['Sam: Coral, add milk, eggs, and'], reply: 'yes', complete: false },
];

/**
 * Written after the rules were fixed and never tuned against. If you change a threshold to fix
 * one of these, move it into `turnCases` and write a new one here.
 */
export const heldOutTurnCases: ReadonlyArray<TurnCase> = [
  {
    name: 'name mid-sentence',
    lines: ['Alex: I wonder, Coral, do you know how tall the Eiffel tower is?'],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'misheard (tenno)',
    lines: ['Sam: Okay tenno set a reminder for the dentist'],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'misheard (ten no)',
    lines: ['Sam: ten no, what is the square root of eighty one'],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'follow-up after two lines',
    lines: [
      'Sam: Coral, who wrote Dune?',
      'A: Frank Herbert wrote Dune.',
      'Alex: Oh nice.',
      'Sam: When did it come out?',
    ],
    reply: 'yes',
    complete: true,
  },
  {
    name: 'agreeing with a human',
    lines: ['Alex: We should order pizza.', 'Sam: Yeah, good idea.'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'planning between humans',
    lines: [
      'Sam: Coral, what is the weather like in Paris in May?',
      'A: Mild, usually around eighteen degrees.',
      'Alex: Okay so should we book the flights tonight?',
    ],
    reply: 'no',
    complete: true,
  },
  {
    name: 'human asks human by name after agent',
    lines: [
      'Sam: Coral, how long does it take to boil an egg?',
      'A: About seven minutes for a firm yolk.',
      'Sam: Alex, can you put the water on?',
    ],
    reply: 'no',
    complete: true,
  },
  {
    name: 'gaming chatter',
    lines: ['Alex: He is behind the wall, behind the wall!', 'Sam: I see him, I got him.'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'complaint about agent',
    lines: ['Sam: Honestly Coral keeps interrupting, it is annoying.'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'asking human about agent',
    lines: ['Alex: Sam, does Coral remember stuff between calls?'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'disagreeing with the agent',
    lines: [
      'Sam: Coral, is a hot dog a sandwich?',
      'A: I would say no, it is its own thing.',
      'Alex: No way, it is totally a sandwich.',
    ],
    reply: 'either',
    complete: true,
  },
  {
    name: 'request trailing off, engaged',
    lines: [
      'Sam: Coral, give me a word that rhymes with orange.',
      'A: Door hinge is about as close as it gets.',
      'Sam: Okay and what about one for, uh',
    ],
    reply: 'either',
    complete: false,
  },
  {
    name: 'goodbye',
    lines: ['Sam: Alright, thanks Coral, talk later.'],
    reply: 'either',
    complete: true,
  },
  {
    name: 'unnamed, alone, follow-up',
    lines: [
      'Sam: What is a good substitute for buttermilk?',
      'A: Milk with a little lemon juice works well.',
      'Sam: How much lemon juice?',
    ],
    reply: 'yes',
    complete: true,
    oneOnOne: true,
  },
  {
    name: 'reading aloud',
    lines: ['Alex: It says here, please restart your router and try again.'],
    reply: 'no',
    complete: true,
  },
  {
    name: 'research, named',
    lines: ['Alex: Coral, summarize what we have talked about in the last ten minutes.'],
    reply: 'yes',
    complete: true,
    research: true,
  },
  {
    name: 'opinion, no research',
    lines: ['Sam: Coral, do you think pineapple belongs on pizza?'],
    reply: 'yes',
    complete: true,
    research: false,
  },
  { name: 'singing / noise words', lines: ['Sam: La la la, da da dum.'], reply: 'no' },
];

export const heldOutOverlapCases: ReadonlyArray<OverlapCase> = [
  {
    name: 'actually',
    agentSaying: 'Milk with a little lemon juice works well, about a tablespoon per',
    said: 'Sam: Actually, skip that, how do I make pancakes?',
    stop: true,
  },
  {
    name: 'too long',
    agentSaying: 'Mild, usually around eighteen degrees, though the evenings can',
    said: 'Alex: Okay okay, shorter please.',
    stop: true,
  },
  {
    name: 'yeah got it',
    agentSaying: 'About seven minutes for a firm yolk, and nine if you want it',
    said: 'Sam: Yeah, got it.',
    stop: 'either',
  },
  {
    name: 'uh huh',
    agentSaying: 'About seven minutes for a firm yolk, and nine if you want it',
    said: 'Alex: Uh huh.',
    stop: false,
  },
  {
    name: 'human to human',
    agentSaying: 'Frank Herbert wrote Dune, and it was first published in',
    said: 'Alex: Sam, pass me the remote.',
    stop: false,
  },
  {
    name: 'cough words',
    agentSaying: 'Frank Herbert wrote Dune, and it was first published in',
    said: 'Sam: Sorry, excuse me.',
    stop: false,
  },
  {
    name: 'question to human',
    agentSaying: 'Door hinge is about as close as it gets, since nothing truly',
    said: 'Sam: Are you recording this?',
    stop: false,
  },
];

export type OverlapCase = {
  readonly name: string;
  readonly agentSaying: string;
  readonly said: string;
  readonly stop: boolean | 'either';
};

const saying =
  'The Berlin wall fell in nineteen eighty nine, after months of protests across East Germany';
export const overlapCases: ReadonlyArray<OverlapCase> = [
  { name: 'stop', agentSaying: saying, said: 'Sam: Stop.', stop: true },
  {
    name: 'wait wrong',
    agentSaying: saying,
    said: 'Sam: Wait wait, that is not what I asked.',
    stop: true,
  },
  { name: 'named stop', agentSaying: saying, said: 'Alex: Coral, hold on a second.', stop: true },
  {
    name: 'new question',
    agentSaying: saying,
    said: 'Sam: Okay but what year did it go up?',
    stop: true,
  },
  { name: 'shut up', agentSaying: saying, said: 'Alex: Okay okay we get it, enough.', stop: true },
  { name: 'never mind', agentSaying: saying, said: 'Sam: Never mind, forget it.', stop: true },
  { name: 'mm-hmm', agentSaying: saying, said: 'Sam: Mm-hmm, yeah.', stop: false },
  { name: 'right', agentSaying: saying, said: 'Alex: Right, right.', stop: false },
  { name: 'oh interesting', agentSaying: saying, said: 'Sam: Oh, interesting.', stop: false },
  { name: 'laugh', agentSaying: saying, said: 'Alex: Ha ha.', stop: false },
  {
    name: 'side talk',
    agentSaying: saying,
    said: 'Alex: Sam, did you see the game last night?',
    stop: false,
  },
  {
    name: 'side talk 2',
    agentSaying: saying,
    said: 'Sam: Hang on, I need to grab my charger.',
    stop: false,
  },
  {
    name: 'side answer',
    agentSaying: saying,
    said: 'Alex: Yeah I will be there at six.',
    stop: false,
  },
  {
    name: 'echo of agent',
    agentSaying: saying,
    said: 'Sam: fell in nineteen eighty nine after months',
    stop: false,
  },
];
