// sd-webui-tagcomplete-jp: standalone Danbooru tag autocomplete with
// Japanese + English search. Clean-room implementation (no code copied
// from a1111-sd-webui-tagcomplete, which is MIT-licensed; see README).
//
// Data: data/tags.tsv served by scripts/tagcomplete_jp.py at
// "tagcomplete-jp/tags.tsv". Columns: tag \t category \t post_count \t
// japanese names (・-joined) \t aliases (comma-joined).
"use strict";

/* ---------------- pure logic (unit-tested in Node) ---------------- */

const TACJP_CATEGORY = {
    0: { name: "general", color: "#4a9eda" },
    1: { name: "artist", color: "#e06666" },
    3: { name: "copyright", color: "#b07fd4" },
    4: { name: "character", color: "#6fbf73" },
    5: { name: "meta", color: "#e0a458" },
};

function tacjpParseTSV(text) {
    const rows = [];
    for (const line of text.split("\n")) {
        if (!line) continue;
        const f = line.split("\t");
        if (f.length < 3) continue;
        const tag = f[0];
        const jp = f[3] || "";
        const aliases = f[4] || "";
        const count = parseInt(f[2], 10) || 0;
        rows.push({
            tag,
            category: parseInt(f[1], 10) || 0,
            count,
            // popularity term for English ranking, precomputed once
            pop: 5 * Math.log10(1 + count),
            jp,
            aliases,
            // single haystack for one includes() per row per keystroke
            hay: tag + "\n" + aliases + "\n" + jp,
        });
    }
    return rows;
}

function tacjpIsJapanese(s) {
    return /[\u3040-\u30ff\u3400-\u9fff]/.test(s);
}

// Score a row against a normalized query; -1 = no match.
// Higher is better. A Japanese exact term beats everything for
// Japanese queries (unchanged tiers, no popularity term).
//
// English search matches anywhere in the tag (like the original
// tagcomplete), staged by match quality: exact > prefix > alias
// exact > word-boundary (after _ / - / (), e.g. "female" in
// "mature_female") > alias prefix > substring > alias substring.
// The tier gaps are deliberately small and tacjpSearch adds a
// popularity term (5*log10(post count), precomputed as row.pop)
// plus the usage boost, so a very popular word-boundary match such
// as mature_female still surfaces for "female" instead of being
// buried under every female_* prefix match, while prefix matches
// generally stay above partial matches of similar popularity.
function tacjpScore(row, q, qJa) {
    if (qJa) {
        if (!row.jp.includes(q)) return -1;
        const terms = row.jp.split("・");
        if (terms[0] === q) return 100;
        if (terms.includes(q)) return 90;
        if (terms.some((t) => t.startsWith(q))) return 80;
        return 50;
    }
    if (row.tag === q) return 100;
    if (row.tag.startsWith(q)) return 34;
    const aliases = row.aliases ? row.aliases.split(",") : null;
    if (aliases && aliases.includes(q)) return 30;
    // word-boundary substring in tag, e.g. "ears" in "cat_ears",
    // "female" in "mature_female" / "dark-skinned_female"
    if (row.tag.includes("_" + q) || row.tag.includes("-" + q)
            || row.tag.includes("(" + q)) return 28;
    if (aliases && aliases.some((a) => a.startsWith(q))) return 24;
    if (row.tag.includes(q)) return 18;
    if (row.aliases && row.aliases.includes(q)) return 12;
    return -1;
}

// Usage history (how often each tag was picked from the candidates),
// kept in the browser's localStorage. Frequently used tags get a
// small ranking boost and a ✨ mark, like a1111-sd-webui-tagcomplete.
const TACJP_USAGE_KEY = "tacjp-usage-v1";
const TACJP_FREQUENT_MIN = 3; // uses before the ✨ mark appears
const TACJP_USAGE_MAX_ENTRIES = 2000;

function tacjpParseUsage(text) {
    try {
        const obj = JSON.parse(text || "{}");
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
        const usage = {};
        for (const [tag, n] of Object.entries(obj)) {
            const count = parseInt(n, 10);
            if (count > 0) usage[tag] = count;
        }
        return usage;
    } catch (e) {
        return {};
    }
}

function tacjpRecordUsage(usage, tag) {
    usage[tag] = (usage[tag] || 0) + 1;
    return usage[tag];
}

// Keep only the most-used entries so localStorage cannot grow forever.
function tacjpPruneUsage(usage, maxEntries) {
    const limit = maxEntries || TACJP_USAGE_MAX_ENTRIES;
    const tags = Object.keys(usage);
    if (tags.length <= limit) return usage;
    tags.sort((a, b) => usage[b] - usage[a]);
    for (const tag of tags.slice(limit)) delete usage[tag];
    return usage;
}

// Ranking boost from usage count. Logarithmic and capped, so a
// well-used tag climbs above same-tier and somewhat better-tier
// matches (English tiers are a few points apart; see tacjpScore)
// without letting a weak substring match beat an exact match:
// 1 use = +1.5, 9 uses = +5, 99 uses = +10, cap +12.
function tacjpUsageBoost(usageCount) {
    if (!usageCount || usageCount <= 0) return 0;
    return Math.min(12, 5 * Math.log10(1 + usageCount));
}

function tacjpSearch(rows, query, limit, usage) {
    const raw = query.trim();
    if (!raw) return [];
    const qJa = tacjpIsJapanese(raw);
    // strip escape backslashes so re-editing an inserted tag like
    // "hatsune miku \(vocaloid\)" still matches the raw tag name
    const q = qJa ? raw
        : raw.toLowerCase().replace(/\\/g, "").replace(/\s+/g, "_");
    const matches = [];
    for (const row of rows) {
        // cheap pre-filter before scoring
        if (!row.hay.includes(q)) continue;
        const score = tacjpScore(row, q, qJa);
        if (score < 0) continue;
        // usage lookup only for actual matches, to keep search fast.
        // Popularity term is English-only; Japanese ranking is as before.
        const used = usage ? (usage[row.tag] || 0) : 0;
        matches.push({
            row,
            score: score + (qJa ? 0 : row.pop) + tacjpUsageBoost(used),
            used,
        });
    }
    matches.sort((a, b) => b.score - a.score
        || b.used - a.used
        || b.row.count - a.row.count);
    return matches.slice(0, limit || 20)
        .map((m) => Object.assign({}, m.row, { usage: m.used }));
}

// Find the tag token being typed at the cursor. Returns
// {start, end, text} (range to replace) or null when completion should
// not trigger (inside <lora:...>, weight value, empty token, ...).
function tacjpCurrentToken(text, cursor) {
    const before = text.slice(0, cursor);
    // token starts after the last comma or newline
    let start = Math.max(before.lastIndexOf(","), before.lastIndexOf("\n")) + 1;
    // skip leading spaces and opening brackets of (tag:1.2) / [tag]
    while (start < cursor && /[\s(\[]/.test(text[start])) start++;
    const token = before.slice(start);
    if (!token || token.trim() !== token) return null;
    if (/[<>:|]/.test(token)) return null; // <lora:...>, weights, BREAK etc.
    // End of token: up to the next comma/newline/closing bracket/colon
    // or whitespace, skipping escaped characters \( \) etc. of an
    // inserted tag. Stopping at whitespace matters when a new tag is
    // typed in front of an existing one without a comma between them
    // ("elf, smi dirndl"): scanning past the space would swallow the
    // following tag into the replaced range and delete it.
    let end = cursor;
    while (end < text.length && !/[,\n)\]: \t]/.test(text[end])) {
        end += text[end] === "\\" ? 2 : 1;
    }
    if (end > text.length) end = text.length;
    // Exception: re-editing a multi-word inserted tag whose remainder
    // contains escapes ("hatsune miku| \(vocaloid\)") — the escaped
    // part belongs to the same tag, so extend to the segment end.
    // Only when the part before the cursor is already multi-word, so
    // a following escaped tag is never swallowed.
    if (token.includes(" ") || token.includes("\\")) {
        let segEnd = end;
        while (segEnd < text.length && !/[,\n)\]:]/.test(text[segEnd])) {
            segEnd += text[segEnd] === "\\" ? 2 : 1;
        }
        if (segEnd > text.length) segEnd = text.length;
        if (text.slice(end, segEnd).includes("\\")) {
            end = segEnd;
            while (end > cursor && text[end - 1] === " ") end--;
        }
    }
    return { start, end, text: token };
}

// Format a raw tag name for insertion into the prompt.
// Prompt-syntax characters are escaped so literal parentheses etc. in
// character/copyright tags survive: hatsune_miku_(vocaloid) ->
// hatsune miku \(vocaloid\). Word-joining underscores become spaces
// when replaceUnderscore is on; underscores that are part of emoticons
// (^_^, >_<, 0_0) or numbers (2026_01_03) are kept, since only an
// underscore next to a letter, before "(" or after ")" joins words.
function tacjpFormatTag(tag, replaceUnderscore) {
    let out = "";
    for (let i = 0; i < tag.length; i++) {
        const ch = tag[i];
        if (ch === "_" && replaceUnderscore) {
            const prev = tag[i - 1] || "";
            const next = tag[i + 1] || "";
            if (/[a-z]/i.test(prev) || /[a-z]/i.test(next)
                    || next === "(" || prev === ")") {
                out += " ";
                continue;
            }
        }
        if ("\\()[]{}".includes(ch)) out += "\\";
        out += ch;
    }
    return out;
}

// Build the replacement for inserting `tag` over token range.
// Returns {text, cursor} for the whole textarea value.
function tacjpInsert(text, token, tag, replaceUnderscore) {
    const inserted = tacjpFormatTag(tag, replaceUnderscore);
    const after = text.slice(token.end);
    let suffix = "";
    if (after.trim() === "") {
        suffix = ", ";
    } else if (/^\s*[,)\]:\n]/.test(after)) {
        suffix = "";
    } else if (/^[ \t]/.test(after)) {
        suffix = ","; // following tag already has its leading space
    } else {
        suffix = ", ";
    }
    const newText = text.slice(0, token.start) + inserted + suffix + after;
    return { text: newText, cursor: token.start + inserted.length + suffix.length };
}

// Vertical popup position (page coordinates): below the caret line if
// it fits, flipped above when there is not enough room below, and on
// whichever side has more space when neither side fits fully.
function tacjpPopupTop(caretTop, caretBottom, popupHeight, viewTop, viewBottom) {
    const below = caretBottom + 4;
    if (below + popupHeight <= viewBottom) return below;
    const above = caretTop - popupHeight - 4;
    if (above >= viewTop) return above;
    return (viewBottom - below >= caretTop - viewTop)
        ? below : Math.max(viewTop, above);
}

// Candidate selection movement. -1 means "nothing selected" (the
// state right after the popup opens): ArrowDown selects the first
// candidate, ArrowUp does nothing. Moving down past the last
// candidate wraps to the first; moving up from the first returns to
// no selection. Tab/Enter only confirm when selection >= 0, so with
// no selection they keep their normal textarea behavior.
function tacjpMoveSelection(selected, delta, count) {
    if (count <= 0) return -1;
    if (delta > 0) return selected < 0 ? 0 : (selected + 1) % count;
    return selected <= 0 ? -1 : selected - 1;
}

function tacjpFormatCount(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
    return String(n);
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = {
        tacjpParseTSV, tacjpSearch, tacjpScore, tacjpCurrentToken,
        tacjpInsert, tacjpFormatTag, tacjpFormatCount, tacjpIsJapanese,
        tacjpPopupTop, tacjpMoveSelection,
        tacjpParseUsage, tacjpRecordUsage, tacjpPruneUsage, tacjpUsageBoost,
        TACJP_CATEGORY, TACJP_USAGE_KEY, TACJP_FREQUENT_MIN,
    };
}

/* ---------------- browser UI ---------------- */

if (typeof window !== "undefined" && typeof document !== "undefined") {
    const state = {
        rows: null,
        loading: null,
        popup: null,
        textarea: null,
        token: null,
        candidates: [],
        selected: -1, // -1 = nothing selected when the popup opens
        composing: false,
        debounce: null,
    };

    function settings() {
        const o = (typeof opts !== "undefined" && opts) || {};
        return {
            enabled: o["tacjp_enabled"] !== false,
            // default ON; only an explicit false in settings disables it
            replaceUnderscore: o["tacjp_replace_underscore"] !== false,
            maxCandidates: parseInt(o["tacjp_max_candidates"], 10) || 20,
            minChars: parseInt(o["tacjp_min_chars"], 10) || 1,
            // default ON; only an explicit false in settings disables it
            usageBoost: o["tacjp_usage_boost"] !== false,
        };
    }

    // Usage history lives in localStorage only (per browser); nothing
    // is written on the server. Reset with:
    //   localStorage.removeItem("tacjp-usage-v1")
    let usageCache = null;
    function loadUsage() {
        if (usageCache) return usageCache;
        try {
            usageCache = tacjpParseUsage(
                window.localStorage.getItem(TACJP_USAGE_KEY));
        } catch (e) {
            usageCache = {}; // storage unavailable (private mode etc.)
        }
        return usageCache;
    }

    function recordUsage(tag) {
        const usage = loadUsage();
        tacjpRecordUsage(usage, tag);
        tacjpPruneUsage(usage);
        try {
            window.localStorage.setItem(
                TACJP_USAGE_KEY, JSON.stringify(usage));
        } catch (e) {
            // quota/private mode: keep the in-memory counts only
        }
    }

    function loadData() {
        if (state.rows) return Promise.resolve(state.rows);
        if (!state.loading) {
            state.loading = fetch("tagcomplete-jp/tags.tsv")
                .then((r) => {
                    if (!r.ok) throw new Error("HTTP " + r.status);
                    return r.text();
                })
                .then((text) => {
                    state.rows = tacjpParseTSV(text);
                    console.log(`[tagcomplete-jp] loaded ${state.rows.length} tags`);
                    return state.rows;
                })
                .catch((e) => {
                    console.error("[tagcomplete-jp] failed to load tag data", e);
                    state.loading = null;
                    return [];
                });
        }
        return state.loading;
    }

    function ensurePopup() {
        if (state.popup) return state.popup;
        const el = document.createElement("div");
        el.id = "tacjp-popup";
        el.style.cssText = [
            "position:absolute", "z-index:10000", "display:none",
            // 20 rows visible: row = 13px*1.5 line-height + 6px padding
            // = 25.5px, x20 = 510px, + 8px popup padding + 2px border.
            "min-width:280px", "max-width:520px",
            "max-height:min(520px,75vh)", "box-sizing:border-box",
            "overflow-y:auto", "border-radius:6px", "padding:4px",
            "background:var(--background-fill-primary,#1f2937)",
            "border:1px solid var(--border-color-primary,#4b5563)",
            "box-shadow:0 8px 24px rgba(0,0,0,.45)",
            "font-size:13px", "line-height:1.5",
        ].join(";");
        document.body.appendChild(el);
        state.popup = el;
        return el;
    }

    // Caret coordinates via a mirror div (standard technique).
    function caretPosition(textarea) {
        const rect = textarea.getBoundingClientRect();
        const style = getComputedStyle(textarea);
        const mirror = document.createElement("div");
        const props = ["fontFamily", "fontSize", "fontWeight", "lineHeight",
            "letterSpacing", "paddingTop", "paddingRight", "paddingBottom",
            "paddingLeft", "borderTopWidth", "borderLeftWidth", "boxSizing"];
        for (const p of props) mirror.style[p] = style[p];
        mirror.style.cssText += ";position:absolute;visibility:hidden;white-space:pre-wrap;word-wrap:break-word;overflow:hidden;";
        mirror.style.width = rect.width + "px";
        mirror.textContent = textarea.value.slice(0, textarea.selectionStart);
        const marker = document.createElement("span");
        marker.textContent = "\u200b";
        mirror.appendChild(marker);
        document.body.appendChild(mirror);
        const x = rect.left + window.scrollX + marker.offsetLeft - textarea.scrollLeft;
        const y = rect.top + window.scrollY + marker.offsetTop - textarea.scrollTop;
        const lineHeight = parseFloat(style.lineHeight) || 18;
        document.body.removeChild(mirror);
        return { x, y: y + lineHeight, top: y };
    }

    function hidePopup() {
        if (state.popup) state.popup.style.display = "none";
        state.candidates = [];
        state.selected = -1;
        state.token = null;
    }

    function renderPopup() {
        const popup = ensurePopup();
        const cfg = settings();
        popup.innerHTML = "";
        state.candidates.forEach((row, i) => {
            const cat = TACJP_CATEGORY[row.category] || TACJP_CATEGORY[0];
            const item = document.createElement("div");
            item.style.cssText = [
                "display:flex", "gap:8px", "align-items:baseline",
                "padding:3px 8px", "border-radius:4px", "cursor:pointer",
                "white-space:nowrap", "overflow:hidden",
                i === state.selected
                    ? "background:var(--background-fill-secondary,#374151)"
                    : "",
            ].join(";");
            if (row.usage >= TACJP_FREQUENT_MIN) {
                const markEl = document.createElement("span");
                markEl.textContent = "✨";
                markEl.title = `よく使うタグ（${row.usage}回使用）`;
                markEl.style.cssText = "flex:none;";
                item.appendChild(markEl);
            }
            const tagEl = document.createElement("span");
            // preview as inserted (spaces), but without escape backslashes
            tagEl.textContent = tacjpFormatTag(row.tag, cfg.replaceUnderscore)
                .replace(/\\(.)/g, "$1");
            tagEl.style.cssText = `color:${cat.color};font-weight:600;flex:none;`;
            item.appendChild(tagEl);
            if (row.jp) {
                const jpEl = document.createElement("span");
                jpEl.textContent = row.jp.split("・").slice(0, 3).join("・");
                jpEl.style.cssText = "color:var(--body-text-color);font-weight:500;overflow:hidden;text-overflow:ellipsis;margin-left:12px;";
                item.appendChild(jpEl);
            }
            const countEl = document.createElement("span");
            countEl.textContent = tacjpFormatCount(row.count);
            countEl.style.cssText = "margin-left:auto;opacity:.55;flex:none;font-size:11px;";
            item.appendChild(countEl);
            item.addEventListener("mousedown", (e) => {
                e.preventDefault(); // keep textarea focus
                accept(i);
            });
            item.addEventListener("mouseenter", () => {
                state.selected = i;
                renderPopup();
            });
            popup.appendChild(item);
        });
        const pos = caretPosition(state.textarea);
        popup.style.visibility = "hidden";
        popup.style.display = "block";
        const maxLeft = window.scrollX + window.innerWidth
            - popup.offsetWidth - 8;
        popup.style.left = Math.max(window.scrollX + 4,
            Math.min(pos.x, maxLeft)) + "px";
        popup.style.top = tacjpPopupTop(
            pos.top, pos.y, popup.offsetHeight,
            window.scrollY, window.scrollY + window.innerHeight) + "px";
        popup.style.visibility = "visible";
        const selectedEl = popup.children[state.selected];
        if (selectedEl) selectedEl.scrollIntoView({ block: "nearest" });
    }

    function accept(index) {
        const row = state.candidates[index];
        const textarea = state.textarea;
        if (!row || !textarea || !state.token) return;
        const result = tacjpInsert(
            textarea.value, state.token, row.tag, settings().replaceUnderscore);
        textarea.value = result.text;
        textarea.selectionStart = textarea.selectionEnd = result.cursor;
        if (settings().usageBoost) recordUsage(row.tag);
        hidePopup();
        textarea.focus();
        // let Gradio/other extensions notice the change
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function update(textarea) {
        const cfg = settings();
        if (!cfg.enabled || state.composing) return hidePopup();
        const token = tacjpCurrentToken(textarea.value, textarea.selectionStart);
        if (!token || token.text.length < cfg.minChars) return hidePopup();
        loadData().then((rows) => {
            // textarea may have changed while data was loading
            if (document.activeElement !== textarea) return;
            const current = tacjpCurrentToken(textarea.value, textarea.selectionStart);
            if (!current || current.text !== token.text) return;
            const candidates = tacjpSearch(
                rows, token.text, cfg.maxCandidates,
                cfg.usageBoost ? loadUsage() : null);
            if (!candidates.length) return hidePopup();
            state.textarea = textarea;
            state.token = token;
            state.candidates = candidates;
            state.selected = -1; // reset to no selection on new query
            renderPopup();
        });
    }

    function scheduleUpdate(textarea) {
        clearTimeout(state.debounce);
        state.debounce = setTimeout(() => update(textarea), 30);
    }

    function attach(textarea) {
        if (textarea.dataset.tacjpAttached) return;
        textarea.dataset.tacjpAttached = "1";
        textarea.addEventListener("input", () => {
            if (!state.composing) scheduleUpdate(textarea);
        });
        textarea.addEventListener("compositionstart", () => {
            state.composing = true;
            hidePopup();
        });
        textarea.addEventListener("compositionend", () => {
            state.composing = false;
            scheduleUpdate(textarea);
        });
        textarea.addEventListener("keydown", (e) => {
            if (state.composing || e.isComposing || e.keyCode === 229) return;
            if (!state.candidates.length || state.textarea !== textarea) return;
            if (e.key === "ArrowDown") {
                e.preventDefault();
                state.selected = tacjpMoveSelection(
                    state.selected, 1, state.candidates.length);
                renderPopup();
            } else if (e.key === "ArrowUp") {
                if (state.selected < 0) return; // nothing to move from
                e.preventDefault();
                state.selected = tacjpMoveSelection(
                    state.selected, -1, state.candidates.length);
                renderPopup();
            } else if (e.key === "Tab" || e.key === "Enter") {
                // No selection: don't confirm, keep normal key behavior
                // (Enter = newline, Tab = focus move).
                if (state.selected < 0) return;
                e.preventDefault();
                accept(state.selected);
            } else if (e.key === "Escape") {
                e.preventDefault();
                hidePopup();
            }
        });
        textarea.addEventListener("blur", () => setTimeout(hidePopup, 150));
        textarea.addEventListener("click", () => scheduleUpdate(textarea));
    }

    function scan() {
        // txt2img/img2img prompt + negative prompt, plus any other
        // prompt-like textarea other extensions may add.
        const selectors = [
            "#txt2img_prompt textarea", "#txt2img_neg_prompt textarea",
            "#img2img_prompt textarea", "#img2img_neg_prompt textarea",
            "textarea[id*='prompt']",
        ];
        document.querySelectorAll(selectors.join(",")).forEach(attach);
    }

    if (typeof onUiLoaded === "function") {
        onUiLoaded(() => { scan(); loadData(); });
    }
    // Gradio re-renders tabs lazily; keep scanning for new textareas.
    let scanTimer = null;
    new MutationObserver(() => {
        clearTimeout(scanTimer);
        scanTimer = setTimeout(scan, 300);
    }).observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", scan);
}
