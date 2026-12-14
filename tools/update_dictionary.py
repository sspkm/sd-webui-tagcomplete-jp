#!/usr/bin/env python3
"""Build data/tags.tsv from the Danbooru API.

Sources (all public, read-only):
- /tags.json        tag name, category, post_count
- /wiki_pages.json  other_names -> Japanese names (the same data that
                    powers the Japanese autocomplete on danbooru.donmai.us)
- /tag_aliases.json active aliases (antecedent -> consequent)

Manual additions / exclusions live in overrides.json next to this script
so regeneration never loses them.

Output (TSV, sorted by tag name for stable diffs):
    tag \t category \t post_count \t japanese names (・-joined) \t aliases (comma-joined)

Only tags with post_count >= --min-post-count are included (default 25,
matching the smallest count in a1111-sd-webui-tagcomplete's bundled
danbooru.csv).

Standard library only. Requests are paced (default 0.5s apart, ~2 req/s,
well under Danbooru's limit) with backoff on 429/5xx.
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API_BASE = "https://danbooru.donmai.us"
USER_AGENT = (
    "sd-webui-tagcomplete-jp-updater/1.0 "
    "(+https://github.com/sspkm/sd-webui-tagcomplete-jp)"
)
PAGE_LIMIT = 1000  # Danbooru maximum

JP_RE = re.compile(r"[\u3040-\u30ff\u3400-\u9fff]")
HANGUL_RE = re.compile(r"[\uac00-\ud7a3]")
# '・' is the term separator in the output; terms containing sentence
# punctuation are descriptions, not names.
BAD_RE = re.compile(r"[。、！？!?\s・,\t]")

MAX_JP_TERMS = 7        # wiki/manual terms kept per tag
MAX_KANA_VARIANTS = 4
MAX_TERM_LEN = 24
MAX_ALIASES = 8


def kana_variants(term):
    """Hiragana<->katakana variants so either input form matches.

    Only for all-kana terms; converting mixed kanji+kana terms would
    produce nonsense like 笑イ.
    """
    if not re.fullmatch(r"[\u3040-\u30ff]+", term):
        return []
    hira = "".join(
        chr(ord(c) - 0x60) if "\u30a1" <= c <= "\u30f6" else c for c in term
    )
    kata = "".join(
        chr(ord(c) + 0x60) if "\u3041" <= c <= "\u3096" else c for c in term
    )
    return [v for v in (hira, kata) if v != term]


def clean_term(term):
    term = term.strip()
    if not term or len(term) > MAX_TERM_LEN:
        return None
    if BAD_RE.search(term) or HANGUL_RE.search(term):
        return None
    if not JP_RE.search(term):
        return None
    return term


class DanbooruClient:
    def __init__(self, delay=0.5, cache_dir=None):
        self.delay = delay
        self.cache_dir = cache_dir
        self.requests = 0
        if cache_dir:
            os.makedirs(cache_dir, exist_ok=True)

    def get_json(self, path, params):
        cache_path = None
        if self.cache_dir:
            key = re.sub(r"[^A-Za-z0-9]+", "_",
                         path + "?" + urllib.parse.urlencode(params))
            cache_path = os.path.join(self.cache_dir, key + ".json")
            if os.path.exists(cache_path):
                with open(cache_path, encoding="utf-8") as f:
                    return json.load(f)

        url = API_BASE + path + "?" + urllib.parse.urlencode(params)
        last_err = None
        for attempt in range(5):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(req, timeout=60) as resp:
                    data = json.load(resp)
                self.requests += 1
                break
            except urllib.error.HTTPError as e:
                last_err = e
                if e.code not in (429, 500, 502, 503, 504):
                    raise
                wait = min(60, 2 ** attempt * 2)
                print(f"  HTTP {e.code}, retrying in {wait}s: {url}", file=sys.stderr)
                time.sleep(wait)
            except urllib.error.URLError as e:
                last_err = e
                wait = min(60, 2 ** attempt * 2)
                print(f"  {e}, retrying in {wait}s: {url}", file=sys.stderr)
                time.sleep(wait)
        else:
            raise RuntimeError(f"giving up on {url}: {last_err}")

        if cache_path:
            with open(cache_path, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
        time.sleep(self.delay)
        return data

    def paginate(self, path, params, stop_when=None):
        """Yield (page, rows) until an empty/short page or stop_when."""
        page = 1
        while True:
            rows = self.get_json(path, {**params, "limit": PAGE_LIMIT, "page": page})
            if not rows:
                return
            yield page, rows
            if len(rows) < PAGE_LIMIT:
                return
            if stop_when and stop_when(rows):
                return
            page += 1


def fetch_tags(client, min_post_count):
    """name -> (category, post_count) for post_count >= min_post_count.

    /tags.json ordered by count descending, so we can stop as soon as a
    whole page falls below the threshold.
    """
    tags = {}
    for page, rows in client.paginate(
        "/tags.json",
        {"only": "name,category,post_count", "search[order]": "count"},
        stop_when=lambda rows: rows[-1]["post_count"] < min_post_count,
    ):
        for row in rows:
            if row["post_count"] >= min_post_count:
                tags[row["name"]] = (row["category"], row["post_count"])
        if page % 50 == 0:
            print(f"  tags: {page} pages, {len(tags)} tags >= {min_post_count} posts")
    return tags


def fetch_wiki_japanese_names(client):
    """tag -> [Japanese other_names in wiki order]"""
    names = {}
    for page, rows in client.paginate(
        "/wiki_pages.json", {"only": "title,other_names"}
    ):
        for row in rows:
            terms = []
            for raw in row.get("other_names") or []:
                term = clean_term(raw)
                if term and term not in terms:
                    terms.append(term)
            if terms:
                names[row["title"]] = terms
        if page % 50 == 0:
            print(f"  wiki: {page} pages, {len(names)} pages with Japanese names")
    return names


def fetch_aliases(client, tag_names):
    """consequent tag -> [antecedent aliases] (active aliases only)."""
    aliases = {}
    for page, rows in client.paginate(
        "/tag_aliases.json",
        {"only": "antecedent_name,consequent_name", "search[status]": "active"},
    ):
        for row in rows:
            antecedent = row["antecedent_name"]
            consequent = row["consequent_name"]
            if consequent not in tag_names or antecedent in tag_names:
                continue
            if re.search(r"[,\t\s]", antecedent):
                continue
            lst = aliases.setdefault(consequent, [])
            if antecedent not in lst and len(lst) < MAX_ALIASES:
                lst.append(antecedent)
        if page % 20 == 0:
            print(f"  aliases: {page} pages, {len(aliases)} tags with aliases")
    return aliases


def build_rows(tags, names, aliases, overrides):
    manual = overrides.get("manual", {})
    exclude = {tag: set(terms)
               for tag, terms in overrides.get("exclude", {}).items()}

    rows = []
    for tag in sorted(tags):
        category, count = tags[tag]
        terms = [t for t in names.get(tag, [])
                 if t not in exclude.get(tag, set())]
        # Manual terms go right after the primary wiki name so they are
        # visible in the candidate display without displacing it.
        for term in manual.get(tag, []):
            # Force-move to the front area even if the wiki lists it far
            # back, otherwise the MAX_JP_TERMS cap could drop it.
            if term in terms:
                terms.remove(term)
            terms.insert(1 if terms else 0, term)
        terms = terms[:MAX_JP_TERMS]
        extra = []
        for term in list(terms):
            for variant in kana_variants(term):
                if variant not in terms and variant not in extra:
                    extra.append(variant)
        terms = terms + extra[:MAX_KANA_VARIANTS]
        rows.append((
            tag,
            str(category),
            str(count),
            "・".join(terms),
            ",".join(aliases.get(tag, [])),
        ))
    return rows


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        default=os.path.join(here, "..", "data", "tags.tsv"),
    )
    parser.add_argument("--overrides", default=os.path.join(here, "overrides.json"))
    parser.add_argument("--min-post-count", type=int, default=25)
    parser.add_argument("--delay", type=float, default=0.5,
                        help="seconds between API requests (default 0.5)")
    parser.add_argument("--cache-dir", default=None,
                        help="cache raw API pages here (for local iteration)")
    args = parser.parse_args()

    with open(args.overrides, encoding="utf-8") as f:
        overrides = json.load(f)

    client = DanbooruClient(delay=args.delay, cache_dir=args.cache_dir)
    started = time.time()

    print(f"Fetching tags with post_count >= {args.min_post_count} ...")
    tags = fetch_tags(client, args.min_post_count)
    print(f"  {len(tags)} tags")

    print("Fetching wiki other_names ...")
    names = fetch_wiki_japanese_names(client)
    print(f"  {len(names)} wiki pages with Japanese names")

    print("Fetching tag aliases ...")
    aliases = fetch_aliases(client, set(tags))
    print(f"  {len(aliases)} tags with aliases")

    rows = build_rows(tags, names, aliases, overrides)
    with_jp = sum(1 for r in rows if r[3])

    output = os.path.normpath(args.output)
    os.makedirs(os.path.dirname(output), exist_ok=True)
    with open(output, "w", encoding="utf-8", newline="") as f:
        for row in rows:
            f.write("\t".join(row) + "\n")

    print(f"Wrote {len(rows)} rows ({with_jp} with Japanese names) to {output}")
    print(f"API requests: {client.requests}, elapsed: {time.time() - started:.0f}s")


if __name__ == "__main__":
    main()
