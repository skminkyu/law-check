import guideline from "@/lib/foodAdGuideline.json";

interface GuidePage {
  page: number;
  section: string;
  text: string;
}

const pages = guideline as GuidePage[];
const SOURCE = "식품 등의 부당한 표시·광고 가이드라인(식약처, 2026.11.)";
const PARTICLES = /(은|는|이|가|을|를|의|에|에서|으로|로|와|과|도|만|인가요|인가|나요|되나요|가능한가요|가능|할까요|해도|하면|입니다|해요)$/;

const FOOD_AD_QUESTION = /광고|표시|문구|표현|홍보|상세페이지|영양제|다이어트|효능|효과|예방|치료|기능성|천연|무첨가|non-?gmo|체험기|추천|의사|비교|최고|특허|인증/i;

export function isFoodAdQuestion(question: string): boolean {
  return FOOD_AD_QUESTION.test(question);
}

const corpus = pages.map((p) => p.text).join("\n");

// 조사·어미가 붙은 단어는 원문에 존재하는 가장 긴 앞부분으로 맞춤 (예: 쌍화차라는 → 쌍화차)
function keywords(query: string): string[] {
  return query
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(PARTICLES, ""))
    .map((w) => {
      for (let n = w.length; n >= 2; n--) {
        if (corpus.includes(w.slice(0, n))) return w.slice(0, n);
      }
      return "";
    })
    .filter((w) => w.length >= 2);
}

export function searchFoodAdGuide(query: string, maxResults = 2): GuidePage[] {
  const kws = keywords(query);
  if (kws.length === 0) return [];
  const idf = new Map(
    kws.map((kw) => {
      const df = pages.filter((p) => p.text.includes(kw)).length;
      return [kw, Math.log((pages.length + 1) / (df + 1))];
    })
  );
  return pages
    .map((p) => {
      let score = 0;
      for (const kw of kws) {
        const hits = p.text.split(kw).length - 1;
        if (hits > 0) score += idf.get(kw)! * (1 + Math.min(hits, 3) / 3);
        if (p.section.includes(kw)) score += 1;
      }
      return { p, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults)
    .map((s) => s.p);
}

export function formatFoodAdGuideContext(results: GuidePage[]): string {
  if (results.length === 0) return "";
  const items = results.map(
    (p) => `[${p.section} / ${p.page}쪽]\n${p.text}\n출처: ${SOURCE} ${p.page}쪽`
  );
  return `\n\n=== ${SOURCE} 원문 발췌 ===\n${items.join("\n\n")}`;
}
