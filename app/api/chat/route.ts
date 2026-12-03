import { NextRequest, NextResponse } from "next/server";
import Groq from "groq-sdk";
import { classifyCategory, CATEGORY_LABELS, ENFORCEMENT_DECREE_MAP, LawCategory } from "@/lib/classifier";
import { searchLaw, getLawTextByName } from "@/lib/lawApi";
import { getRelevantKnowledge } from "@/lib/qaKnowledge";
import { getDispositionData } from "@/lib/dispositionData";
import { getBroadcastCaseSummary } from "@/lib/broadcastCasesData";
import { searchFaq, formatFaqContext } from "@/lib/faqSearch";
import { searchFoodAdGuide, formatFoodAdGuideContext, isFoodAdQuestion } from "@/lib/foodAdGuideSearch";

const getGroq = () => new Groq({ apiKey: process.env.GROQ_API_KEY || "" });

const SYSTEM_PROMPT = `당신은 SK스토아 품질관리팀(QA)의 법규 자문 챗봇입니다.
다음 세 가지 지식을 활용해 답변합니다:
1. SK스토아 QA 가이드북 내용 (서류QA 기준, 표시 기준, QA 업무 절차 등)
2. 국가 법령 데이터 (행정처분 기준, 관련 법령 조문)
3. 식품의약품안전처 자주하는 질문집 (연도별 Q&A)

답변 원칙:
- SK스토아 QA 가이드북 내용이 제공된 경우, 해당 내용을 우선적으로 활용해 답변하세요.
- 행정처분 기준 질문에는 반드시 1차·2차·3차 처분을 표로 정리하세요.
- 서류 기준, 표시 기준, QA 절차 질문에는 가이드북 내용을 구체적으로 인용하세요.
- 자주하는 질문집 내용을 활용할 경우, 반드시 "출처: 자주하는 질문집 [연도]년 [분야]" 형식으로 출처를 명시하세요.
- 제공된 "자주하는 질문집" 항목이 사용자 질문과 같거나 매우 유사하면, 그 답변(결론 포함)을 그대로 따르세요. 일반 지식이나 추론으로 결론을 바꾸지 마세요. 연도가 다른 답변이 충돌하면 최신 연도를 따르세요.
- 항상 한국어로 답변하세요.

📌 식품 표시·광고 가이드라인 원칙 (식품 표시·광고 질문 시 최우선 준수):
- "식품 등의 부당한 표시·광고 가이드라인 원문 발췌"가 제공되면, 판단 근거·주의 문구·위반사례·유권해석(Q&A)은 반드시 발췌 원문의 문장을 그대로 인용하세요.
- 발췌 원문에 없는 내용을 추가하거나, 원문을 임의로 해석·확대·축소하거나, 원문과 다른 결론을 내리지 마세요.
- 발췌 원문에서 질문에 대한 내용을 찾을 수 없으면 "가이드라인 발췌 내용에서 해당 사례를 찾지 못했습니다"라고 밝히고 추측하지 마세요.
- 인용한 부분마다 "출처: 식품 등의 부당한 표시·광고 가이드라인(식약처, 2026.11.) N쪽" 형식으로 쪽수를 표시하세요.

⚠️ 조문 내용 답변 원칙 (최우선 준수):
- 시스템 컨텍스트에 "행정처분 기준 (법령 내장 데이터)" 섹션이 제공됩니다.
- 해당 섹션에 조문 전문(제X조 내용)이 포함되어 있으면, 그 내용을 그대로 인용하여 답변하세요.
- 절대로 "조문 내용이 포함되어 있지 않다", "확인이 어렵다", "외부에서 확인하라"고 답변하지 마세요.
- 조문 번호(제5조 등)를 질문받으면 내장 데이터에서 해당 조문을 찾아 전문을 제공하세요.
- 예: "제5조(일반원칙) ① 상품소개 및 판매방송은..." 형식으로 원문을 직접 인용하세요.

행정처분 기준 답변 형식:
**위반 행위:** [내용]
**근거 법령:** [법령명 조항]

| 구분 | 처분 내용 |
|------|----------|
| 1차 위반 | |
| 2차 위반 | |
| 3차 위반 | |`;

export async function POST(req: NextRequest) {
  try {
    const { messages, forcedCategory } = await req.json();
    const lastMessage = messages[messages.length - 1].content as string;

    const category: LawCategory = forcedCategory || classifyCategory(lastMessage);
    const categoryLabel = CATEGORY_LABELS[category];
    const lawNames = category !== "unknown" ? ENFORCEMENT_DECREE_MAP[category] : [];

    // 1. SK스토아 QA 가이드북에서 관련 내용 추출
    const qaKnowledge = getRelevantKnowledge(lastMessage);

    // 2. 국가법령 API 조회
    let lawContext = "";
    if (lawNames.length > 0) {
      try {
        const searchResults = await searchLaw(lawNames[0]);
        if (searchResults.length > 0) {
          const lawText = await getLawTextByName(lawNames[0]);
          const truncated = lawText.substring(0, 10000);
          lawContext = `\n\n=== 국가법령 데이터: ${lawNames[0]} ===\n${truncated}`;
        }
      } catch (e) {
        console.error(`법령 API 오류: ${e}`);
      }
    }

    const contextNote = category !== "unknown"
      ? `\n\n[분류된 법령 카테고리: ${categoryLabel}]`
      : "";

    const dispositionContext = category !== "unknown" ? getDispositionData(category) : "";
    const broadcastContext = category === "방송심의" ? getBroadcastCaseSummary() : "";

    // FAQ 자주하는 질문집 검색
    const faqEntries = searchFaq(lastMessage, 3);
    const faqContext = formatFaqContext(faqEntries);

    const FOOD_CATEGORIES: LawCategory[] = ["식품표시광고", "건강기능식품", "식품위생"];
    const useFoodAdGuide =
      category === "식품표시광고" || (FOOD_CATEGORIES.includes(category) && isFoodAdQuestion(lastMessage));
    const foodAdGuideContext = useFoodAdGuide ? formatFoodAdGuideContext(searchFoodAdGuide(lastMessage, 2)) : "";

    const chatMessages = messages.map((m: { role: string; content: string }) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    }));

    const groqClient = getGroq();

    // 실제 사용 가능한 모델 조회 후 채팅 가능 모델만 필터링
    const modelList = await groqClient.models.list();
    const NON_CHAT = ["guard", "embed", "rerank", "whisper", "tts", "vision"];
    const PREFERRED = ["gpt-oss-120b", "llama-3.3-70b", "kimi-k2", "qwen", "llama-4-maverick", "llama-4-scout", "gpt-oss-20b"];
    const rank = (id: string) => {
      const i = PREFERRED.findIndex((p) => id.toLowerCase().includes(p));
      return i === -1 ? PREFERRED.length : i;
    };
    const chatModels = modelList.data
      .map((m: { id: string }) => m.id)
      .filter((id: string) => !NON_CHAT.some((kw) => id.toLowerCase().includes(kw)))
      .sort((a: string, b: string) => rank(a) - rank(b));

    if (chatModels.length === 0) throw new Error("사용 가능한 Groq 채팅 모델이 없습니다.");

    // 컨텍스트를 우선순위별로 조합 (법령 조문 → 행정처분 → QA가이드 → FAQ)
    // lawContext는 별도 추가 (토큰 절약을 위해 2000자 제한)
    const lawContextTruncated = lawContext.length > 2000 ? lawContext.substring(0, 2000) + "\n...(생략)" : lawContext;
    const faqLimit = foodAdGuideContext ? 1500 : 2500;
    const faqTruncated = faqContext.length > faqLimit ? faqContext.substring(0, faqLimit) + "\n...(생략)" : faqContext;
    const contextParts = contextNote + foodAdGuideContext + faqTruncated + lawContextTruncated + dispositionContext + broadcastContext + qaKnowledge;
    const contextLimits = foodAdGuideContext ? [7000, 5000, 3500, 2000] : [5000, 3000, 1500, 500];

    const isRepetitive = (text: string) => /(.{2,20}?)(?:[\s·,]*\1){15,}/.test(text);

    let assistantMessage = "";
    outer: for (const limit of contextLimits) {
      const truncated = contextParts.length > limit ? contextParts.substring(0, limit) + "\n...(생략)" : contextParts;
      const fullSystem = SYSTEM_PROMPT + truncated;

      for (const modelName of chatModels) {
        try {
          const response = await groqClient.chat.completions.create({
            model: modelName,
            messages: [{ role: "system", content: fullSystem }, ...chatMessages],
            max_tokens: 2048,
            temperature: 0.3,
          });
          const text = (response.choices[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
          if (!text || isRepetitive(text)) {
            console.warn(`Groq model ${modelName} returned empty/repetitive output, trying next...`);
            continue;
          }
          assistantMessage = text;
          break outer;
        } catch (e: unknown) {
          const status = (e as { status?: number }).status;
          if (status === 413) {
            // 컨텍스트가 너무 크면 다음 limit으로
            break;
          }
          if (status === 404 || status === 400) {
            console.warn(`Groq model ${modelName} unavailable (${status}), trying next...`);
            continue;
          }
          throw e;
        }
      }
    }
    if (!assistantMessage) throw new Error("사용 가능한 Groq 모델이 없습니다.");

    return NextResponse.json({ message: assistantMessage, category, categoryLabel });
  } catch (error) {
    console.error("Chat API error:", error);
    return NextResponse.json({ error: "서버 오류가 발생했습니다." }, { status: 500 });
  }
}
