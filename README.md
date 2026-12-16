# sd-webui-tagcomplete-jp

Stable Diffusion WebUI（Forge / Forge Neo / AUTOMATIC1111）用の、**日本語でも英語でも検索できる Danbooru タグ補完拡張**です。
単体で動作し、a1111-sd-webui-tagcomplete は不要です。

プロンプト欄に日本語を入力すると対応する英語タグが候補に出ます。Danbooru 公式サイトの日本語補完と同じデータ（wiki の日本語名）を使っています。

| 入力 | 候補の例 |
|---|---|
| `笑顔` | `smile` |
| `猫耳` | `cat_ears` |
| `制服` | `school_uniform` |
| `青目` | `blue_eyes` |
| `初音ミク` | `hatsune_miku` |
| `smi` / `cat ears` | `smile` / `cat_ears` |

## 機能

- 日本語（部分一致）・英語（部分一致／別名）どちらでも候補表示。英語はタグのどこに含まれていてもマッチします（例: `female` で `female pubic hair` も `mature female` も候補に出ます）。並び順はマッチ品質（完全一致＞前方一致＞単語境界一致（`_` の後ろなど）＞その他の部分一致）を基本に、投稿数の人気度と使用頻度ブーストを加味して決まります
- 候補に英語タグ・日本語名・カテゴリ色（一般=青、絵師=赤、作品=紫、キャラ=緑、メタ=橙）・投稿数を表示
- 候補は一致度と投稿数順にソート。よく使うタグは上位に来やすくなります（下記）
- **使用頻度ブースト**: 候補からタグを挿入するたびに使用回数を記録し、よく使うタグほど候補の上位に表示されます。3回以上使ったタグには ✨ マークが付きます。履歴はブラウザの localStorage（キー `tacjp-usage-v1`）にのみ保存され、サーバー側には何も書き込みません。リセットしたい場合はブラウザの開発者ツール（F12）のコンソールで `localStorage.removeItem("tacjp-usage-v1")` を実行してください。Settings の「Boost frequently used tags」をオフにすると記録もブーストも止まります
- キーボード操作: ↑↓ で選択、Tab / Enter で挿入、Esc で閉じる。マウスクリックでも挿入
- IME 変換中は候補を出さず、変換確定後に検索（日本語入力を邪魔しません）
- txt2img / img2img のプロンプト・ネガティブプロンプト欄に対応
- 挿入時はカンマ区切りや `(tag:1.2)` のような強調構文を壊しません。タグ名中の括弧などは自動でエスケープします（例: `hatsune_miku_(vocaloid)` → `hatsune miku \(vocaloid\)`）
- 設定（Settings → Tag Autocomplete JP）: 有効/無効、アンダースコアをスペースに変換して挿入（デフォルトON。`^_^` のような顔文字の `_` は保持）、候補数、検索開始文字数、使用頻度ブースト（✨）のON/OFF

## インストール

1. WebUI の **Extensions → Install from URL** を開く
2. URL に `https://github.com/sspkm/sd-webui-tagcomplete-jp` を入力して Install
3. **Extensions → Installed** で **Apply and restart UI**（または WebUI 再起動）

前提拡張はありません。タグデータ（`data/tags.tsv`）はリポジトリに同梱されているので、インストール直後から使えます。

### a1111-sd-webui-tagcomplete を使っている場合

両方有効だと候補ポップアップが二重に出ます。Extensions タブで **a1111-sd-webui-tagcomplete を無効化**（チェックを外して Apply and restart UI）してください。起動時に検出したらコンソールにも警告を出します。

## 更新

- 拡張自体: Extensions → Installed → **Check for updates** → Apply and restart UI
- タグデータ: このリポジトリでは GitHub Actions が**毎週月曜**に Danbooru API から辞書を再生成してコミットします。拡張を更新すれば最新データになります

## データについて

`data/tags.tsv` は Danbooru API から生成しています（`tools/update_dictionary.py`、標準ライブラリのみ）。

- タグ名・カテゴリ・投稿数: `/tags.json`（投稿数 25 以上のタグ）
- 日本語名: `/wiki_pages.json` の `other_names`（Danbooru サイトの日本語補完と同じ元データ）
- 別名: `/tag_aliases.json` の有効な alias
- 手動追加・除外: `tools/overrides.json`（例: 青目→blue_eyes のような wiki に無い通称）

日本語名が登録されていないタグ（多くの絵師タグなど）は日本語では出ません。その場合は英語で入力してください。読み仮名検索はひらがな⇔カタカナの表記ゆれ吸収のみで、全タグの読みは収録していません。

手動で再生成する場合:

```bash
python tools/update_dictionary.py
```

約 550 リクエストを 0.5 秒間隔（約 2 req/s）で送るため、13 分ほどかかります。

## ライセンス

- **コード**: MIT License（[LICENSE](LICENSE)）。候補表示・検索・挿入の実装は新規に書き起こしたもので、a1111-sd-webui-tagcomplete（MIT License）のコードは流用していません
- **タグデータ**: Danbooru（danbooru.donmai.us）の wiki 投稿者による日本語名等の事実情報を API 経由で取得したものです。Danbooru の利用規約上、タグや wiki ページ等の事実情報は著作権の対象外とされていますが、データの利用は Danbooru の利用規約に従ってください。出典として Danbooru と wiki 投稿者に感謝します。このデータ部分は MIT License の対象ではありません
