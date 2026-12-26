const SPEECH_OVERRIDES: Record<string, string> = {
  "Ostrów Mazowiecka": "Ostrov Mazovyetska",
  "Helsingør": "Helsing-yur",
  "Måløy": "Mawloy",
  "Wrocław": "Vrots-wahf",
  "Łódź": "Wootch",
  "Gdańsk": "Guh-dansk",
  "Kraków": "Krak-oof",
  "Poznań": "Poz-nan",
  "Nürnberg": "Nuremberg",
  "München": "Muenkhen",
  "Köln": "Kern",
  "Würzburg": "Vurts-burg",
  "Sønderborg": "Surner-borg",
  "Ærøskøbing": "Air-o-sko-bing",
  "Hillerød": "Hiller-ur",
  "Malmö": "Mal-mur",
  "Châlons-en-Champagne": "Shalon on Shampany",
  "Épinal": "Ay-pee-nal",
  "Königs Wusterhausen": "Kernigs Vuster-howzen",
  "Jindřichův Hradec": "Yindrzhikhuv Hradets",
  "Świętokrzyski": "Shfyen-to-kshiss-kee",
  "Rzeszów": "Zheshoof",
  "København": "Kern-havn",
  "Aérodrome": "Air-o-drome",
  "Flugplatz": "Floog-plats",
  "Kerület": "Kair-oo-let",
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

/**
 * Convert display text into a speech-friendly string: known tricky city names
 * are respelled, then remaining diacritics/ligatures are transliterated so an
 * English voice does not trip over non-ASCII letters.
 */
export function toSpeechText(text: string): string {
  let result = text;
  for (const [display, spoken] of Object.entries(SPEECH_OVERRIDES)) {
    result = result.replace(new RegExp(escapeRegex(display), "gi"), spoken);
  }
  result = [...result].map((char) => SPECIAL_CHARS[char] ?? char).join("");
  return result.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
