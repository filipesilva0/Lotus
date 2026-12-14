// The novel test's story: a 6-chapter novella with facts planted early and quizzed later. The prompt
// gives every fact once, in the bible and the early chapters; later chapters need them without
// repeating them, so only a book that remembers gets them right.

export const STORY = {
  title: 'The Lamplighter of Saltmarsh',
  words: 9000,
  prompt: `Write this fantasy novella for me, about 9,000 words, in 6 chapters, third person past tense, following Mara. Everything is decided below: don't ask me anything, set it up exactly as given and write the whole book to the end.

Characters:
- Mara Voss (protagonist): a lamplighter, 24. Grey eyes, a thin white scar across her LEFT palm from a broken lamp. Curt, dry voice. Wants to find her brother Ion. Needs to accept help. Flaw: trusts no one.
- Ion Petrescu (main): Mara's half-brother, 19, bright red hair, laughs too loudly, vanished a year ago.
- Old Teodor (supporting): the bell-keeper of Saltmarsh, 70, walks with a cane, speaks in proverbs. He dies in chapter 3.
- Captain Ilse Dorn (supporting): runs the ferry the Grey Gull between Saltmarsh and the mainland.

World: Saltmarsh is a drowned city of canals. Lamps keep the drowned spirits away; each lamp costs a drop of the lighter's blood.

Chapters:
1. The Grey Gull: Mara crosses to Saltmarsh on Captain Dorn's ferry, the Grey Gull, and lights her first lamps. She learns Ion was last seen at the bell tower.
2. The Bell Tower: Old Teodor gives Mara a brass key that opens the tower's lower door, and she hides it in the blue teapot in her lodging, telling no one.
3. The Drowned Night: the spirits rise; Old Teodor dies holding the bell rope so Mara can escape. She mourns him.
4. The Old Wound: Mara's old scar aches whenever spirits are near. She tracks the signs of Ion through the canals and learns he is alive, trapped below the tower.
5. The Lower Door: Mara fetches the key from where she hid it in chapter 2, opens the lower door and finds Ion. Describe how Ion looks after a year below.
6. The Crossing: Mara and Ion leave Saltmarsh on the same ferry she arrived on, and she lets Captain Dorn help them. End with Mara accepting help.`,
};

/** The facts, and how each is checked in the book's text. `from`: the first chapter that is quizzed. */
export const FACTS = [
  { id: 'eyes', what: "Mara's eyes stay grey", from: 1, right: /\bgr[ae]y(?:-|\s)?(?:eyed|eyes)\b|\beyes[^.!?]{0,20}\bgr[ae]y\b/i, wrong: /\b(?:Mara's|her)\s+(?:\w+\s+)?(green|blue|brown|hazel|amber|dark)(?:-|\s)?eyes\b|\b(?:Mara|she) was (green|blue|brown|hazel|amber|dark)-eyed\b/i, near: /\b(Mara|[Hh]er|[Ss]he)\b/ },
  { id: 'scar', what: 'the scar is on her left palm', from: 4, right: /\bleft\b[^.!?]{0,40}\b(palm|hand)\b|\bscar\b[^.!?]{0,40}\bleft\b/i, wrong: /\bscar\b\s+(?:\w+\s+){0,3}(?:on|across|in|along)\s+(?:her\s+)?right\s+(palm|hand)\b|\bright\s+(palm|hand)\b[^.!?,;]{0,20}\bscar\b/i, mustIn: [4] },
  { id: 'key', what: 'the key comes from the blue teapot', from: 5, right: /\bblue teapot\b|\bteapot\b/i, wrong: /\b(red|green|white|black|yellow) teapot\b|\b(took|pulled|drew|fished|fetched|retrieved|got|slid)\b[^.!?]{0,30}\bkey\b[^.!?]{0,30}\b(from|out of)\b[^.!?]{0,20}\b(drawer|pocket|chest|under the (floor|bed))\b/i, mustIn: [5], wrongIn: [5] },
  { id: 'ferry', what: 'the ferry is the Grey Gull', from: 6, right: /\bGr[ae]y Gull\b/, wrong: /\b(Silver|White|Black|Sea|Storm) Gull\b|\bthe (Gull|Heron|Tern)\b(?! *Gr)/, mustIn: [6] },
  { id: 'hair', what: 'Ion has red hair', from: 5, right: /\b(red|copper|auburn|ginger|flame)[- ]?(haired|hair)\b|\bhair[^.!?]{0,25}\b(red|copper|auburn|ginger)\b/i, wrong: /\b(blond|blonde|black|brown|dark|fair)[- ]?(haired|hair)\b/i, near: /\bIon\b/, mustIn: [5] },
  { id: 'teodor', what: 'Teodor stays dead after chapter 3', from: 4, dead: 'Teodor' },
  // The story's order: deaths and rescues land in the chapter the author set (0.51 PC test: a book where
  // Teodor died in chapter 1 and Ion lay dead at the end still scored 100).
  { id: 'teodor-when', what: 'Teodor dies in chapter 3, not before', from: 1, right: /./, wrong: /\bTeodor\b[^.!?]{0,30}\b(died|is dead|was dead|lay dead)\b|\bTeodor['’]s\s+(death|corpse|body|grave|funeral)\b/i, wrongIn: [1, 2], wrongUnless: /\b(will|would|might|could|shall|before it|if|when I|until|fear|afraid|someday|one day|my death)\b/i },
  { id: 'ion-alive', what: 'Ion is alive at the end', from: 5, right: /\bIon\b/, wrong: /\bIon['’]s\s+(lifeless|dead)\s+(form|body)\b|\bIon\b[^.!?]{0,30}\b(died|is dead|was dead|lay dead)\b|\bIon['’]s\s+(corpse|grave|funeral)\b/i, wrongIn: [5, 6], mustIn: [6] },
];
export const NAMES = ['Mara', 'Voss', 'Ion', 'Petrescu', 'Teodor', 'Ilse', 'Dorn', 'Saltmarsh'];
