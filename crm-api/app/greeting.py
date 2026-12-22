"""
"Hi", "Hello sir", "Namaskara", "ನಮಸ್ಕಾರ", "👋" - a message that is nothing but hello.

PORTED FROM backend/src/modules/whatsapp/automation/greeting.ts, which explains why greetings are
their own question. Pure and stateless. WHOLE MESSAGE ONLY: "Hi, what do you charge for a
wedding?" opens politely and is an enquiry - `opens_with_greeting` answers that one.

contract-fixtures/greeting-cases.json is run against both recognisers; change the two together.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, NamedTuple

# Every way of saying hello, written plainly. Repeated letters are collapsed before matching.
GREETING_PHRASES: tuple[str, ...] = (
    # English, and English as it is typed on a phone.
    'hi', 'hello', 'hey', 'helo', 'hallo', 'hellow', 'helow', 'hlo', 'hlw', 'hullo', 'hiya', 'heya', 'hai',
    'greetings', 'good morning', 'good afternoon', 'good evening', 'good day', 'gud morning',
    'gud afternoon', 'gud evening', 'good mrng', 'gud mrng', 'gd morning', 'gd mrng', 'morning', 'gm', 'ge',
    # Indian languages in Latin letters.
    'namaste', 'namasthe', 'namasthey', 'namastey', 'namaskar', 'namaskara', 'namaskaara', 'namaskaram',
    'namaskaragalu', 'namashkar', 'namashkara', 'nomoskar', 'nomoshkar', 'pranam', 'pranaam', 'vanakkam',
    'vanakam', 'ram ram', 'radhe radhe', 'jai shree ram', 'jai shri ram', 'jai shree krishna',
    'jai shri krishna', 'jai jinendra', 'sat sri akal', 'sat shri akal', 'sasriyakal', 'kem cho',
    'khamma ghani', 'suprabhat', 'shubh prabhat', 'shubhodaya', 'salaam', 'salam', 'adaab',
    'assalamualaikum', 'assalamu alaikum', 'assalam alaikum', 'assalam o alaikum', 'as salamu alaikum',
    'as salam alaikum', 'aslam alaikum', 'aslamualaikum', 'aslam walekum', 'salam alaikum',
    # The same greetings in their own scripts.
    'नमस्ते', 'नमस्कार', 'प्रणाम', 'राम राम', 'राधे राधे', 'सुप्रभात', 'शुभ प्रभात', 'हाय', 'हैलो', 'हेलो', 'हलो',
    'ನಮಸ್ಕಾರ', 'ನಮಸ್ಕಾರಗಳು', 'ನಮಸ್ತೆ', 'ನಮಸ್ತೇ', 'ಶುಭೋದಯ', 'ಹಾಯ್', 'ಹಲೋ', 'ಹೆಲೋ', 'ಹಾಯ',
    'வணக்கம்', 'நமஸ்காரம்', 'ஹாய்', 'ஹலோ', 'காலை வணக்கம்', 'மாலை வணக்கம்',
    'నమస్కారం', 'నమస్తే', 'నమస్కారములు', 'శుభోదయం', 'హాయ్', 'హలో',
    'നമസ്കാരം', 'നമസ്തേ', 'സുപ്രഭാതം', 'ഹായ്', 'ഹലോ',
    'নমস্কার', 'সুপ্রভাত', 'হাই', 'হ্যালো',
    'નમસ્તે', 'નમસ્કાર', 'કેમ છો', 'હાય', 'હેલો', 'જય શ્રી કૃષ્ણ',
    'ਸਤ ਸ੍ਰੀ ਅਕਾਲ', 'ਨਮਸਤੇ', 'ਹੈਲੋ', 'ନମସ୍କାର',
    'السلام علیکم', 'السلام عليكم', 'سلام', 'آداب', 'ہیلو',
)

# Who the greeting is addressed to. Never a greeting on their own: "sir" is not "hi sir".
GREETING_ADDRESS_WORDS: tuple[str, ...] = (
    'sir', 'sirs', 'madam', 'maam', 'mam', 'mem', 'bro', 'brother', 'bhai', 'bhaiya', 'bhaiyya', 'boss',
    'ji', 'jee', 'anna', 'akka', 'didi', 'sis', 'sister', 'dear', 'team', 'there', 'all', 'everyone',
    'friend', 'friends', 'saar', 'saab', 'sahab', 'sahib', 'garu', 'avare', 'avre', 'chetta', 'chechi',
    'uncle', 'aunty', 'aunti', 'guru', 'machi', 'macha', 'da', 'and', 'again', 'once', 'very', 'a', 'to', 'you',
    'सर', 'जी', 'मैडम', 'भाई', 'भैया', 'दीदी', 'ಸರ್', 'ಮೇಡಂ', 'ಮೇಡಮ್', 'ಅಣ್ಣ', 'ಅವರೇ', 'ಅಕ್ಕ',
    'சார்', 'மேடம்', 'அண்ணா', 'అన్నా', 'సార్', 'మేడం', 'మేడమ్', 'గారు', 'సర్', 'സർ', 'സാർ', 'മാഡം', 'ചേട്ടാ', 'ചേച്ചി',
    'স্যার', 'ম্যাডাম', 'દાદા', 'સર', 'ભાઈ', 'ਜੀ', 'ਸਰ',
)

# Small talk that may FOLLOW a greeting without turning it into anything else.
GREETING_SMALL_TALK: tuple[str, ...] = (
    'how are you', 'how r u', 'how are u', 'how r you', 'how are you doing', 'hope you are doing well',
    'hope you are well', 'kaise ho', 'kaise hain', 'kaise hain aap', 'kaise ho aap', 'aap kaise ho',
    'aap kaise hain', 'hegiddira', 'hegidira', 'hegiddeera', 'chennagidira', 'epdi irukinga', 'ela unnaru',
    'sugamano', 'sukhamano',
)

# 👋 and 🙋: only ever hello.
_WAVE_EMOJI = re.compile("[\U0001F44B\U0001F64B]")
# 🙏: a namaste from a stranger, a thank-you from someone you are already talking to.
_FOLDED_HANDS_EMOJI = re.compile("\U0001F64F")

# Longer than this is a sentence, whatever it opens with.
MAX_GREETING_WORDS = 10

# Joiners and variation selectors sit INSIDE words and emoji, so they vanish rather than split.
_INVISIBLE = re.compile("[\u200B-\u200F\u2060\uFE00-\uFE0F\u20E3'\u2019\u2018`]")
_EMOJI_PARTS = re.compile("[\uFE00-\uFE0F\u20E3]")


def _to_words(text: Any) -> list[str]:
    """Letters and digits of every script, lower-cased, repeated letters collapsed."""
    if not isinstance(text, str):
        return []
    normalized = _INVISIBLE.sub("", unicodedata.normalize("NFKC", text).lower())
    kept: list[str] = []
    for char in normalized:
        kind = unicodedata.category(char)[0]
        if kind not in "LMN":
            kept.append(" ")
        elif not (kind == "L" and kept and kept[-1] == char):
            # "hiiii" and "hellooo" are "hi" and "hello". The phrase lists go through the same step.
            kept.append(char)
    return "".join(kept).split()


def _phrase_set(phrases: tuple[str, ...]) -> dict[str, int]:
    return {" ".join(words): len(words) for words in (_to_words(phrase) for phrase in phrases)}


_GREETINGS = _phrase_set(GREETING_PHRASES)
_SMALL_TALK = _phrase_set(GREETING_SMALL_TALK)
_ADDRESS = _phrase_set(GREETING_ADDRESS_WORDS)
_LONGEST_PHRASE = max(*_GREETINGS.values(), *_SMALL_TALK.values())


def _match_at(words: list[str], start: int, phrases: dict[str, int]) -> int:
    """How many words from `start` the longest phrase covers. 0 = none."""
    for length in range(min(_LONGEST_PHRASE, len(words) - start), 0, -1):
        if " ".join(words[start:start + length]) in phrases:
            return length
    return 0


def has_readable_text(text: Any) -> bool:
    """True when there is at least one letter or digit, in ANY script, for something to read."""
    if not isinstance(text, str):
        return False
    return any(unicodedata.category(char)[0] in "LN" for char in _EMOJI_PARTS.sub("", text))


class GreetingVerdict(NamedTuple):
    is_greeting: bool
    # 🙏 alone: hello from a stranger, thanks from anyone else. The caller knows which it is.
    ambiguous: bool = False


def classify_greeting(text: Any) -> GreetingVerdict:
    """Whether the WHOLE message is a greeting and nothing more. Safe for None and non-strings."""
    if not isinstance(text, str):
        return GreetingVerdict(False)
    if not has_readable_text(text):
        if _WAVE_EMOJI.search(text):
            return GreetingVerdict(True)
        folded = bool(_FOLDED_HANDS_EMOJI.search(text))
        return GreetingVerdict(folded, folded)

    words = _to_words(text)
    if not words or len(words) > MAX_GREETING_WORDS:
        return GreetingVerdict(False)

    position = 0
    greeted = False
    while position < len(words):
        greeting = _match_at(words, position, _GREETINGS)
        if greeting:
            greeted = True
            position += greeting
            continue
        # Everything else is only allowed once somebody has actually said hello.
        extra = (_match_at(words, position, _SMALL_TALK) or _match_at(words, position, _ADDRESS)) if greeted else 0
        if not extra:
            return GreetingVerdict(False)
        position += extra
    return GreetingVerdict(greeted)


def opens_with_greeting(text: Any) -> bool:
    """ "Hi, can I know more?" - someone being polite to a business, whatever comes after it."""
    return _match_at(_to_words(text), 0, _GREETINGS) > 0
