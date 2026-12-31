import { PLACE_SPEECH_OVERRIDES } from "@/lib/placePronunciations";

const SPEECH_OVERRIDES: Record<string, string> = {
  ...PLACE_SPEECH_OVERRIDES,
  "Świętokrzyski": "Shfyen-toh-kshiss-kee",
  "Aérodrome": "Air-o-drome",
  "Flugplatz": "Floog-plats",
  "Vliegveld": "Vleeg-velt",
  "Lufthavn": "Loof-havn",
  "Flyveplads": "Floo-eh-plats",
  "Fabrik": "Fah-breek",
  "Fabrique": "Fah-breek",
  "Panzer": "Pahn-tser",
  "Kerület": "Keh-roo-let",
};

const SPECIAL_CHARS: Record<string, string> = {
  ł: "w",
  Ł: "W",
  ø: "o",
  Ø: "O",
  æ: "ae",
  Æ: "Ae",
  œ: "oe",
  Œ: "Oe",
  ß: "ss",
  đ: "d",
  Đ: "D",
  ð: "d",
  Ð: "D",
  þ: "th",
  Þ: "Th",
  ı: "i",
};

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const OVERRIDE_LOOKUP = new Map(
  Object.entries(SPEECH_OVERRIDES).map(([display, spoken]) => [
    display.toLowerCase(),
    spoken,
  ]),
);
const OVERRIDE_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(${Object.keys(SPEECH_OVERRIDES)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join("|")})(?![\\p{L}\\p{N}])`,
  "giu",
);

/**
 * Convert display text into a speech-friendly string: known tricky city names
 * are respelled, then remaining diacritics/ligatures are transliterated so an
 * English voice does not trip over non-ASCII letters.
 */
export function toSpeechText(text: string): string {
  let result = text.replace(OVERRIDE_PATTERN, (match) => {
    return OVERRIDE_LOOKUP.get(match.toLowerCase()) ?? match;
  });
  result = [...result].map((char) => SPECIAL_CHARS[char] ?? char).join("");
  return result.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
