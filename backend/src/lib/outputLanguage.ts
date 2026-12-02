// Output-language rule for model prompts: the model writes free text in the language of the input,
// not in English by default. One module per repo (no shared package); keep the copies in step.
//
// Why a detector at all: a generic line ("write in the same language as the input") is enough for
// paragraph-length output, but for one-sentence fields next to an English example (a classification
// `reason`, a job-fit `summary`) the model anchors on English. Naming the language fixes that
// (checked 2026-12-01: Polish `reason` and `summary` stayed English until the prompt said "Polish").
//
// The detector is deliberately small and conservative: script checks plus stopword counts on the
// first 1,000 characters. When it is not sure it returns null and the prompt falls back to the
// generic line, so a wrong name is much less likely than a missing one.

const SAMPLE_CHARS = 1000;

// Stopwords that are frequent in running text and as unshared between languages as possible.
const STOPWORDS: Record<string, string> = {
  English: "the and of to in is that it for with as was on are this be at have from or by not but they you we an his her will can has were which their if would about there what when your all been more",
  Spanish: "el la los las de que y en un una es por con para no se su al lo como mas pero sus le ya o este si porque esta entre cuando muy sin sobre tambien me hasta hay donde quien desde todo nos durante estados todos uno les ni contra otros ese eso ante ellos e esto mi antes algunos que unos yo otro otras otra el tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo nosotros hola gracias",
  Portuguese: "o a os as de que e em um uma para com nao se por mais como mas ao dos das do da no na pelo pela isso ele ela eu voce seu sua tambem muito ja entre quando sao foi nos ou ser tem sem sobre ate esta estao esse essa isto obrigado ola foram havia ainda depois so",
  French: "le la les de des du un une et est en que qui dans pour pas sur au avec ce il elle je vous nous ne se son sa ses plus par mais ou comme sont etre cette tout fait avoir ont aux leur bien aussi sans entre deux merci bonjour ete peut tres",
  German: "der die das und ist in zu den mit von ein eine nicht auf fur sich des dem er sie es wir ich auch als an nach wie bei oder aber wird sind war hat dass noch nur aus um kann wenn mehr vom zum zur uber dann durch diese einen einem einer haben wurde hallo danke bitte",
  Italian: "il lo la i gli le di che e un una in per con non su come ma si sono del della dei delle al alla nel nella piu anche se ha ho essere questo questa loro suo sua tra fra molto gia quando dove perche mi ti ci ne cosa grazie ciao buongiorno stato",
  Dutch: "de het een en van in is dat op te zijn met voor niet aan er ook als maar om bij door ze hij zij wij ik je u dit die naar uit nog wel kan wordt worden dan hebben heeft hun over meer tot geen deze werd waar hallo bedankt alstublieft",
  Polish: "i w nie na z do to sie jest ze o jak ale po co tak za od przez jego jej dla czy tylko juz moze bardzo ten ta te tym tego tej sa byl byla bylo byc by sobie jeszcze lub oraz przy gdy kiedy tez nas was wam pan pani dzien dobry dziekuje prosze czesc",
  Czech: "a v je se na to s z do ze o ale jak pro by za po tak ve od nebo jsou byl byla bylo kdyz jeho jeho jejich uz vsak tedy tento tato toto muze ktery ktera ktere dobry den dekuji prosim ahoj pri bez",
  Turkish: "ve bir bu da de icin ile ne ben sen o biz siz çok daha gibi ama var yok olarak olan mi mu hem ancak kadar sonra her bu tum cok degil merhaba tesekkurler lutfen ise ya veya",
  Indonesian: "yang dan di ke dari untuk dengan ini itu tidak adalah pada akan juga ada saya kami kita anda mereka atau oleh sudah bisa dalam lebih karena kalau tetapi seperti terima kasih halo selamat",
  Romanian: "si de la in cu pe un o ca nu este care sa se pentru mai din sunt dar sau am ai are fost foarte acest aceasta lui ei ele noi voi buna multumesc va ne mi ti",
  Swedish: "och att det som en ar pa i av for med inte den till har de ett jag vi du han hon om men kan sig var fran eller sa nar hej tack ocksa vid sin",
  Danish: "og at det som en er pa i af for med ikke den til har de et jeg vi du han hun om men kan sig var fra eller sa nar hej tak ogsa ved sin",
  Russian: "и в не на я что он с как это по но они мы вы к у же за бы из от так для его ее все был была было быть или если уже только еще ли при мне вас нас им них то этот эта эти когда там здравствуйте спасибо пожалуйста",
  Ukrainian: "і в не на я що він з як це по але вони ми ви до у же за би із від так для його її все був була було бути або якщо вже тільки ще чи при мені вас нас їм них то цей ця ці коли там вітаю дякую будь ласка та є",
  Bulgarian: "и в не на аз че той с как това по но те ние вие до у за от така за му все беше била било бъде или ако вече само още дали при мен вас нас им то този тази тези когато там здравейте благодаря моля се са ще като със",
};

const CYRILLIC = ["Russian", "Ukrainian", "Bulgarian"];
const LATIN = ["English", "Spanish", "Portuguese", "French", "German", "Italian", "Dutch", "Polish", "Czech", "Turkish", "Indonesian", "Romanian", "Swedish", "Danish"];

// Letters that only (or almost only) one Latin-script language uses; each adds weight toward that language.
const MARKERS: Array<[string, RegExp, number]> = [
  ["Polish", /[ąćęłńśźż]/g, 2],
  ["Czech", /[ěřůťďň]/g, 2],
  ["Turkish", /[ğışİ]/g, 2],
  ["Romanian", /[ăâțșţş]/g, 1],
  ["Spanish", /[ñ¿¡]/g, 2],
  ["Portuguese", /[ãõ]/g, 2],
  ["German", /[ß]/g, 2],
];

const stop: Record<string, Set<string>> = {};
for (const [lang, words] of Object.entries(STOPWORDS)) stop[lang] = new Set(words.split(/\s+/).filter(Boolean));

function strip(word: string): string {
  // Fold accents so "también"/"tambien" and "dziękuję"/"dziekuje" both match the lists above.
  return word.normalize("NFD").replace(/\p{M}+/gu, "").replace(/ł/g, "l").replace(/ı/g, "i").replace(/ß/g, "ss");
}

function count(text: string, re: RegExp): number {
  return (text.match(re) || []).length;
}

function pickBest(scores: Array<[string, number]>, minHits: number, margin: number): string | null {
  const sorted = scores.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const top = sorted[0];
  if (!top || top[1] < minHits) return null;
  const second = sorted[1];
  if (second && top[1] < second[1] * margin) return null;
  return top[0];
}

/**
 * Name of the language of `text` ("Polish", "Russian", ...), or null when not sure.
 * Looks at the first 1,000 characters only.
 */
export function detectLanguageName(text: string | null | undefined): string | null {
  const sample = String(text ?? "").slice(0, SAMPLE_CHARS);
  const letters = count(sample, /\p{L}/gu);
  if (letters < 12) return null;

  const share = (re: RegExp) => count(sample, re) / letters;

  // Scripts that map to one language.
  if (share(/[぀-ヿ]/gu) > 0.05) return "Japanese";
  if (share(/[가-힯]/gu) > 0.2) return "Korean";
  if (share(/\p{Script=Han}/gu) > 0.3) return "Chinese";
  if (share(/\p{Script=Thai}/gu) > 0.3) return "Thai";
  if (share(/\p{Script=Greek}/gu) > 0.3) return "Greek";
  if (share(/\p{Script=Hebrew}/gu) > 0.3) return "Hebrew";
  if (share(/\p{Script=Arabic}/gu) > 0.3) {
    if (/[ٹڈڑںے]/u.test(sample)) return "Urdu";
    if (/[پچژگ]/u.test(sample)) return "Persian";
    return "Arabic";
  }
  if (share(/\p{Script=Devanagari}/gu) > 0.3) {
    const hits = (sample.match(/\p{L}[\p{L}\p{M}]*/gu) || []).filter((w) => ["है", "के", "में", "की", "का", "और", "से", "को", "यह", "पर", "हैं", "नहीं"].includes(w)).length;
    return hits >= 2 ? "Hindi" : null;
  }

  const words = (sample.toLowerCase().match(/\p{L}[\p{L}\p{M}]*/gu) || []);
  if (words.length < 3) return null;

  if (share(/\p{Script=Cyrillic}/gu) > 0.5) {
    const scores: Array<[string, number]> = CYRILLIC.map((l) => [l, words.filter((w) => stop[l]!.has(w)).length]);
    // Letters that exist in only one of the three.
    if (/[їєґ]/u.test(sample)) return "Ukrainian";
    if (/[ыэё]/u.test(sample)) return "Russian";
    return pickBest(scores, 2, 1.5);
  }

  if (share(/\p{Script=Latin}/gu) < 0.5) return null;
  const folded = words.map(strip);
  const scores: Array<[string, number]> = LATIN.map((l) => {
    let n = folded.filter((w) => stop[l]!.has(w)).length;
    for (const [lang, re, weight] of MARKERS) if (lang === l) n += count(sample.toLowerCase(), re) * weight;
    return [l, n];
  });
  // Short text needs fewer hits; long text needs a real share of stopwords so names or code do not decide.
  const minHits = Math.max(2, Math.min(4, Math.round(words.length * 0.08)));
  return pickBest(scores, minHits, 1.4);
}

export interface LanguageRuleOptions {
  /** Names of the short free-text fields the model writes, e.g. ["reason"]. Said out loud so the model does not skip them. */
  fields?: string[];
  /** What the output follows, in words. Default: "the input". */
  source?: string;
  /** False for plain-text output (chat replies, drafts): drops the sentence about JSON keys and enum values. Default true. */
  structured?: boolean;
}

/**
 * One paragraph to append to a system prompt. Names the language when it is known; otherwise tells the
 * model to follow the input's language. Keeps JSON keys, enum values and identifiers as specified (unless structured is false).
 */
export function languageRule(sample: string | null | undefined, opts: LanguageRuleOptions = {}): string {
  const source = opts.source ?? "the input";
  const fields = (opts.fields ?? []).map((f) => `"${f}"`);
  const short = fields.length > 0 ? `, including short fields such as ${fields.join(", ")}` : ", including short one-line fields";
  const lang = detectLanguageName(sample);
  const keep = opts.structured === false ? "" : " Keep JSON keys, enum values and identifiers exactly as specified, in their original form.";
  if (lang) {
    return `LANGUAGE: ${source[0]!.toUpperCase()}${source.slice(1)} is written in ${lang}. Write every free-text value you produce${short}, in ${lang}. Do not answer in English unless ${source} is in English.${keep}`;
  }
  return `LANGUAGE: Write every free-text value you produce${short}, in the same language as ${source}. Do not default to English.${keep}`;
}
