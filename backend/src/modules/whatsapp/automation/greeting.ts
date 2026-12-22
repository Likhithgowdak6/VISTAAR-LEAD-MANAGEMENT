/**
 * "Hi", "Hello sir", "Namaskara", "ವಣಕ್ಕಂ", "👋" - a message that is nothing but hello.
 *
 * WHY THIS IS ITS OWN MODULE. Greetings used to be one entry in non-lead.ts's pleasantry list,
 * so a customer who opened with "Hi" was met with silence, and a "👋" or a "ನಮಸ್ಕಾರ" was not even
 * recognised as text. For a business number a greeting is how most enquiries START, so it needs
 * its own answer rather than a place on a list of things to ignore.
 *
 * Pure and stateless, like opt-out.ts and non-lead.ts beside it. It says what a message IS; the
 * gate in ai-brain/ai-eligibility.ts decides whether to answer it.
 *
 * WHOLE MESSAGE ONLY. "Hi, what do you charge for a wedding?" is an enquiry that opens politely
 * and is deliberately NOT a greeting here - see `opensWithGreeting` for that question.
 *
 * crm-api/app/greeting.py is the same recogniser. contract-fixtures/greeting-cases.json is run
 * against both, so change the two together.
 */

/** Every way of saying hello, written plainly. Repeated letters are collapsed before matching. */
export const GREETING_PHRASES: readonly string[] = Object.freeze([
  // English, and English as it is typed on a phone.
  'hi', 'hello', 'hey', 'helo', 'hallo', 'hellow', 'helow', 'hlo', 'hlw', 'hullo', 'hiya', 'heya', 'hai',
  'greetings', 'good morning', 'good afternoon', 'good evening', 'good day', 'gud morning',
  'gud afternoon', 'gud evening', 'good mrng', 'gud mrng', 'gd morning', 'gd mrng', 'morning', 'gm', 'ge',
  // Indian languages in Latin letters.
  'namaste', 'namasthe', 'namasthey', 'namastey', 'namaskar', 'namaskara', 'namaskaara', 'namaskaram',
  'namaskaragalu', 'namashkar', 'namashkara', 'nomoskar', 'nomoshkar', 'pranam', 'pranaam', 'vanakkam',
  'vanakam', 'ram ram', 'radhe radhe', 'jai shree ram', 'jai shri ram', 'jai shree krishna',
  'jai shri krishna', 'jai jinendra', 'sat sri akal', 'sat shri akal', 'sasriyakal', 'kem cho',
  'khamma ghani', 'suprabhat', 'shubh prabhat', 'shubhodaya', 'salaam', 'salam', 'adaab',
  'assalamualaikum', 'assalamu alaikum', 'assalam alaikum', 'assalam o alaikum', 'as salamu alaikum',
  'as salam alaikum', 'aslam alaikum', 'aslamualaikum', 'aslam walekum', 'salam alaikum',
  // The same greetings in their own scripts.
  'नमस्ते', 'नमस्कार', 'प्रणाम', 'राम राम', 'राधे राधे', 'सुप्रभात', 'शुभ प्रभात', 'हाय', 'हैलो', 'हेलो', 'हलो',
  'ನಮಸ್ಕಾರ', 'ನಮಸ್ಕಾರಗಳು', 'ನಮಸ್ತೆ', 'ನಮಸ್ತೇ', 'ಶುಭೋದಯ', 'ಹಾಯ್', 'ಹಲೋ', 'ಹೆಲೋ', 'ಹಾಯ',
  'வணக்கம்', 'நமஸ்காரம்', 'ஹாய்', 'ஹலோ', 'காலை வணக்கம்', 'மாலை வணக்கம்',
  'నమస్కారం', 'నమస్తే', 'నమస్కారములు', 'శుభోదయం', 'హాయ్', 'హలో',
  'നമസ്കാരം', 'നമസ്തേ', 'സുപ്രഭാതം', 'ഹായ്', 'ഹലോ',
  'নমস্কার', 'সুপ্রভাত', 'হাই', 'হ্যালো',
  'નમસ્તે', 'નમસ્કાર', 'કેમ છો', 'હાય', 'હેલો', 'જય શ્રી કૃષ્ણ',
  'ਸਤ ਸ੍ਰੀ ਅਕਾਲ', 'ਨਮਸਤੇ', 'ਹੈਲੋ', 'ନମସ୍କାର',
  'السلام علیکم', 'السلام عليكم', 'سلام', 'آداب', 'ہیلو',
]);

/** Who the greeting is addressed to. Never a greeting on their own: "sir" is not "hi sir". */
export const GREETING_ADDRESS_WORDS: readonly string[] = Object.freeze([
  'sir', 'sirs', 'madam', 'maam', 'mam', 'mem', 'bro', 'brother', 'bhai', 'bhaiya', 'bhaiyya', 'boss',
  'ji', 'jee', 'anna', 'akka', 'didi', 'sis', 'sister', 'dear', 'team', 'there', 'all', 'everyone',
  'friend', 'friends', 'saar', 'saab', 'sahab', 'sahib', 'garu', 'avare', 'avre', 'chetta', 'chechi',
  'uncle', 'aunty', 'aunti', 'guru', 'machi', 'macha', 'da', 'and', 'again', 'once', 'very', 'a', 'to', 'you',
  'सर', 'जी', 'मैडम', 'भाई', 'भैया', 'दीदी', 'ಸರ್', 'ಮೇಡಂ', 'ಮೇಡಮ್', 'ಅಣ್ಣ', 'ಅವರೇ', 'ಅಕ್ಕ',
  'சார்', 'மேடம்', 'அண்ணா', 'అన్నా', 'సార్', 'మేడం', 'మేడమ్', 'గారు', 'సర్', 'സർ', 'സാർ', 'മാഡം', 'ചേട്ടാ', 'ചേച്ചി',
  'স্যার', 'ম্যাডাম', 'દાદા', 'સર', 'ભાઈ', 'ਜੀ', 'ਸਰ',
]);

/** Small talk that may FOLLOW a greeting without turning it into anything else. */
export const GREETING_SMALL_TALK: readonly string[] = Object.freeze([
  'how are you', 'how r u', 'how are u', 'how r you', 'how are you doing', 'hope you are doing well',
  'hope you are well', 'kaise ho', 'kaise hain', 'kaise hain aap', 'kaise ho aap', 'aap kaise ho',
  'aap kaise hain', 'hegiddira', 'hegidira', 'hegiddeera', 'chennagidira', 'epdi irukinga', 'ela unnaru',
  'sugamano', 'sukhamano',
]);

/** 👋 and 🙋: only ever hello. */
const WAVE_EMOJI = /[\u{1F44B}\u{1F64B}]/u;
/** 🙏: a namaste from a stranger, a thank-you from someone you are already talking to. */
const FOLDED_HANDS_EMOJI = /\u{1F64F}/u;

/** Longer than this is a sentence, whatever it opens with. */
const MAX_GREETING_WORDS = 10;

/**
 * Letters and digits of every script, lower-cased, one space apart.
 *
 * NOT `normalizeOptOutText`, which keeps only [a-z0-9]: that is right for a list of English
 * phrases and wrong here, because it turns "ನಮಸ್ಕಾರ" into nothing at all.
 */
const toWords = (text: unknown): string[] => {
  if (typeof text !== 'string') {
    return [];
  }

  return text
    .normalize('NFKC')
    .toLowerCase()
    // Joiners and variation selectors sit INSIDE words and emoji, so they vanish rather than split.
    .replace(/[\u200B-\u200F\u2060'’‘`]|[\uFE00-\uFE0F]|\u20E3/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    // "hiiii" and "hellooo" are "hi" and "hello". The phrase lists go through the same step.
    .replace(/(\p{L})\1+/gu, '$1')
    .trim()
    .split(' ')
    .filter(Boolean);
};

const toPhraseSet = (phrases: readonly string[]): ReadonlyMap<string, number> =>
  new Map(phrases.map((phrase) => {
    const words = toWords(phrase);
    return [words.join(' '), words.length] as const;
  }));

const GREETINGS = toPhraseSet(GREETING_PHRASES);
const SMALL_TALK = toPhraseSet(GREETING_SMALL_TALK);
const ADDRESS = toPhraseSet(GREETING_ADDRESS_WORDS);
const LONGEST_PHRASE = Math.max(...GREETINGS.values(), ...SMALL_TALK.values());

/** How many words of `words`, from `start`, the longest phrase in `phrases` covers. 0 = none. */
const matchAt = (
  words: readonly string[],
  start: number,
  phrases: ReadonlyMap<string, number>,
): number => {
  for (let length = Math.min(LONGEST_PHRASE, words.length - start); length > 0; length -= 1) {
    if (phrases.has(words.slice(start, start + length).join(' '))) {
      return length;
    }
  }

  return 0;
};

/** True when there is at least one letter or digit, in ANY script, for something to read. */
export const hasReadableText = (text: unknown): boolean =>
  typeof text === 'string' && /[\p{L}\p{N}]/u.test(text.replace(/[\uFE00-\uFE0F\u20E3]/gu, ''));

export interface GreetingVerdict {
  isGreeting: boolean;
  /** 🙏 alone: hello from a stranger, thanks from anyone else. The caller knows which it is. */
  ambiguous: boolean;
}

/** Whether the WHOLE message is a greeting and nothing more. Safe for null and non-strings. */
export const classifyGreeting = (text: unknown): GreetingVerdict => {
  if (typeof text !== 'string') {
    return { isGreeting: false, ambiguous: false };
  }

  if (!hasReadableText(text)) {
    if (WAVE_EMOJI.test(text)) {
      return { isGreeting: true, ambiguous: false };
    }

    const folded = FOLDED_HANDS_EMOJI.test(text);
    return { isGreeting: folded, ambiguous: folded };
  }

  const words = toWords(text);

  if (words.length === 0 || words.length > MAX_GREETING_WORDS) {
    return { isGreeting: false, ambiguous: false };
  }

  let position = 0;
  let greeted = false;

  while (position < words.length) {
    const greeting = matchAt(words, position, GREETINGS);

    if (greeting > 0) {
      greeted = true;
      position += greeting;
      continue;
    }

    // Everything else is only allowed once somebody has actually said hello.
    const extra = greeted
      ? matchAt(words, position, SMALL_TALK) || matchAt(words, position, ADDRESS)
      : 0;

    if (extra === 0) {
      return { isGreeting: false, ambiguous: false };
    }

    position += extra;
  }

  return { isGreeting: greeted, ambiguous: false };
};

/** "Hi, can I know more?" - someone being polite to a business, whatever comes after it. */
export const opensWithGreeting = (text: unknown): boolean =>
  matchAt(toWords(text), 0, GREETINGS) > 0;
