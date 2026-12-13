// 0.51 Novel mode: the craft guide. Small models know little about how fiction works, so Lotus carries
// the know-how itself, written once and shared by every model. The story partner reads a page with
// craft.guide; the writer, planner and reviewer get the page that fits their step (craftFor).

export interface CraftPage { id: string; title: string; text: string }

export const CRAFT: CraftPage[] = [
  { id: 'characters', title: 'Characters that feel real', text: `A main character is built from pressure, not a list of traits.
- Want: the concrete goal they chase in the plot (win the trial, find the sister). The reader can picture success.
- Need: what they truly lack inside (to trust, to forgive, to stop hiding). Usually opposed to the want.
- Wound: the past event that made them this way. Show it in behaviour long before it is explained.
- False belief (the lie): what the wound taught them ("if I depend on anyone, I'll be abandoned"). The arc is the lie being tested and broken (or, in a tragedy, confirmed).
- Flaw: what they get wrong because of the lie, and it must cost them in scenes. A character with no flaw has no story.
- Voice: how they talk (sentence length, slang, what they never say, a verbal habit). Two characters must not sound alike.
- Never would: a line they won't cross. Bring them to the edge of it.
- Arc: who they are on page one and on the last page; each act pushes them one step.
- Secrets: something they hide from others, and something they hide from themselves.
Check each main character: Do they want something they can lose? Do they make a choice under pressure in most scenes? Would the story change if they were cut? Side characters need one want and one distinct habit, not a biography.` },
  { id: 'relationships', title: 'How characters pull on each other', text: `Map every pair of important characters: what each wants from the other (love, help, approval, revenge, to be left alone), what each owes or fears, and how the pull changes by the end.
- Every important pair needs friction. Two characters who agree on everything are one character; merge them or give one a competing want.
- Mirror and foil: give the hero someone who faced the same wound and chose differently.
- Shifts are the plot: allies betray, rivals become partners, love turns to doubt. Plan where each shift happens.
- Power: in each pair, who has the upper hand now, and when does it flip?
- Group dynamics: who is the outsider, the peacemaker, the one who says the hard thing?
Look for a cast where everyone wants the same thing, or nobody opposes the hero personally, and sharpen it.` },
  { id: 'world', title: 'A world with rules and costs', text: `A world feels real when its rules have costs and consequences.
- Every power (magic, technology, wealth, status) has a price, a limit and a loophole. State them plainly in the bible and never break them silently.
- Ask the reader's questions early: if healing magic exists, why did her mother die? If there are phones, why can't they call for help?
- Who holds power, how they keep it, and who suffers for it. What do ordinary people eat, fear, celebrate, swear by?
- History only matters where it presses on the present: one old war that still divides families beats ten pages of dates.
- Daily texture: weather, smells, money, travel time, what a day's work looks like. One concrete detail beats a paragraph of explanation.
- Reveal the world through characters who take it for granted; no lectures. Explain a rule at the moment it matters to a choice.
- Keep a calendar (days, seasons, travel times) so the timeline holds.` },
  { id: 'shapes', title: 'Story shapes', text: `Pick a shape that suits the genre, then fit chapters to it.
- Three acts: Act 1 (about 25%) normal world, inciting incident, the hero commits. Act 2 (50%) rising complications, the midpoint (a reveal or reversal that changes the goal), things fall apart, the dark moment. Act 3 (25%) the hero acts on what they learned, climax, new normal.
- Hero's journey: call, refusal, mentor, crossing the threshold, tests and allies, the ordeal, reward, the road back, rebirth, return with something gained.
- Mystery (clue trail): crime early, suspects each with motive and secret, fair clues hidden among red herrings, a midpoint twist, a second crime or setback, the detective's wrong theory, the true solution using clues the reader saw.
- Romance beats: meet (with friction), forced together, growing closeness, midpoint (first kiss or confession), the wound pushes them apart, dark moment (break-up), grand gesture, together.
- Thriller: a ticking clock from chapter one, escalating set pieces, reversals every few chapters, the villain's plan revealed late, a climax at the worst possible place.
- Tragedy: the flaw wins; each choice tightens the trap the reader can see.
Rising stakes: each act makes failure cost more (personal, then for others, then everything). Subplots must feed the main plot or the hero's arc; cut ones that don't.` },
  { id: 'scenes', title: 'Scenes that work', text: `Every scene has a POV character who wants something in this scene, something in the way, and an outcome that changes the situation (usually for the worse, or better at a price).
- Enter late, leave early. Start in motion, end on a change, a question or a decision.
- Turn: the value at stake should flip (safe to danger, trust to doubt). A scene where nothing changes is a summary; cut or merge it.
- Sequel beats after a big scene: reaction, dilemma, decision. Short is fine.
- Ground the reader in the first lines: who, where, when, in a concrete sensory detail.
- One POV per scene; only what that character can see, know and feel.` },
  { id: 'dialogue', title: 'Dialogue', text: `- People rarely say exactly what they mean; subtext carries the tension.
- Each character's voice: vocabulary, rhythm, what they avoid saying. Cover the names: you should still know who speaks.
- Use "said" mostly; action beats ("She set down the cup.") instead of adverbs.
- Cut greetings, small talk and echoed information ("As you know, Bob...").
- Conflict in every exchange: interruption, evasion, a question answered with a question.
- Keep speeches short; let the other person react.` },
  { id: 'showing', title: 'Showing, not telling', text: `- Show emotion through the body, choices and what a character notices, not labels ("she was angry"). Name an emotion only when it is surprising.
- Specific beats general: "a chipped blue mug" not "a cup". One sharp detail, not five.
- Use all senses, especially smell, sound and touch.
- Tell to move fast through time ("Three weeks passed in rain."); show the moments that matter.
- Trust the reader: don't explain a line after showing it.` },
  { id: 'pacing', title: 'Pacing', text: `- Alternate tension and release: a hard scene, then a quieter one where characters absorb it.
- Short sentences and paragraphs speed up action; longer ones slow down reflection.
- Each chapter should end with a hook: a question, a danger, a reveal, a decision.
- Cut any scene that doesn't change the plot or a relationship. Middle chapters sag when the goal stays the same; add a reversal.
- Vary scene openings (dialogue, action, setting, thought) so chapters don't start the same way.` },
  { id: 'foreshadowing', title: 'Foreshadowing and pay-off', text: `- Every promise the story makes (a locked door, a prophecy, a skill learned, a gun on the wall) must pay off, and every pay-off needs a set-up.
- Plant set-ups lightly, inside other action, so readers notice but don't dwell.
- Pay off in a way that is surprising yet inevitable: the reader looks back and sees it was there.
- Keep a promises list. In the last act, pay off or close every open promise.
- Twists work only if the clues were fair.` },
  { id: 'prose', title: 'Prose and habits to avoid', text: `Write clean, concrete prose in the book's voice. Avoid the habits that make machine writing obvious:
- Stock phrases: a breath she didn't know she was holding, shivers down the spine, eyes widened, the air was thick with, a testament to, tapestry, symphony of, a dance of, little did they know, suddenly, couldn't help but, a mix of X and Y, time seemed to stand still.
- Ending scenes on a vague moral or a summary of feelings ("and for the first time, she felt hope").
- Repeating the same gesture (nodding, sighing, smirking, jaw clenching) or the same scene opening.
- Lists of three adjectives, rhetorical questions in narration, and characters explaining their feelings in full sentences.
- Purple description. Prefer strong verbs and nouns to adverbs and adjectives.
Vary sentence length. Keep paragraphs short in action.` },
  { id: 'fantasy', title: 'Genre: fantasy', text: `Readers want wonder with rules. A magic system with costs, a world with history that presses on the plot, a quest or conflict that grows from local to epic. Avoid chosen-one clichés unless subverted; give villains understandable aims. Introduce invented words sparingly, each with meaning clear from context. Map travel times.` },
  { id: 'scifi', title: 'Genre: science fiction', text: `Build from one or two big "what ifs" and follow their consequences for ordinary life. Technology has limits, costs and side effects; characters use it casually. Keep the science consistent with the bible. The best stories ask what the change does to people, not just what it does.` },
  { id: 'thriller', title: 'Genre: thriller and suspense', text: `A clear threat and a ticking clock from the start. Short chapters ending on hooks. The hero is always behind and making costly choices. Reversals every few chapters, a villain who is competent, and a climax where the hero's flaw nearly costs everything. Information is rationed: the reader knows just enough to dread.` },
  { id: 'romance', title: 'Genre: romance', text: `The relationship is the main plot and ends happily (or happy for now). Both leads need arcs and wounds that the other person touches. Keep external obstacles AND internal ones; the internal ones keep them apart longest. Chemistry lives in banter, small kindnesses and noticing. Follow the beats: meet, forced proximity, falling, midpoint, wound breaks them, grand gesture.` },
  { id: 'mystery', title: 'Genre: mystery', text: `Play fair: every clue the detective uses must be on the page before the solution. Each suspect has a motive, an opportunity and a secret (often not the crime). Red herrings must have their own true explanation. Track who knows what and when in the record. The solution should reframe earlier scenes.` },
  { id: 'horror', title: 'Genre: horror', text: `Dread before shock: build the wrongness slowly through small details. Keep the monster mostly unseen. Characters must have reasons to stay. Isolation, the body, the familiar made strange. The rules of the threat stay consistent even when unexplained.` },
  { id: 'literary', title: 'Genre: literary fiction', text: `Character and voice lead; plot can be quiet but something must change. Precise, fresh language and images that carry meaning. Themes emerge from choices, never stated. Interior life matters, but tie it to concrete scenes and objects. Endings can be open but must feel earned.` },
];

export function craftPage(id: string): CraftPage | null {
  const k = String(id ?? '').toLowerCase().trim();
  return CRAFT.find((p) => p.id === k) ?? CRAFT.find((p) => p.title.toLowerCase().includes(k) || k.includes(p.id)) ?? null;
}

/** The genre page that fits a genre name ("epic fantasy" → fantasy). */
export function genrePage(genre: string): CraftPage | null {
  const g = genre.toLowerCase();
  const id = /fantas/.test(g) ? 'fantasy' : /sci|science|space|cyber|dystop/.test(g) ? 'scifi' : /thrill|suspense|spy|crime/.test(g) ? 'thriller' : /romanc|love/.test(g) ? 'romance' : /myster|detective|whodun/.test(g) ? 'mystery' : /horror|ghost|gothic/.test(g) ? 'horror' : /literary|drama|histor/.test(g) ? 'literary' : '';
  return id ? craftPage(id) : null;
}

/** The pages each step of the job reads. */
export function craftFor(step: 'workshop' | 'plan' | 'write' | 'review', genre = ''): string {
  const ids: Record<typeof step, string[]> = { workshop: ['characters', 'relationships', 'world'], plan: ['shapes', 'foreshadowing', 'pacing'], write: ['scenes', 'dialogue', 'showing', 'prose'], review: ['scenes', 'pacing', 'prose'] };
  const pages = ids[step].map((i) => craftPage(i)!).filter(Boolean);
  const g = genrePage(genre);
  if (g) pages.push(g);
  return pages.map((p) => `## ${p.title}\n${p.text}`).join('\n\n');
}

/** Short lines for the writer's briefing (the full pages are too long for small PCs). */
export const WRITE_RULES = [
  'Write the scene as finished prose for the book: no headings, no notes, no summary at the end.',
  'Stay inside the POV character: only what they see, know and feel.',
  'Start in motion with a concrete detail of who, where and when; end on a change, a question or a decision.',
  'Each character sounds like themselves (see their cards); use "said" and action beats.',
  'Show feelings through action, the body and what the character notices; one sharp detail beats five.',
  'Never contradict the cards, the record or the story so far. Dead characters stay dead.',
];

/** Phrases machine-written fiction overuses (the repetition finder looks for them too). */
export const CLICHES = [
  "breath (s?he|they|i) didn'?t know (s?he|they|i) (was|were) holding", 'shivers? (ran |went )?down (his|her|their|my) spine', 'the air (was|hung) thick with', 'a testament to',
  'tapestry of', 'symphony of', 'a dance of', 'little did (s?he|they|i) know', "couldn'?t help but", 'time (seemed to )?(stood|stand) still', 'a mix(ture)? of [a-z]+ and [a-z]+',
  'eyes widened', 'let out a breath', 'a wave of [a-z]+ washed over', 'barely above a whisper', 'sent a jolt', 'in that moment', 'for the first time in (a long time|years)', 'the weight of (it all|the world)',
];
