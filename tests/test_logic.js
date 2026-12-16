// Node unit tests for the pure logic in javascript/tagcomplete-jp.js
// Run: node tests/test_logic.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
    tacjpParseTSV, tacjpSearch, tacjpCurrentToken, tacjpInsert, tacjpFormatTag,
    tacjpFormatCount, tacjpPopupTop, tacjpMoveSelection,
    tacjpParseUsage, tacjpRecordUsage, tacjpPruneUsage, tacjpUsageBoost,
    TACJP_FREQUENT_MIN,
} = require("../javascript/tagcomplete-jp.js");

const SAMPLE = [
    "smile\t0\t500000\t笑い・笑顔・えがお\tsmiling",
    "cat_ears\t0\t300000\t猫耳・ねこみみ\tnekomimi",
    "hairband\t0\t400000\tカチューシャ・猫耳カチューシャ\t",
    "school_uniform\t0\t200000\t学校制服・制服\tseifuku",
    "blue_eyes\t0\t600000\t青い目・青目\t",
    "hatsune_miku\t4\t150000\t初音ミク\tmiku",
    "hatsune_miku_(vocaloid)\t4\t100000\t初音ミク\t",
    "long_hair\t0\t900000\tロングヘアー・長髪\t",
    "cat_girl\t0\t100000\t猫娘\t",
].join("\n");
const rows = tacjpParseTSV(SAMPLE);
assert.strictEqual(rows.length, 9);

// Japanese search
assert.strictEqual(tacjpSearch(rows, "笑顔")[0].tag, "smile");
assert.strictEqual(tacjpSearch(rows, "ねこみみ")[0].tag, "cat_ears");
assert.strictEqual(tacjpSearch(rows, "制服")[0].tag, "school_uniform");
assert.strictEqual(tacjpSearch(rows, "青目")[0].tag, "blue_eyes");
assert.strictEqual(tacjpSearch(rows, "初音ミク")[0].tag, "hatsune_miku");
// 猫耳: exact term on cat_ears beats substring on hairband despite count
assert.strictEqual(tacjpSearch(rows, "猫耳")[0].tag, "cat_ears");

// English search: prefix, alias, substring, spaces -> underscores
assert.strictEqual(tacjpSearch(rows, "smi")[0].tag, "smile");
assert.strictEqual(tacjpSearch(rows, "nekomimi")[0].tag, "cat_ears");
assert.strictEqual(tacjpSearch(rows, "ears")[0].tag, "cat_ears");
assert.strictEqual(tacjpSearch(rows, "long hair")[0].tag, "long_hair");
assert.strictEqual(tacjpSearch(rows, "miku")[0].tag, "hatsune_miku");
// re-editing an inserted (spaced + escaped) tag still finds it
assert.strictEqual(
    tacjpSearch(rows, "hatsune miku \\(vocaloid\\)")[0].tag,
    "hatsune_miku_(vocaloid)");
// English partial (anywhere) match, staged by match quality:
// prefix > word-boundary (after _) > plain substring, at equal counts
const partial = tacjpParseTSV([
    "female_pubic_hair\t0\t100000\t\t",
    "mature_female\t0\t100000\t\t",
    "xfemalex\t0\t100000\t\t",
    "dark-skinned_female\t0\t100000\t\t",
].join("\n"));
const femaleHits = tacjpSearch(partial, "female", 20).map((x) => x.tag);
assert.ok(femaleHits.includes("female_pubic_hair"));
assert.ok(femaleHits.includes("mature_female"));
assert.strictEqual(femaleHits[0], "female_pubic_hair"); // prefix on top
assert.ok(femaleHits.indexOf("mature_female")
    < femaleHits.indexOf("xfemalex")); // boundary above substring
assert.ok(femaleHits.includes("dark-skinned_female")); // hyphen boundary
// a popular word-boundary match surfaces over obscure prefix matches,
// and a frequently used one climbs further with the usage boost
const buried = tacjpParseTSV([
    "female_obscure_a\t0\t100\t\t",
    "female_obscure_b\t0\t100\t\t",
    "mature_female\t0\t52648\t\t",
].join("\n"));
assert.strictEqual(tacjpSearch(buried, "female")[0].tag, "mature_female");
assert.strictEqual(
    tacjpSearch(buried, "female", 20, { female_obscure_a: 99 })[0].tag,
    "female_obscure_a");
assert.deepStrictEqual(tacjpSearch(rows, "zzzz"), []);
assert.deepStrictEqual(tacjpSearch(rows, "  "), []);

// Token detection
assert.deepStrictEqual(
    tacjpCurrentToken("1girl, smi", 10), { start: 7, end: 10, text: "smi" });
assert.deepStrictEqual(
    tacjpCurrentToken("(smi", 4), { start: 1, end: 4, text: "smi" });
assert.strictEqual(tacjpCurrentToken("1girl, ", 7), null);
assert.strictEqual(tacjpCurrentToken("<lora:foo", 9), null);
assert.strictEqual(tacjpCurrentToken("(smile:1.2", 10), null);
assert.deepStrictEqual(
    tacjpCurrentToken("笑顔", 2), { start: 0, end: 2, text: "笑顔" });
// escaped parens of an inserted tag are part of the token, not closers
assert.deepStrictEqual(
    tacjpCurrentToken("hatsune miku \\(vocaloid\\), smi", 25),
    { start: 0, end: 25, text: "hatsune miku \\(vocaloid\\)" });

// Insertion
let r = tacjpInsert("1girl, smi", { start: 7, end: 10 }, "smile", false);
assert.strictEqual(r.text, "1girl, smile, ");
assert.strictEqual(r.cursor, 14);
r = tacjpInsert("smi, 1girl", { start: 0, end: 3 }, "smile", false);
assert.strictEqual(r.text, "smile, 1girl");
r = tacjpInsert("(smi:1.2)", { start: 1, end: 4 }, "smile", false);
assert.strictEqual(r.text, "(smile:1.2)");
r = tacjpInsert("long h", { start: 0, end: 6 }, "long_hair", true);
assert.strictEqual(r.text, "long hair, ");
r = tacjpInsert("miku", { start: 0, end: 4 }, "hatsune_miku_(vocaloid)", true);
assert.strictEqual(r.text, "hatsune miku \\(vocaloid\\), ");

// Regression: selecting a candidate must not delete the following tag.
// Token end must not scan past whitespace into the next tag (happens
// when a new tag is typed in front of an existing one, so there is no
// comma between the typed token and the following tag).
function insertAt(text, cursor, tag) {
    const tok = tacjpCurrentToken(text, cursor);
    assert.ok(tok, `token at ${cursor} in ${JSON.stringify(text)}`);
    return tacjpInsert(text, tok, tag, true).text;
}
assert.strictEqual(insertAt("smi, cat ears", 3, "smile"), "smile, cat ears");
assert.strictEqual(
    insertAt("smile, smi, cat ears", 10, "smile"), "smile, smile, cat ears");
assert.strictEqual(
    insertAt("(smi:1.2), cat ears", 4, "smile"), "(smile:1.2), cat ears");
assert.strictEqual(insertAt("smi cat ears", 3, "smile"), "smile, cat ears");
assert.strictEqual(
    insertAt("smi cat ears, 1girl", 3, "smile"), "smile, cat ears, 1girl");
assert.strictEqual(
    insertAt("elf, smi dirndl, white background", 8, "smile"),
    "elf, smile, dirndl, white background");
assert.strictEqual(insertAt("笑顔, cat ears", 2, "smile"), "smile, cat ears");
assert.strictEqual(insertAt("笑顔 cat ears", 2, "smile"), "smile, cat ears");
assert.strictEqual(insertAt("smi,cat ears", 3, "smile"), "smile,cat ears");
assert.strictEqual(insertAt("smi\ncat ears", 3, "smile"), "smile\ncat ears");
assert.strictEqual(
    insertAt("smi, hatsune miku \\(vocaloid\\)", 3, "smile"),
    "smile, hatsune miku \\(vocaloid\\)");
assert.strictEqual(
    insertAt("smi hatsune miku \\(vocaloid\\)", 3, "smile"),
    "smile, hatsune miku \\(vocaloid\\)");
// caret in the middle of the typed token: only the token is replaced
assert.strictEqual(insertAt("smi, cat ears", 2, "smile"), "smile, cat ears");
assert.strictEqual(insertAt("smi cat ears", 2, "smile"), "smile, cat ears");
// re-editing a multi-word escaped tag still replaces the whole tag
assert.strictEqual(
    insertAt("hatsune miku \\(vocaloid\\), smi", 12, "hatsune_miku_(vocaloid)"),
    "hatsune miku \\(vocaloid\\), smi");

// Insertion formatting: underscores -> spaces, syntax chars escaped,
// emoticon/number underscores kept
assert.strictEqual(tacjpFormatTag("cat_ears", true), "cat ears");
assert.strictEqual(tacjpFormatTag("cat_ears", false), "cat_ears");
assert.strictEqual(
    tacjpFormatTag("hatsune_miku_(vocaloid)", true),
    "hatsune miku \\(vocaloid\\)");
assert.strictEqual(
    tacjpFormatTag("hatsune_miku_(vocaloid)", false),
    "hatsune_miku_\\(vocaloid\\)");
assert.strictEqual(
    tacjpFormatTag("under_night_in-birth_exe:late[st]", true),
    "under night in-birth exe:late\\[st\\]");
assert.strictEqual(tacjpFormatTag("^_^", true), "^_^");
assert.strictEqual(tacjpFormatTag(">_<", true), ">_<");
assert.strictEqual(tacjpFormatTag("0_0", true), "0_0");
assert.strictEqual(tacjpFormatTag("2026_01_03", true), "2026_01_03");
assert.strictEqual(tacjpFormatTag("\\(^o^)/", true), "\\\\\\(^o^\\)/");

// Popup placement: below when it fits, flipped above near the bottom,
// roomier side when neither fits
assert.strictEqual(tacjpPopupTop(100, 120, 520, 0, 900), 124);
assert.strictEqual(tacjpPopupTop(700, 720, 520, 0, 900), 176);
assert.strictEqual(tacjpPopupTop(300, 320, 520, 0, 700), 324);
assert.strictEqual(tacjpPopupTop(400, 420, 520, 0, 700), 0);

// Selection: popup opens with nothing selected (-1); first ArrowDown
// selects index 0; ArrowUp with no selection does nothing; up from
// the first candidate returns to no selection; down past the last
// wraps to the first. Tab/Enter confirm only when selection >= 0
// (enforced in the keydown handler), so with -1 they keep their
// normal behavior instead of confirming a candidate.
assert.strictEqual(tacjpMoveSelection(-1, 1, 20), 0);
assert.strictEqual(tacjpMoveSelection(0, 1, 20), 1);
assert.strictEqual(tacjpMoveSelection(19, 1, 20), 0);
assert.strictEqual(tacjpMoveSelection(-1, -1, 20), -1);
assert.strictEqual(tacjpMoveSelection(0, -1, 20), -1);
assert.strictEqual(tacjpMoveSelection(5, -1, 20), 4);
assert.strictEqual(tacjpMoveSelection(-1, 1, 0), -1);

// Usage history: parse/record/prune, boost curve, ranking effect
assert.deepStrictEqual(tacjpParseUsage(null), {});
assert.deepStrictEqual(tacjpParseUsage("not json"), {});
assert.deepStrictEqual(tacjpParseUsage("[1,2]"), {});
assert.deepStrictEqual(
    tacjpParseUsage('{"smile":3,"cat_ears":"2","bad":0,"neg":-1}'),
    { smile: 3, cat_ears: 2 });
const usage = {};
assert.strictEqual(tacjpRecordUsage(usage, "smile"), 1);
assert.strictEqual(tacjpRecordUsage(usage, "smile"), 2);
assert.strictEqual(usage.smile, 2);
const many = { a: 1, b: 5, c: 3, d: 2 };
tacjpPruneUsage(many, 2);
assert.deepStrictEqual(many, { b: 5, c: 3 });
// boost: logarithmic, capped below two match tiers
assert.strictEqual(tacjpUsageBoost(0), 0);
assert.ok(tacjpUsageBoost(1) > 0 && tacjpUsageBoost(1) < 2);
assert.ok(tacjpUsageBoost(9) > tacjpUsageBoost(1));
assert.strictEqual(tacjpUsageBoost(100000), 12);
assert.ok(TACJP_FREQUENT_MIN >= 2);
// same match tier: well-used tag climbs above higher post count
assert.strictEqual(tacjpSearch(rows, "cat")[0].tag, "cat_ears");
assert.strictEqual(
    tacjpSearch(rows, "cat", 20, { cat_girl: 50 })[0].tag, "cat_girl");
// Japanese search too: 制服 exact-term school_uniform stays, but a
// heavily used substring match can climb within reach
assert.strictEqual(
    tacjpSearch(rows, "猫", 20, { cat_girl: 99 })[0].tag, "cat_girl");
// exact match still beats a heavily used weaker match
assert.strictEqual(
    tacjpSearch(rows, "smile", 20, { cat_ears: 9999 })[0].tag, "smile");
// usage count is attached to results for the ✨ mark; rows untouched
const withUsage = tacjpSearch(rows, "cat", 20, { cat_girl: 7 });
assert.strictEqual(withUsage[0].usage, 7);
assert.strictEqual(rows.find((x) => x.tag === "cat_girl").usage, undefined);
assert.strictEqual(tacjpSearch(rows, "cat")[0].usage, 0);

// Count formatting
assert.strictEqual(tacjpFormatCount(999), "999");
assert.strictEqual(tacjpFormatCount(12345), "12.3k");
assert.strictEqual(tacjpFormatCount(1234567), "1.2M");

// Real dataset, if present: sample queries + search timing
const dataPath = path.join(__dirname, "..", "data", "tags.tsv");
if (fs.existsSync(dataPath)) {
    const real = tacjpParseTSV(fs.readFileSync(dataPath, "utf8"));
    console.log(`dataset: ${real.length} rows, ` +
        `${real.filter((x) => x.jp).length} with Japanese names`);
    const expect = {
        "笑顔": "smile", "猫耳": "cat_ears", "制服": "school_uniform",
        "青目": "blue_eyes", "初音ミク": "hatsune_miku",
        "smi": "smile", "cat ears": "cat_ears",
    };
    for (const [q, tag] of Object.entries(expect)) {
        const top = tacjpSearch(real, q, 5).map((x) => x.tag);
        console.log(`  ${q} -> ${top.join(", ")}`);
        assert.ok(top.includes(tag), `${q} should include ${tag}, got ${top}`);
    }
    // anywhere match on real data: both the prefix match and the
    // popular word-boundary match appear in the top 20 for "female"
    const femaleReal = tacjpSearch(real, "female", 20).map((x) => x.tag);
    console.log(`  female -> ${femaleReal.join(", ")}`);
    assert.ok(femaleReal.includes("female_pubic_hair"));
    assert.ok(femaleReal.includes("mature_female"));
    assert.ok(femaleReal.indexOf("female_pubic_hair")
        < femaleReal.indexOf("mature_female"));
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) tacjpSearch(real, "猫", 20);
    console.log(`search timing: ${((Date.now() - t0) / 20).toFixed(1)}ms/query`);
    const t1 = Date.now();
    for (let i = 0; i < 20; i++) tacjpSearch(real, "female", 20, { mature_female: 10 });
    console.log(`search timing (en partial+usage): ${((Date.now() - t1) / 20).toFixed(1)}ms/query`);
}

console.log("all tests passed");
