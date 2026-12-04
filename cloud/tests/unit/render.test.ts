import { describe, expect, it } from "vitest";
import { type Measure, PAGE, paginate, tokens, wrap } from "../../src/render/layout";
import {
  flagsToLetters,
  fontsNeeded,
  isRtl,
  lineHeightFor,
  placeSegments,
  postFonts,
  renderable,
  segments,
} from "../../src/render/scripts";

// A fake measure: every character 20 px wide at size 34, scaled with size.
const measure: Measure = (text, size) => [...text].length * 20 * (size / 34);

describe("scripts", () => {
  it("fetches only the fonts a post needs, each with just its characters", () => {
    const needed = fontsNeeded("Hello Привет 😂 پاکستان नमस्ते 你好");
    expect([...needed.keys()].sort()).toEqual(
      ["Noto Emoji", "Noto Nastaliq Urdu", "Noto Sans Devanagari", "Noto Sans SC"].sort(),
    );
    expect(needed.get("Noto Sans SC")).toBe("你好");
    expect(needed.has("Noto Sans")).toBe(false);
  });

  it("draws Urdu in Nastaliq, other Arabic-script text in Naskh, and Han by the post's other letters", () => {
    expect(postFonts("پاکستان زندہ باد").arabic).toBe("Noto Nastaliq Urdu");
    expect(postFonts("مرحبا بالعالم").arabic).toBe("Noto Naskh Arabic");
    expect(postFonts("日本語のテキスト").han).toBe("Noto Sans JP");
    expect(postFonts("한국어 漢字").han).toBe("Noto Sans KR");
    expect(postFonts("中文").han).toBe("Noto Sans SC");
  });

  it("knows which paragraphs run right to left", () => {
    expect(isRtl("پاکستان زندہ باد")).toBe(true);
    expect(isRtl("123 שלום")).toBe(true);
    expect(isRtl("Hello پاکستان")).toBe(false);
    expect(lineHeightFor("پاکستان", "Noto Nastaliq Urdu")).toBeGreaterThan(
      lineHeightFor("Hello", "Noto Nastaliq Urdu"),
    );
  });

  it("keeps scripts resvg can't shape as native text", () => {
    for (const ok of ["English", "پاکستان", "مرحبا", "שלום", "你好", "こんにちは", "안녕", "สวัสดี", "😂"])
      expect(renderable(ok)).toBe(true);
    for (const no of [
      "नमस्ते",
      "বাংলা",
      "ਪੰਜਾਬੀ",
      "ગુજરાતી",
      "தமிழ்",
      "తెలుగు",
      "ಕನ್ನಡ",
      "മലയാളം",
      "မြန်မာ",
      "Hello नमस्ते",
    ])
      expect(renderable(no)).toBe(false);
  });

  it("turns flags, which no outline emoji font draws, into their letters", () => {
    expect(flagsToLetters("Italy 🇮🇹 and 🇬🇧!")).toBe("Italy IT and GB!");
  });
});

describe("segments and placement", () => {
  const choice = { arabic: "Noto Nastaliq Urdu", han: "Noto Sans SC" };

  it("splits a line into one-font runs, with spaces explicit", () => {
    const segs = segments("پاکستان PK 🔥", choice);
    expect(segs.map((s) => (s.kind === "space" ? "_" : `${s.family}:${s.dir}`))).toEqual([
      "Noto Nastaliq Urdu:rtl",
      "_",
      "Noto Sans:ltr",
      "_",
      "Noto Emoji:neutral",
    ]);
  });

  it("lays an Urdu line out right to left, keeping a Latin run left to right inside it", () => {
    const segs = segments("اب PK 2026 تک", choice);
    const width = (s: (typeof segs)[number]) => (s.kind === "space" ? 10 : 100);
    const placed = placeSegments(segs, width, "rtl", 1000);
    const at = (text: string) => placed.find((p) => p.seg.kind === "text" && p.seg.text === text)!;
    // First Urdu word at the right edge, last one leftmost; "PK 2026" stays one left-to-right run between them.
    expect(segs.filter((s) => s.kind === "text").map((s) => (s.kind === "text" ? s.text : ""))).toEqual([
      "اب",
      "PK 2026",
      "تک",
    ]);
    expect(at("اب").x).toBe(900);
    expect(at("اب").rtl).toBe(true);
    expect(at("PK 2026").rtl).toBe(false);
    expect(at("تک").x).toBeLessThan(at("PK 2026").x);
  });

  it("keeps a plain left-to-right line in order", () => {
    const segs = segments("Hello 🔥 world", choice);
    const placed = placeSegments(segs, (s) => (s.kind === "space" ? 10 : 50), "ltr", 64);
    expect(placed.filter((p) => p.seg.kind === "text").map((p) => p.x)).toEqual([64, 124, 184]);
  });
});

describe("layout", () => {
  it("splits Chinese and Japanese per character, other scripts per word", () => {
    expect(tokens("你好 world")).toEqual(["你", "好", "world"]);
    expect(tokens("  two   words ")).toEqual(["two", "words"]);
  });

  it("wraps within the width and cuts a word longer than a line", () => {
    const lines = wrap(`short words here ${"x".repeat(200)} end`, 400, 34, false, measure);
    for (const l of lines) expect(measure(l, 34, false)).toBeLessThanOrEqual(400);
    expect(lines.join("")).toContain("x".repeat(20));
    expect(lines.at(-1)).toContain("end");
  });

  it("pages a long post, marks later pages as continued, and stops at ten", () => {
    const para = "word ".repeat(120).trim();
    const body = Array.from({ length: 12 }, () => para).join("\n\n");
    const { pages, truncated } = paginate("A title", body, measure, () => 1.5);
    expect(pages.length).toBeGreaterThan(1);
    expect(truncated).toBe(false);
    expect(pages[1]?.lines[0]).toMatchObject({ text: "A title (continued)", muted: true });
    const long = paginate("T", Array.from({ length: 200 }, () => para).join("\n\n"), measure, () => 1.5);
    expect(long.pages).toHaveLength(PAGE.maxPages);
    expect(long.truncated).toBe(true);
  });
});
