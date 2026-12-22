// Shared word lookup so the dictionary proxy and the word-of-the-day route
// return the exact same clean shape. Returns null when the word isn't found;
// throws only when every source failed (so callers can say "unavailable").
//
// Primary: the Free Dictionary API (phonetics, audio, examples, synonyms). It
// sits behind a per-IP Cloudflare rate limit that Vercel's shared egress IPs
// can exhaust, failing every lookup in production. Fallback (also used for
// phrases the primary lacks): Wiktionary for definitions + examples, Datamuse
// for the IPA pronunciation. Only 200s are cached by Next's fetch cache.
const CACHE = { next: { revalidate: 3600 } }; // cache for 1 hour
const TIMEOUT_MS = 5000;
const USER_AGENT = "VOCA/1.0 (https://vocawords.vercel.app; vocabulary learning app)";

export async function fetchDictionary(word) {
  let primaryFailed = false;
  try {
    const entry = await fromFreeDictionary(word);
    if (entry) return entry;
  } catch (err) {
    primaryFailed = true;
    console.warn(`Free Dictionary API failed for "${word}": ${err.message}`);
  }

  const sources = [fromWiktionary(word)];
  // Datamuse's phrase entries are unreliable (Wikipedia titles, run-together IPA).
  if (!word.includes(" ")) sources.push(fromDatamuse(word));
  const [wiki, muse] = await Promise.allSettled(sources);
  for (const [name, r] of [["Wiktionary", wiki], ["Datamuse", muse]]) {
    if (r?.status === "rejected") console.warn(`${name} failed for "${word}": ${r.reason?.message}`);
  }
  const w = wiki.status === "fulfilled" ? wiki.value : null;
  const d = muse?.status === "fulfilled" ? muse.value : null;

  const meanings = w?.meanings.length ? w.meanings : d?.meanings || [];
  if (meanings.length) {
    return {
      word: word.toLowerCase(),
      phonetic: d?.phonetic || "",
      audioUrl: "",
      meanings,
      source: w?.meanings.length ? "wiktionary" : "datamuse",
    };
  }
  // "Not found" needs at least one source that actually answered.
  if (primaryFailed && ![wiki, muse].some((r) => r?.status === "fulfilled")) {
    throw new Error("All dictionary sources failed");
  }
  return null;
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { ...CACHE, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fromFreeDictionary(word) {
  const data = await getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
  const entry = Array.isArray(data) ? data[0] : null;
  if (!entry) return null;

  return {
    word: entry.word,
    phonetic: entry.phonetic || entry.phonetics?.find((p) => p.text)?.text || "",
    audioUrl: entry.phonetics?.find((p) => p.audio)?.audio || "",
    meanings: (entry.meanings || []).map((m) => ({
      partOfSpeech: m.partOfSpeech,
      definitions: (m.definitions || []).slice(0, 3).map((d) => ({
        definition: d.definition,
        example: d.example || "",
        synonyms: d.synonyms?.slice(0, 5) || [],
        antonyms: d.antonyms?.slice(0, 5) || [],
      })),
    })),
    source: "dictionaryapi",
  };
}

// Wiktionary's REST API returns definitions as HTML fragments; flatten to text.
function stripHtml(html) {
  return String(html || "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "") // drop the CSS text, not just its tags
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&") // last, so "&amp;lt;" stays "&lt;"
    .replace(/\s+/g, " ")
    .trim();
}

async function fromWiktionary(word) {
  const lookup = (w) =>
    getJson(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(w.replace(/ /g, "_"))}`, {
      "user-agent": USER_AGENT, // required by Wikimedia's API policy
    });
  const w = word.toLowerCase();
  let data = await lookup(w);
  // Idiom entries usually drop a leading article ("blessing in disguise").
  const bare = w.replace(/^(a|an|the) (?=\S+ )/, "");
  if (!data?.en && bare !== w) data = await lookup(bare);
  const meanings = (data?.en || [])
    .map((p) => ({
      partOfSpeech: String(p.partOfSpeech || "").toLowerCase(),
      definitions: (p.definitions || [])
        .map((d) => ({
          definition: stripHtml(d.definition),
          example: stripHtml(d.parsedExamples?.[0]?.example || d.examples?.[0]).slice(0, 300),
          synonyms: [],
          antonyms: [],
        }))
        .filter((d) => d.definition)
        .slice(0, 3),
    }))
    .filter((m) => m.definitions.length);
  return { meanings };
}

const DATAMUSE_POS = { n: "noun", v: "verb", adj: "adjective", adv: "adverb" };

async function fromDatamuse(word) {
  const w = word.toLowerCase();
  const data = await getJson(`https://api.datamuse.com/words?sp=${encodeURIComponent(w)}&md=dr&ipa=1&max=1`);
  const hit = Array.isArray(data) ? data[0] : null;
  if (!hit || hit.word !== w) return null; // `sp` is fuzzy; only trust an exact hit

  const ipa = hit.tags?.find((t) => t.startsWith("ipa_pron:"))?.slice("ipa_pron:".length).trim();
  const byPos = new Map();
  for (const def of hit.defs || []) {
    const [pos, text] = def.split("\t");
    const key = DATAMUSE_POS[pos] || "other";
    const list = byPos.get(key) || [];
    if (text?.trim() && list.length < 3) {
      list.push({ definition: text.trim(), example: "", synonyms: [], antonyms: [] });
      byPos.set(key, list);
    }
  }
  return {
    phonetic: ipa ? `/${ipa}/` : "",
    meanings: [...byPos].map(([partOfSpeech, definitions]) => ({ partOfSpeech, definitions })),
  };
}
